import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import type { Server } from "node:http"
import type { AddressInfo } from "node:net"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { AppTarget, type ArtifactRef, type ArtifactStore } from "@uta/core"
import { runAutonomousTestingSession } from "../../control-plane/src/autonomy/autonomousSession"
import { WebDriver } from "../src"
import { startFixtureServer } from "../../../fixtures/web/server.mjs"
import { tempDir } from "../../tools/test/tempDir"

class TempArtifacts implements ArtifactStore {
  readonly dir = tempDir("uta-collections-smoke-")
  pathFor(name: string) { return join(this.dir, name) }
  async put(name: string, data: Buffer | string, kind: ArtifactRef["kind"]): Promise<ArtifactRef> {
    const { writeFileSync } = await import("node:fs")
    writeFileSync(this.pathFor(name), data)
    return { id: name, kind, path: this.pathFor(name) }
  }
}

let server: Server
let driver: WebDriver
let baseUrl: string

beforeAll(async () => {
  server = await startFixtureServer(0)
  const { port } = server.address() as AddressInfo
  baseUrl = `http://127.0.0.1:${port}/collections-app.html`
  const target = AppTarget.parse({ platform: "web", baseUrl }) as Extract<AppTarget, { platform: "web" }>
  driver = new WebDriver(target, new TempArtifacts())
  await driver.start()
}, 60_000)

afterAll(async () => {
  await driver.stop()
  server.close()
})

describe("autonomous collection verification through a real browser (generic fixture app)", () => {
  it("grounds records in a table, cards, ambiguous drafts and a windowed feed, and verifies details", async () => {
    const artifactDir = tempDir("uta-collections-run-")
    const report = await runAutonomousTestingSession({
      driver,
      appId: "collections-fixture",
      objective: "Inspect the first 2 records and verify their details",
      artifactDir,
      budgets: { maxActions: 280, maxTestCases: 12, maxScreens: 4, maxRuntimeMs: 180_000 },
    })
    const progress = report.collectionProgress!
    // Four screens visited by the tab bar; each shows one kind of collection.
    expect(progress.screensSearched).toBe(4)
    const byLabel = new Map(progress.collections!.map(outcome => [outcome.label, outcome]))
    const offers = byLabel.get("Offer list")!
    const merchants = byLabel.get("Merchant cards")!
    const campaigns = byLabel.get("Campaign drafts")!
    const activity = byLabel.get("Activity feed")!

    // Table with no test ids: rows told apart by their title buttons; Load more is paging, not a record.
    expect(offers).toMatchObject({ kind: "table", pagination: "load_more", ambiguous: 0 })
    expect(offers.recordsObserved).toBeGreaterThanOrEqual(8)
    expect(offers.records.map(record => record.title)).toContain("Café Colombo — 10% off on dining")
    expect(offers.records.map(record => record.title)).toContain("25% වට්ටමක් කීල්ස් සුපර් සිට")
    expect(offers.records.some(record => /load more/i.test(record.title))).toBe(false)

    // Cards whose nested Save button is a control on the record, not a way in or a record.
    expect(merchants).toMatchObject({ kind: "cards", ambiguous: 0, recordsObserved: 4 })
    expect(merchants.unexercisedActions).toContain("Save")
    expect(merchants.records.every(record => record.status === "detail_verified" || record.status === "not_selected")).toBe(true)

    // Two drafts share a title and nothing tells them apart: reported ambiguous, never picked at random.
    expect(campaigns.ambiguous).toBe(2)
    expect(campaigns.records.filter(record => record.status === "ambiguous").every(record => record.failure === "AMBIGUOUS_TARGET")).toBe(true)
    expect(campaigns.records.filter(record => record.status === "listing_only")).toHaveLength(2)
    expect(campaigns.verified).toBe(0)
    expect(campaigns.unexercisedActions).toEqual(expect.arrayContaining(["Edit", "Delete"]))

    // Enumeration walks the windowed feed; distinct records, not the first window size, are counted.
    expect(activity.recordsObserved).toBeGreaterThan(6)
    expect(activity.recordsObserved).toBeLessThanOrEqual(30)
    expect(new Set(activity.records.map(record => record.recordKey)).size).toBe(activity.recordsObserved)

    // One record per collection verified: its name and the listing values its detail repeats.
    expect(progress.detailVerified).toBe(3)
    expect(progress.status).toBe("COMPLETED")
    expect(progress.failureCounts?.AMBIGUOUS_TARGET).toBe(2)
    expect(offers.records.find(record => record.status === "detail_verified")?.fieldsAsserted).toBeGreaterThan(0)
    expect(progress.fieldsAsserted).toBeGreaterThanOrEqual(3)

    // The search field observed on the listing was exercised and the rows it showed all matched.
    const filterCase = report.generatedCases.find(testCase => testCase.key.endsWith("-FILTER"))
    expect(filterCase).toBeDefined()
    expect(report.runReports.find(run => run.caseKey === filterCase!.key)?.status).toBe("passed")

    // Every generated key is unique; nothing failed in a way that would be an application defect.
    expect(new Set(report.generatedCases.map(testCase => testCase.key)).size).toBe(report.generatedCases.length)
    expect(report.runReports.filter(run => run.status === "failed")).toEqual([])
    expect(report.defects).toEqual([])
    expect(report.investigations).toEqual([])
    expect(report.objectiveCompleted).toBe(true)

    // Evidence on disk: one CSV row per verified record (name, collection, fields checked).
    expect(progress.csvPath && existsSync(progress.csvPath)).toBe(true)
    const csv = readFileSync(progress.csvPath!, "utf8")
    expect(csv).toContain("Café Colombo — 10% off on dining")
    expect(csv.trim().split("\n")).toHaveLength(1 + 3)
  }, 240_000)
})
