import { mkdtempSync } from "node:fs"
import type { Server } from "node:http"
import type { AddressInfo } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import {
  AppTarget,
  evaluateAssertion,
  flatten,
  resolveQuery,
  emptySignals,
  type ArtifactRef,
  type ArtifactStore,
  type ElementQuery,
  type Observation,
} from "@uta/core"
import {
  discoverFeatures,
  extractFormFieldsFromNode,
  generateIntelligentFormSuite,
  scoreTestCase,
} from "../../testgen/src"
import {
  attemptSelfHealing,
  detectDefectsInTransition,
} from "../../control-plane/src"
import { WebDriver } from "../src"
import { startFixtureServer } from "../../../fixtures/web/server.mjs"

class TempArtifacts implements ArtifactStore {
  readonly dir = mkdtempSync(join(tmpdir(), "uta-complex-"))
  pathFor(name: string) { return join(this.dir, name) }
  async put(name: string, data: Buffer | string, kind: ArtifactRef["kind"]): Promise<ArtifactRef> {
    const { writeFileSync } = await import("node:fs")
    writeFileSync(this.pathFor(name), data)
    return { id: name, kind, path: this.pathFor(name) }
  }
}

let server: Server
let driver: WebDriver
let artifacts: TempArtifacts
let baseUrl: string

beforeAll(async () => {
  server = await startFixtureServer(0)
  const { port } = server.address() as AddressInfo
  baseUrl = `http://127.0.0.1:${port}/complex-app.html`
  artifacts = new TempArtifacts()
  const target = AppTarget.parse({
    platform: "web",
    baseUrl,
  }) as Extract<AppTarget, { platform: "web" }>
  driver = new WebDriver(target, artifacts)
  await driver.start()
}, 60_000)

afterAll(async () => {
  await driver.stop()
  server.close()
})

const getTarget = (obs: Observation, query: ElementQuery) => {
  const match = resolveQuery(obs.root, query)
  if (!match.ok) throw new Error(`Target not found: ${JSON.stringify(query)}`)
  return { snapshotId: obs.snapshotId, elementId: match.node.id }
}

describe("Milestones A-K: Realistic Complex App Exploration, Oracles & Defect Discovery", () => {
  it("discovers rich application features and extracts form intelligence", async () => {
    await driver.perform({ type: "navigate", url: baseUrl })
    const obs = await driver.observe()

    // 1. Feature Discovery
    const discovery = discoverFeatures([obs])
    const featureCategories = discovery.features.map(f => f.category)
    expect(featureCategories).toContain("auth")
    expect(featureCategories).toContain("forms")
    expect(featureCategories).toContain("tables")
    expect(featureCategories).toContain("search_filter")

    // 2. Form Intelligence: Locate form container
    const formNode = flatten(obs.root).find(n => n.role === "form" || (n.text && n.text.includes("Add New Inventory Item")))
    expect(formNode).toBeDefined()

    const fields = extractFormFieldsFromNode(formNode!)
    expect(fields.length).toBeGreaterThanOrEqual(4)
    const fieldNames = fields.map(f => f.name)
    expect(fieldNames).toContain("prod-name")
    expect(fieldNames.some(n => Boolean(n && n.includes("prod-price")))).toBe(true)
    expect(fieldNames).toContain("prod-category")
    expect(fieldNames).toContain("prod-email")

    // Verify constraints
    const priceField = fields.find(f => Boolean(f.name && f.name.includes("prod-price")))
    expect(priceField?.type).toBe("number")
    expect(priceField?.required).toBe(true)

    // 3. Intelligent Form Test Generation
    const formMeta = {
      id: "product-form",
      title: "Add New Inventory Item",
      fields,
      submitLabel: "Save Product",
    }
    const testSuite = generateIntelligentFormSuite(formMeta)
    expect(testSuite.length).toBeGreaterThanOrEqual(3)

    // Quality Scoring
    for (const tc of testSuite) {
      const score = scoreTestCase(tc)
      expect(score.total).toBeGreaterThanOrEqual(50)
      expect(score.verdict).toBeDefined()
    }
  })

  it("verifies multi-source oracles with tableSorted and tableFiltered", async () => {
    let obs = await driver.observe()

    // 1. Initial table sort assertion (Alpha, Beta, Gamma... in alphabetical order)
    const initialSort = evaluateAssertion(
      { kind: "tableSorted", query: { role: "row" }, order: "asc", numeric: false },
      obs,
    )
    expect(initialSort.status).toBe("pass")

    // 2. Click price header button to toggle sort by price
    const priceHeader = getTarget(obs, { role: "button", name: "Price" })
    await driver.perform({ type: "tap", target: priceHeader })

    obs = await driver.observe()
    const priceSort = evaluateAssertion(
      { kind: "tableSorted", query: { role: "row" }, order: "asc", numeric: false },
      obs,
    )
    expect(priceSort.status).toBe("pass")

    // 3. Filter category by 'Electronics'
    const categorySelect = getTarget(obs, { role: "combobox", name: "filter-category" })
    await driver.perform({ type: "selectOption", target: categorySelect, option: "Electronics" })

    obs = await driver.observe()
    // 4. Verify tableFiltered oracle: every filtered row matches "Electronics" or fails if bad row leaked
    const filterOracle = evaluateAssertion(
      { kind: "tableFiltered", query: { role: "row" }, text: "Electronics", minRows: 1 },
      obs,
    )
    // Seeded defect item "Eta Glitched Book" is present in the table, so not all rows match Electronics!
    expect(filterOracle.status).toBe("fail")
  })

  it("heals dynamic button locators while preventing false healing on ambiguous buttons", async () => {
    const obs = await driver.observe()

    // 1. Dynamic ID healing: The Edit button has a randomized dynamic ID (btn-edit-XXXXX)
    // Querying with semantic label 'Edit Alpha Laptop Pro' finds and heals the target
    const healing = attemptSelfHealing(
      { role: "button", name: "Edit Alpha Laptop Pro" },
      obs,
      "button",
    )
    expect(healing.status).toBe("healed")
    expect(healing.healedNode?.role).toBe("button")
    expect(healing.healedNode?.name).toContain("Alpha Laptop Pro")

    // 2. Ambiguity trap: The two identical unlabelled 'Inspect' buttons must be rejected by Gate 3
    const ambiguousHealing = attemptSelfHealing(
      { role: "button", name: "Inspect" },
      obs,
      "button",
    )
    expect(ambiguousHealing.status).toBe("rejected")
    expect(ambiguousHealing.gate).toBe("gate_3_ambiguity")
  })

  it("automatically discovers no-op buttons and form validation defects in transitions", async () => {
    // 1. No-op button defect: Tap 'Export CSV' button
    const obsBefore = await driver.observe()
    const exportBtn = getTarget(obsBefore, { role: "button", name: "Export CSV" })

    await driver.perform({ type: "tap", target: exportBtn })
    const obsAfter = await driver.observe()

    const detected = detectDefectsInTransition({
      action: { type: "tap", target: exportBtn },
      preObs: obsBefore,
      postObs: obsAfter,
    })

    // Should detect the no-op button defect
    expect(detected.length).toBeGreaterThanOrEqual(1)
    const noOpDefect = detected.find(d => d.kind === "noop_button")
    expect(noOpDefect).toBeDefined()
    expect(noOpDefect?.title).toContain("No-op")

    // 2. Form validation bypass defect: Submit negative price
    let curObs = await driver.observe()
    let target = getTarget(curObs, { role: "textbox", name: "prod-name" })
    await driver.perform({ type: "typeText", target, text: "Glitched Widget", clear: true, submit: false })

    curObs = await driver.observe()
    target = getTarget(curObs, { role: "spinbutton", name: "prod-price" })
    await driver.perform({ type: "typeText", target, text: "-50.00", clear: true, submit: false })

    curObs = await driver.observe()
    target = getTarget(curObs, { role: "combobox", name: "prod-category" })
    await driver.perform({ type: "selectOption", target, option: "Electronics" })

    curObs = await driver.observe()
    target = getTarget(curObs, { role: "textbox", name: "prod-email" })
    await driver.perform({ type: "typeText", target, text: "vendor@glitch.internal", clear: true, submit: false })

    curObs = await driver.observe()
    const submitBtn = getTarget(curObs, { role: "button", name: "Save Product" })
    await driver.perform({ type: "tap", target: submitBtn })
    const formObsAfterSubmit = await driver.observe()

    const formDefects = detectDefectsInTransition({
      action: { type: "tap", target: submitBtn },
      preObs: curObs,
      postObs: formObsAfterSubmit,
      intendedFieldInvalid: true,
    })

    // Form accepted negative price without validation failure
    expect(formDefects.some(d => d.kind === "validation_bypass")).toBe(true)

    // The form accepted the negative price and rendered success feedback
    const feedbackNode = flatten(formObsAfterSubmit.root).find(n => n.text && n.text.includes("saved successfully"))
    expect(feedbackNode).toBeDefined()
    expect(feedbackNode?.text).toContain("-50.00")
  })
})
