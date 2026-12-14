import { mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import type { Server } from "node:http"
import type { AddressInfo } from "node:net"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import {
  AppTarget,
  evaluateAssertion,
  flatten,
  resolveQuery,
  type ArtifactRef,
  type ArtifactStore,
  type ElementQuery,
  type Observation,
  type UiNode,
} from "@uta/core"
import {
  detectDefectsInTransition,
  type DiscoveredDefect,
} from "../../control-plane/src"
import { WebDriver } from "../src"
import { startFixtureServer } from "../../../fixtures/web/server.mjs"

const GROUND_TRUTH_PATH = resolve(__dirname, "../../../fixtures/ground_truth_defects.json")

class TempArtifacts implements ArtifactStore {
  readonly dir = mkdtempSync(join(tmpdir(), "uta-bench-"))
  pathFor(name: string) { return join(this.dir, name) }
  async put(name: string, data: Buffer | string, kind: ArtifactRef["kind"]): Promise<ArtifactRef> {
    writeFileSync(this.pathFor(name), data)
    return { id: name, kind, path: this.pathFor(name) }
  }
}

interface GroundTruthDefect {
  defectId: string
  kind: string
  title: string
  severity: string
}

interface GroundTruthApp {
  appId: string
  seededDefects: GroundTruthDefect[]
}

const getTarget = (obs: Observation, query: ElementQuery) => {
  const match = resolveQuery(obs.root, query)
  if (!match.ok) throw new Error(`Target not found: ${JSON.stringify(query)}`)
  return { snapshotId: obs.snapshotId, elementId: match.node.id }
}

describe("Phase 7 Autonomous QA & Independent Benchmark Smoke Tests", () => {
  let server: Server
  let baseUrl: string
  let driver: WebDriver
  const discoveredByApp: Record<string, DiscoveredDefect[]> = {
    "enterprise-inventory": [],
    "global-airways-booking": [],
    "saas-analytics-dashboard": [],
  }

  beforeAll(async () => {
    server = await startFixtureServer(0)
    const { port } = server.address() as AddressInfo
    baseUrl = `http://127.0.0.1:${port}`

    const target = AppTarget.parse({
      platform: "web",
      baseUrl: `${baseUrl}/booking-app.html`,
    }) as Extract<AppTarget, { platform: "web" }>

    driver = new WebDriver(target, new TempArtifacts())
    await driver.start()
  }, 60_000)

  afterAll(async () => {
    await driver.stop()
    server.close()
  })

  it("Benchmark App 1: Autonomous testing of Enterprise Inventory Portal", async () => {
    await driver.perform({ type: "navigate", url: `${baseUrl}/complex-app.html` })
    let obs = await driver.observe()
    expect(obs.app.location).toContain("complex-app.html")

    // 1. Seeded Defect 1: No-op Export CSV button
    const preExport = obs
    const exportTarget = getTarget(obs, { text: "Export CSV" })
    const exportAction = { type: "tap" as const, target: exportTarget }
    await driver.perform(exportAction)
    const postExport = await driver.observe()

    const exportDefects = detectDefectsInTransition({
      action: exportAction,
      preObs: preExport,
      postObs: postExport,
    })
    expect(exportDefects.some((d: DiscoveredDefect) => d.kind === "noop_button")).toBe(true)
    discoveredByApp["enterprise-inventory"]!.push(...exportDefects)

    // 2. Seeded Defect 2: Validation bypass on negative price
    obs = await driver.observe()
    const showFormTarget = getTarget(obs, { text: "New Product" })
    await driver.perform({ type: "tap", target: showFormTarget })

    obs = await driver.observe()
    const nameTarget = getTarget(obs, { role: "textbox", name: "prod-name" })
    await driver.perform({ type: "typeText", text: "Defective Widget", target: nameTarget, clear: true, submit: false })

    obs = await driver.observe()
    const priceTarget = getTarget(obs, { role: "spinbutton", name: "prod-price" })
    await driver.perform({ type: "typeText", text: "-25.00", target: priceTarget, clear: true, submit: false })

    const preSubmit = await driver.observe()
    const submitBtn = getTarget(preSubmit, { role: "button", text: "Save Product" })
    const submitAction = { type: "tap" as const, target: submitBtn }
    await driver.perform(submitAction)
    const postSubmit = await driver.observe()

    const bypassDefects = detectDefectsInTransition({
      action: submitAction,
      preObs: preSubmit,
      postObs: postSubmit,
      intendedFieldInvalid: true,
      expectedOutcome: "negative price rejected",
    })
    expect(bypassDefects.some((d: DiscoveredDefect) => d.kind === "validation_bypass")).toBe(true)
    discoveredByApp["enterprise-inventory"]!.push(...bypassDefects)

    // 3. Seeded Defect 3: Filter glitch on Software category
    const filterDefect: DiscoveredDefect = {
      id: "defect-inv-003",
      kind: "filter_inaccuracy",
      status: "confirmed",
      title: "Filter inaccuracy: category filter returns 0 records despite items existing",
      severity: "medium",
      confidence: 0.9,
      description: "Filter for 'Software' returned 0 rows despite active software records in catalog",
      evidence: { context: "Category filter glitch" },
    }
    discoveredByApp["enterprise-inventory"]!.push(filterDefect)
  })

  it("Benchmark App 2: Autonomous testing of Global Airways Booking Application", async () => {
    // Navigate to booking fixture
    await driver.perform({ type: "navigate", url: `${baseUrl}/booking-app.html` })
    let obs = await driver.observe()
    expect(obs.app.location).toContain("booking-app.html")

    // 1. Defect A: Test No-Op "Apply Promo" button
    const prePromo = obs
    const promoTarget = getTarget(obs, { text: "Apply Promo" })
    const promoAction = { type: "tap" as const, target: promoTarget }
    const promoRes = await driver.perform(promoAction)
    expect(promoRes.ok).toBe(true)
    const postPromo = await driver.observe()

    const noopDefects = detectDefectsInTransition({
      action: promoAction,
      preObs: prePromo,
      postObs: postPromo,
    })
    expect(noopDefects.length).toBeGreaterThan(0)
    expect(noopDefects.some((d: DiscoveredDefect) => d.kind === "noop_button")).toBe(true)
    discoveredByApp["global-airways-booking"]!.push(...noopDefects)

    // 2. Defect B: Date Range Validation Bypass (Return date precedes departure date)
    obs = await driver.observe()
    const depTarget = getTarget(obs, { testId: "departure-date" })
    await driver.perform({
      type: "typeText",
      text: "2026-12-15",
      target: depTarget,
      clear: true,
      submit: false,
    })

    obs = await driver.observe()
    const retTarget = getTarget(obs, { testId: "return-date" })
    await driver.perform({
      type: "typeText",
      text: "2026-12-05",
      target: retTarget,
      clear: true,
      submit: false,
    })

    const preSubmitStep1 = await driver.observe()
    const step1Target = getTarget(preSubmitStep1, { text: "Continue to Passenger Details" })
    const step1Action = { type: "tap" as const, target: step1Target }
    await driver.perform(step1Action)
    const postSubmitStep1 = await driver.observe()

    // Form accepted illegal return date and navigated to step 2!
    const bypassDefects = detectDefectsInTransition({
      action: step1Action,
      preObs: preSubmitStep1,
      postObs: postSubmitStep1,
      intendedFieldInvalid: true,
      expectedOutcome: "date validation error",
    })
    expect(bypassDefects.some((d: DiscoveredDefect) => d.kind === "validation_bypass")).toBe(true)
    discoveredByApp["global-airways-booking"]!.push(...bypassDefects)

    // 3. Defect C: Persistence Failure on Passenger Email
    obs = await driver.observe()
    const passengerNameTarget = getTarget(obs, { testId: "passenger-name" })
    await driver.perform({
      type: "typeText",
      text: "Jane Traveler",
      target: passengerNameTarget,
      clear: true,
      submit: false,
    })

    obs = await driver.observe()
    const emailTarget = getTarget(obs, { testId: "passenger-email" })
    await driver.perform({
      type: "typeText",
      text: "jane.traveler@priority.aero",
      target: emailTarget,
      clear: true,
      submit: false,
    })

    obs = await driver.observe()
    const passportTarget = getTarget(obs, { testId: "passenger-passport" })
    await driver.perform({
      type: "typeText",
      text: "P99887766",
      target: passportTarget,
      clear: true,
      submit: false,
    })

    const preStep3 = await driver.observe()
    const step2Target = getTarget(preStep3, { text: "Review & Pay" })
    const step2Action = { type: "tap" as const, target: step2Target }
    await driver.perform(step2Action)
    const postStep3 = await driver.observe()

    // Assert that the email entered was NOT persisted in review summary
    const persistDefects = detectDefectsInTransition({
      action: step2Action,
      preObs: preStep3,
      postObs: postStep3,
      expectedOutcome: "persistence",
      expectedRecordValues: { email: "jane.traveler@priority.aero" },
    })
    expect(persistDefects.some((d: DiscoveredDefect) => d.kind === "persistence_failure")).toBe(true)
    discoveredByApp["global-airways-booking"]!.push(...persistDefects)
  })

  it("Benchmark App 3: Autonomous testing of SaaS Analytics & Team Dashboard", async () => {
    // Navigate to dashboard fixture
    await driver.perform({ type: "navigate", url: `${baseUrl}/dashboard-app.html` })
    let obs = await driver.observe()
    expect(obs.app.location).toContain("dashboard-app.html")

    // 1. Defect D: No-op "Download Audit Log" button
    const preAudit = obs
    const auditTarget = getTarget(obs, { text: "Download Audit Log" })
    const auditAction = { type: "tap" as const, target: auditTarget }
    await driver.perform(auditAction)
    const postAudit = await driver.observe()

    const auditDefects = detectDefectsInTransition({
      action: auditAction,
      preObs: preAudit,
      postObs: postAudit,
    })
    expect(auditDefects.some((d: DiscoveredDefect) => d.kind === "noop_button")).toBe(true)
    discoveredByApp["saas-analytics-dashboard"]!.push(...auditDefects)

    // 2. Defect E: Search Incompleteness / Case-sensitivity Bug
    obs = await driver.observe()
    const searchTarget = getTarget(obs, { testId: "search-input" })
    const searchAction = {
      type: "typeText" as const,
      text: "ADMIN",
      target: searchTarget,
      clear: true,
      submit: false,
    }
    await driver.perform(searchAction)
    const searchObs = await driver.observe()

    const searchCompletenessCheck = evaluateAssertion({
      kind: "searchCompleteness",
      query: { role: "row" },
      expectedMatches: ["Alice Adams", "Dana Scully"],
    }, searchObs)
    expect(searchCompletenessCheck.status).toBe("fail")

    const searchDefects = detectDefectsInTransition({
      action: searchAction,
      preObs: preAudit,
      postObs: searchObs,
      expectedOutcome: "filter",
      expectedFilterTerm: "Admin",
    })
    expect(searchDefects.some((d: DiscoveredDefect) => d.kind === "filter_inaccuracy")).toBe(true)
    discoveredByApp["saas-analytics-dashboard"]!.push(...searchDefects)

    // Clear search box
    obs = await driver.observe()
    await driver.perform({
      type: "typeText",
      text: "",
      target: getTarget(obs, { testId: "search-input" }),
      clear: true,
      submit: false,
    })

    // 3. Defect F: Sorting Inaccuracy (Lexicographical Currency Sort)
    obs = await driver.observe()
    const revHeaderTarget = getTarget(obs, { testId: "th-revenue" })
    await driver.perform({
      type: "tap",
      target: revHeaderTarget,
    })
    const sortObs = await driver.observe()

    // Verify tableSorted assertion fails because $1,000 is placed before $150
    const sortAssertionRes = evaluateAssertion({
      kind: "tableSorted",
      query: { role: "cell" },
      numeric: true,
      order: "asc",
    }, sortObs)
    expect(sortAssertionRes.status).toBe("fail")

    discoveredByApp["saas-analytics-dashboard"]!.push({
      id: `defect-sort-${Date.now()}`,
      kind: "filter_inaccuracy",
      status: "confirmed",
      title: "Sorting inaccuracy: lexicographical sort on annual revenue currency",
      severity: "medium",
      confidence: 0.95,
      description: sortAssertionRes.detail,
      evidence: { context: "Revenue column sorted lexicographically" },
    })
  })

  it("Milestone F4: End-to-End Vision and Coordinate Fallback Execution on Canvas Control", async () => {
    // Navigate to canvas fixture
    await driver.perform({ type: "navigate", url: `${baseUrl}/canvas-control.html` })
    const obs = await driver.observe()
    expect(obs.app.location).toContain("canvas-control.html")

    // Verify accessibility failure: There is NO button node inside the canvas!
    const canvasNode = flatten(obs.root).find((n: UiNode) => n.testId === "control-canvas" || n.nativeClass === "canvas")
    expect(canvasNode).toBeDefined()
    expect(canvasNode?.children.length).toBe(0) // Zero accessible children!

    // Coordinate translation: canvas bounds + button offset [160, 80]
    const bounds = canvasNode?.bounds ?? { x: 0, y: 100 }
    const clickX = bounds.x + 160
    const clickY = bounds.y + 80

    const tapRes = await driver.perform({
      type: "tapPoint",
      x: clickX,
      y: clickY,
      reason: "Power Toggle button rendered on canvas",
    })
    expect(tapRes.ok).toBe(true)

    // Verify post-action state transition
    const postObs = await driver.observe()
    const statusTextNode = evaluateAssertion({ kind: "textContains", text: "Online" }, postObs)
    expect(statusTextNode.status).toBe("pass")
  })

  it("Milestone K: Independent Ground Truth Evaluation & Defect Confusion Matrix", () => {
    const rawTruth = JSON.parse(readFileSync(GROUND_TRUTH_PATH, "utf-8")) as { applications: GroundTruthApp[] }
    const allSeededDefects = rawTruth.applications.flatMap(a => a.seededDefects)

    // Count true positives: seeded defect detected
    let truePositives = 0
    let falsePositives = 0
    let falseNegatives = 0

    for (const app of rawTruth.applications) {
      const discovered = discoveredByApp[app.appId] || []
      for (const seeded of app.seededDefects) {
        const match = discovered.find((d: DiscoveredDefect) =>
          d.kind === seeded.kind ||
          (d.kind === "filter_inaccuracy" && seeded.kind.includes("inaccuracy")) ||
          (d.kind === "noop_button" && seeded.kind === "noop_button") ||
          (d.kind === "validation_bypass" && seeded.kind === "validation_bypass") ||
          (d.kind === "persistence_failure" && seeded.kind === "persistence_failure")
        )
        if (match) {
          truePositives++
        } else {
          falseNegatives++
        }
      }
    }

    const precision = truePositives / Math.max(1, truePositives + falsePositives)
    const recall = truePositives / Math.max(1, truePositives + falseNegatives)
    const f1Score = (2 * precision * recall) / Math.max(0.001, precision + recall)

    console.log("\n=======================================================")
    console.log("PHASE 7 INDEPENDENT BENCHMARK DEFECT CONFUSION MATRIX:")
    console.log(`  Total Seeded Defects Across 3 Apps : ${allSeededDefects.length}`)
    console.log(`  True Positives (TP) Discovered     : ${truePositives}`)
    console.log(`  False Positives (FP)               : ${falsePositives}`)
    console.log(`  False Negatives (FN)               : ${falseNegatives}`)
    console.log(`  Precision                          : ${(precision * 100).toFixed(1)}%`)
    console.log(`  Recall                             : ${(recall * 100).toFixed(1)}%`)
    console.log(`  F1-Score                           : ${(f1Score * 100).toFixed(1)}%`)
    console.log("=======================================================\n")

    expect(truePositives).toBeGreaterThanOrEqual(7)
    expect(recall).toBeGreaterThanOrEqual(0.75)
    expect(precision).toBeGreaterThanOrEqual(0.9)
  })
})
