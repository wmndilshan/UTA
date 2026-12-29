import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import {
  ACTION_TYPES,
  emptySignals,
  ok,
  screenSignature,
  SnapshotCache,
  type Action,
  type ActionResult,
  type AppState,
  type ArtifactRef,
  type CapabilityMatrix,
  type CapabilityStatus,
  type DeviceDriver,
  type Observation,
  type Platform,
  type UiNode,
} from "@uta/core"
import { runAutonomousTestingSession } from "../src/autonomy/autonomousSession"
import { loadAutonomousCheckpoint } from "../src/autonomy/sessionCheckpoint"
import { tempDir } from "../../tools/test/tempDir"

let seq = 0
const el = (role: string, children: UiNode[] = [], extra: Partial<UiNode> = {}): UiNode => ({
  id: `${role}-${++seq}`,
  role,
  enabled: true,
  children,
  ...extra,
})
const text = (value: string): UiNode => el("text", [], { text: value })
const columnheader = (label: string): UiNode => el("columnheader", [text(label)], { name: label })
const cell = (children: UiNode[], name?: string): UiNode => el("cell", children, name ? { name } : {})
const titleButton = (label: string): UiNode => el("button", [text(label)], { name: label, clickable: true })
const link = (label: string): UiNode => el("link", [text(label)], { name: label, clickable: true })
const row = (children: UiNode[]): UiNode => el("row", children)

interface Offer {
  bank: string
  title: string
  merchant: string
  status: string
}
interface Merchant {
  name: string
  status: string
  slug: string
}

const OFFERS: Offer[] = [
  { bank: "HNB", title: "20% off at Keells Super", merchant: "Keells Super", status: "PUBLISHED" },
  { bank: "BOC", title: "40% off at Colombo City Centre", merchant: "Colombo City Centre", status: "APPROVED" },
  { bank: "NDB", title: "30% off dining at Shangri-La", merchant: "Shangri-La Colombo", status: "PUBLISHED" },
]
const MERCHANTS: Merchant[] = [
  { name: "Keells Super", status: "Active", slug: "keells" },
  { name: "ODEL", status: "Draft", slug: "odel" },
]

/**
 * A small admin application driven the way a real one is: a start screen with links to two
 * collection screens (a table of offers with a search field, a table of merchants), and a
 * detail screen for each openable record. Records have no test ids; a record is opened by the
 * button that carries its title, as an admin table renders it.
 */
class FakeAdminDriver implements DeviceDriver {
  readonly platform: Platform = "web"
  readonly performed: Action[] = []
  private readonly snapshots = new SnapshotCache()
  private screen: "home" | "offers" | "merchants" | "detail" = "home"
  private detail?: { kind: "offer" | "merchant"; title: string }
  private search = ""
  private readonly history: Array<{ screen: "home" | "offers" | "merchants" | "detail"; detail?: { kind: "offer" | "merchant"; title: string } }> = []
  /** Tapping an offer's title does nothing: the detail never opens. */
  brokenOffers = false
  /** Records whose detail shows a bank other than its listing's (the application's defect). */
  wrongDetail = new Set<string>()

  constructor(
    private readonly offers: Offer[] = OFFERS,
    private readonly merchants: Merchant[] = MERCHANTS,
  ) {}

  capabilities(): CapabilityMatrix {
    const actions = Object.fromEntries(ACTION_TYPES.map(type => [type, "LIVE_VERIFIED" as CapabilityStatus])) as CapabilityMatrix["actions"]
    return { platform: "web", driver: "fake-admin", actions, observe: "LIVE_VERIFIED", screenshot: "LIVE_VERIFIED", logs: "LIVE_VERIFIED" }
  }
  async start(): Promise<void> {}
  async stop(): Promise<ArtifactRef[]> { return [] }
  async screenshot(): Promise<Buffer> { return Buffer.from("") }
  async appState(): Promise<AppState> {
    return {
      appId: "admin-fake",
      foreground: true,
      location: this.screen === "detail" ? `http://admin.local/detail/${encodeURIComponent(this.detail!.title)}` : `http://admin.local/${this.screen}`,
    }
  }

  private offersTable(): UiNode {
    // The search filters by what the rows show, as the table's own filter does.
    const visible = this.offers.filter(offer => `${offer.bank} ${offer.title} ${offer.status}`.toLowerCase().includes(this.search.toLowerCase()))
    return el("table", [
      row([columnheader("Bank"), columnheader("Title"), columnheader("Status")]),
      ...visible.map(offer =>
        row([
          cell([text(offer.bank)], offer.bank),
          cell([titleButton(offer.title)], offer.title),
          cell([text(offer.status)], offer.status),
        ]),
      ),
    ], { name: "Offer list" })
  }

  private merchantsTable(): UiNode {
    return el("table", [
      row([columnheader("Merchant"), columnheader("Status"), columnheader("Slug")]),
      ...this.merchants.map(merchant =>
        row([
          cell([titleButton(merchant.name)], merchant.name),
          cell([text(merchant.status)], merchant.status),
          cell([text(merchant.slug)], merchant.slug),
        ]),
      ),
    ], { name: "Merchant entities" })
  }

  private tree(): UiNode {
    const children: UiNode[] = (() => {
      switch (this.screen) {
        case "home":
          return [
            el("heading", [text("Admin dashboard")], { name: "Admin dashboard" }),
            el("navigation", [link("Offers"), link("Merchants")]),
          ]
        case "offers":
          return [
            el("heading", [text("Offers")], { name: "Offers" }),
            el("searchbox", [], { name: "Search offers", value: this.search }),
            this.offersTable(),
          ]
        case "merchants":
          return [el("heading", [text("Merchants")], { name: "Merchants" }), this.merchantsTable()]
        case "detail": {
          const title = this.detail!.title
          const lines = (() => {
            if (this.detail!.kind === "offer") {
              const offer = this.offers.find(candidate => candidate.title === title)!
              return [
                `Bank: ${this.wrongDetail.has(title) ? "WRONG BANK" : offer.bank}`,
                `Merchant: ${offer.merchant}`,
                `Status: ${offer.status}`,
              ]
            }
            const merchant = this.merchants.find(candidate => candidate.name === title)!
            return [`Status: ${merchant.status}`, `Slug: ${merchant.slug}`]
          })()
          return [el("heading", [text(title)], { name: title }), ...lines.map(line => text(line))]
        }
      }
    })()
    return el("document", children)
  }

  async observe(): Promise<Observation> {
    const root = this.tree()
    const snapshotId = this.snapshots.remember(root)
    const count = (function walk(node: UiNode): number {
      return 1 + node.children.reduce((sum, child) => sum + walk(child), 0)
    })(root)
    return {
      snapshotId,
      platform: "web",
      capturedAt: new Date().toISOString(),
      app: await this.appState(),
      root,
      signature: screenSignature(root),
      nodeCount: count,
      truncated: false,
      signals: emptySignals(),
    }
  }

  async perform(action: Action): Promise<ActionResult> {
    const nodes = this.snapshots.check(action)
    if (!Array.isArray(nodes)) return nodes
    this.performed.push(action)
    this.snapshots.invalidate()
    const go = (screen: "home" | "offers" | "merchants" | "detail", detail?: { kind: "offer" | "merchant"; title: string }) => {
      this.history.push({ screen: this.screen, detail: this.detail })
      this.screen = screen
      this.detail = detail
    }
    switch (action.type) {
      case "launchApp":
        this.screen = "home"
        this.detail = undefined
        this.search = ""
        this.history.length = 0
        return ok()
      case "back": {
        const previous = this.history.pop()
        if (previous) {
          this.screen = previous.screen
          this.detail = previous.detail
        } else {
          this.screen = "home"
          this.detail = undefined
        }
        return ok()
      }
      case "typeText":
        if (nodes[0]?.role === "searchbox") this.search = action.text ?? ""
        return ok()
      case "tap": {
        const node = nodes[0]!
        if (this.screen === "home" && node.role === "link") {
          go(node.name === "Offers" ? "offers" : "merchants")
          return ok()
        }
        if (this.screen === "offers" && node.role === "button" && !this.brokenOffers) {
          go("detail", { kind: "offer", title: node.name! })
          return ok()
        }
        if (this.screen === "merchants" && node.role === "button") {
          go("detail", { kind: "merchant", title: node.name! })
          return ok()
        }
        return ok()
      }
      default:
        return ok()
    }
  }
}

const OBJECTIVE = "Open identifiable records and verify their details."

describe("autonomous collection verification", () => {
  it("probes each collection, learns what details repeat, and verifies every identifiable record", async () => {
    const driver = new FakeAdminDriver()
    const artifactDir = tempDir("uta-collection-")
    const progress: string[] = []
    const report = await runAutonomousTestingSession({
      driver,
      appId: "admin-fake",
      objective: OBJECTIVE,
      artifactDir,
      budgets: { maxActions: 120, maxTestCases: 20, maxScreens: 6, maxRuntimeMs: 120_000 },
      onEvent: event => { if (event.type === "phase" || event.type === "info") progress.push(event.message) },
    })

    const collection = report.collectionProgress!
    expect(collection).toBeDefined()
    // 3 offers + 2 merchants, every one identifiable and openable from its listing.
    expect(collection.recordsObserved).toBe(5)
    expect(collection.identifiable).toBe(5)
    expect(collection.ambiguous).toBe(0)
    expect(collection.detailVerified).toBe(5)
    expect(collection.verifiedEarlier).toBe(0)
    expect(collection.status).toBe("COMPLETED")
    expect(collection.failures).toEqual([])
    expect(collection.fieldsAsserted).toBeGreaterThan(0)
    expect(collection.fieldVerified).toBe(5)
    expect(collection.nameOnlyVerified).toBe(0)
    expect(report.defects).toEqual([])
    expect(collection.defectCandidates ?? []).toEqual([])
    expect(collection.collections).toHaveLength(2)
    for (const outcome of collection.collections!) {
      expect(outcome.records.every(record => record.status === "detail_verified")).toBe(true)
      expect(outcome.records.some(record => record.fieldsAsserted > 0)).toBe(true)
    }

    // The probe proved the way in before the rest was built on it. Every record has its own
    // field-asserting case; the two probes check names only and are not counted as verification.
    const recordCases = report.generatedCases.filter(testCase => /-R\d+$/.test(testCase.key))
    expect(recordCases).toHaveLength(5)
    expect(new Set(report.generatedCases.map(testCase => testCase.key)).size).toBe(report.generatedCases.length)
    expect(report.generatedCases.filter(testCase => testCase.key.endsWith("-PROBE"))).toHaveLength(2)
    expect(report.generatedTestSources?.filter(item => item.source === "collection").length).toBeGreaterThan(0)

    // The search field observed on the offers screen was exercised, and the records it showed all matched.
    const filterCase = report.generatedCases.find(testCase => testCase.key.endsWith("-FILTER"))
    expect(filterCase).toBeDefined()
    expect(report.runReports.find(run => run.caseKey === filterCase!.key)?.status).toBe("passed")

    // Every executed case passed; nothing was invented out of what the agent could not do.
    expect(report.executedCases.every(testCase => report.runReports.find(run => run.caseKey === testCase.key)?.status === "passed")).toBe(true)
    expect(report.defects).toEqual([])
    expect(report.investigations).toEqual([])
    expect(report.stoppingReason).toBe("all_objectives_completed")
    expect(report.objectiveCompleted).toBe(true)

    // The evidence is on disk: rows for every record, and records a resume will not repeat.
    expect(collection.csvPath && existsSync(collection.csvPath)).toBe(true)
    const csv = readFileSync(collection.csvPath!, "utf8")
    expect(csv).toContain("20% off at Keells Super")
    expect(csv).toContain("Merchant entities")
    expect(csv.trim().split("\n")).toHaveLength(1 + 5)
    const checkpoint = loadAutonomousCheckpoint(report.checkpointPath!)
    expect(checkpoint?.collectionRecords).toHaveLength(5)
  })

  it("says records cannot be told apart instead of choosing one at random", async () => {
    const twins: Offer[] = [
      { bank: "BOC", title: "Special offer", merchant: "Store A", status: "PUBLISHED" },
      { bank: "HNB", title: "Special offer", merchant: "Store B", status: "PUBLISHED" },
    ]
    const driver = new FakeAdminDriver(twins, [])
    const report = await runAutonomousTestingSession({
      driver,
      appId: "admin-fake",
      objective: OBJECTIVE,
      artifactDir: tempDir("uta-collection-ambiguous-"),
      budgets: { maxActions: 80, maxTestCases: 10, maxScreens: 4, maxRuntimeMs: 120_000 },
    })

    const collection = report.collectionProgress!
    expect(collection.detailVerified).toBe(0)
    expect(collection.ambiguous).toBe(2)
    expect(collection.status).toBe("BLOCKED")
    expect(collection.failureCounts).toMatchObject({ AMBIGUOUS_TARGET: 2 })
    expect(collection.collections![0]!.records.every(record => record.status === "ambiguous")).toBe(true)
    expect(report.generatedCases.filter(testCase => testCase.tags.includes("collection"))).toEqual([])
    expect(report.executedCases).toEqual([])
    expect(report.defects).toEqual([])
    expect(report.objectiveCompleted).toBe(false)
    expect(report.stoppingReason).toBe("blocked")
    const identify = report.subgoals.find(subgoal => subgoal.id === "identify-records")!
    expect(identify.status).toBe("BLOCKED")
    expect(identify.blockerReason).toMatch(/IDENTITY_UNAVAILABLE/)
  })

  it("blames the agent, not the application, when a record's way in does not lead to its detail", async () => {
    const driver = new FakeAdminDriver()
    driver.brokenOffers = true
    const report = await runAutonomousTestingSession({
      driver,
      appId: "admin-fake",
      objective: OBJECTIVE,
      artifactDir: tempDir("uta-collection-nav-"),
      budgets: { maxActions: 120, maxTestCases: 20, maxScreens: 6, maxRuntimeMs: 120_000 },
    })

    const collection = report.collectionProgress!
    // The merchants collection still worked; the offers rows were on screen but tapping their
    // title left the listing where it was.
    expect(collection.detailVerified).toBe(2)
    expect(collection.status).toBe("PARTIAL")
    expect(collection.failureCounts).toMatchObject({ NAVIGATION_FAILURE: 3 })
    const offers = collection.collections!.find(outcome => outcome.label === "Offer list")!
    expect(offers.verified).toBe(0)
    expect(offers.records.every(record => record.failure === "NAVIGATION_FAILURE")).toBe(true)
    expect(offers.records.every(record => !record.possibleApplicationDefect)).toBe(true)
    // A click that stayed on the listing is not evidence of an application defect.
    expect(report.defects).toEqual([])
    expect(report.investigations).toEqual([])
    expect(report.objectiveCompleted).toBe(false)
    expect(report.stoppingReason).toBe("partial_objectives")
    expect(report.subgoals.find(subgoal => subgoal.id === "inspect-details")?.status).toBe("PARTIAL")
  })

  it("keeps records verified before a budget stop on resume and does not repeat them", async () => {
    const driver = new FakeAdminDriver()
    // Enough for both probes and the first record's full verification (its name and its values).
    const first = await runAutonomousTestingSession({
      driver,
      appId: "admin-fake",
      objective: OBJECTIVE,
      artifactDir: tempDir("uta-collection-run1-"),
      budgets: { maxActions: 120, maxTestCases: 3, maxScreens: 6, maxRuntimeMs: 120_000 },
    })
    expect(first.collectionProgress!.detailVerified).toBe(1)
    expect(first.stoppingReason).toBe("budget_exhausted_cases")
    expect(first.objectiveCompleted).toBe(false)
    const checkpointPath = first.checkpointPath!
    expect(loadAutonomousCheckpoint(checkpointPath)?.collectionRecords).toHaveLength(1)
    // The probe alone verified nothing: only a case that also asserts the values counts.
    expect(first.executedCases.map(testCase => testCase.key)).toEqual([
      "COL-OFFER-LIST-1-R1-PROBE",
      "COL-MERCHANT-ENTITIES-2-R1-PROBE",
      "COL-OFFER-LIST-1-R1",
    ])

    const second = await runAutonomousTestingSession({
      driver,
      appId: "admin-fake",
      objective: OBJECTIVE,
      artifactDir: tempDir("uta-collection-run2-"),
      resumeFrom: checkpointPath,
      budgets: { maxActions: 120, maxTestCases: 20, maxScreens: 6, maxRuntimeMs: 120_000 },
    })
    const resumedKeys = second.executedCases.map(testCase => testCase.key)
    // The record verified in the first run is counted, and no case tried it again.
    expect(second.collectionProgress!.detailVerified).toBe(4)
    expect(second.collectionProgress!.verifiedEarlier).toBe(1)
    expect(second.collectionProgress!.status).toBe("COMPLETED")
    expect(second.collectionProgress!.failures).toEqual([])
    expect(resumedKeys).not.toContain("COL-OFFER-LIST-1-R1")
    expect(resumedKeys).not.toContain("COL-OFFER-LIST-1-R1-PROBE")
    // No case key runs twice inside one run, and the exception is only a probe whose record was
    // never verified: it proves the way in again so its collection's remaining records are read.
    expect(new Set(resumedKeys).size).toBe(resumedKeys.length)
    expect(second.objectiveCompleted).toBe(true)
    expect(loadAutonomousCheckpoint(second.checkpointPath!)?.collectionRecords).toHaveLength(5)
  })

  it("reports a detail that contradicts its listing as an application defect, not a grounding failure", async () => {
    const driver = new FakeAdminDriver()
    // The listing says BOC for "40% off at Colombo City Centre"; its detail shows another bank.
    driver.wrongDetail.add("40% off at Colombo City Centre")
    const report = await runAutonomousTestingSession({
      driver,
      appId: "admin-fake",
      objective: OBJECTIVE,
      artifactDir: tempDir("uta-collection-mismatch-"),
      budgets: { maxActions: 120, maxTestCases: 20, maxScreens: 6, maxRuntimeMs: 120_000 },
    })

    const collection = report.collectionProgress!
    const bad = collection.collections!.flatMap(outcome => outcome.records).find(record => record.title === "40% off at Colombo City Centre")!
    // The detail still shows the record's name, but not the bank its listing showed.
    expect(bad.status).toBe("failed")
    expect(["ASSERTION_FAILURE", "DETAIL_MISMATCH"]).toContain(bad.failure)
    expect(bad.possibleApplicationDefect).toBe(true)
    expect(collection.failureCounts?.ASSERTION_FAILURE ?? 0).toBe(1)
    // The remaining records are unaffected and still verified.
    expect(collection.detailVerified).toBe(4)
    expect(collection.status).toBe("PARTIAL")
    const verifyFields = report.subgoals.find(subgoal => subgoal.id === "verify-fields")!
    expect(verifyFields.status).toBe("FAILED")
    expect(verifyFields.blockerReason).toMatch(/40% off at Colombo City Centre/)
    // The supported contradiction is reproduced and admitted; a record flag alone is not the finding.
    expect(collection.defectCandidates?.some(candidate => candidate.title === "40% off at Colombo City Centre" && candidate.reproducible)).toBe(true)
    expect(report.defects.some(defect => defect.kind === "cross_view_inconsistency" && defect.evidence.targetLabel === "40% off at Colombo City Centre")).toBe(true)
    expect(report.investigations.some(investigation => investigation.regressionCase?.tags.includes("collection"))).toBe(true)
    expect(report.defects.filter(defect => defect.evidence.targetLabel === "40% off at Colombo City Centre")).toHaveLength(1)

    const resumed = await runAutonomousTestingSession({
      driver,
      appId: "admin-fake",
      objective: OBJECTIVE,
      artifactDir: tempDir("uta-collection-mismatch-resume-"),
      resumeFrom: report.checkpointPath,
      budgets: { maxActions: 120, maxTestCases: 20, maxScreens: 6, maxRuntimeMs: 120_000 },
    })
    expect(resumed.defects.filter(defect => defect.kind === "cross_view_inconsistency")).toHaveLength(1)
  }, 180_000)
})
