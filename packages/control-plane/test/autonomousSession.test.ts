import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it, vi } from "vitest"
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
  type UiNode,
} from "@uta/core"
import { runAutonomousTestingSession } from "../src/autonomy/autonomousSession"
import { tempDir } from "../../tools/test/tempDir"
import type { ModelTiers } from "@uta/llm"

// Every executed case reports $0.60 of LLM spend, so cost budgets are observable without an API key.
const caseRunsByDriver = new WeakMap<object, number>()
vi.mock("../src/runner", async importOriginal => {
  const actual = await importOriginal<typeof import("../src/runner")>()
  return {
    ...actual,
    runCase: async (options: Parameters<typeof actual.runCase>[0]) => {
      const driver = options.driver as { dead?: boolean; dieOnCaseRun?: number }
      const runNumber = (caseRunsByDriver.get(driver) ?? 0) + 1
      caseRunsByDriver.set(driver, runNumber)
      // Test hook: the browser closes just before this case starts.
      if (driver.dieOnCaseRun === runNumber) driver.dead = true
      // A session that is told a model is configured (so the LLM budgets apply to it) still runs
      // every case without one here: no provider is ever contacted by these tests.
      const report = await actual.runCase({ ...options, tiers: undefined })
      report.metrics.estimatedCostUsd = 0.6
      return report
    },
  }
})

/** Marks a session as spend-capable. Never resolves a model: the runner mock removes it. */
const spendCapable: ModelTiers = { fast: "openai:test-fast", strong: "openai:test-strong" }

function artifactDir(): string {
  return tempDir("uta-session-")
}

class MockSessionDriver implements DeviceDriver {
  readonly platform = "web" as const
  readonly performed: Action[] = []
  starts = 0
  stops = 0
  screen = "catalog"
  records: string[] = ["Laptop Pro", "Wireless Mouse"]
  /** Rows the form has saved: each holds the values typed since the previous save. */
  readonly saved: string[][] = []
  /** Simulates a closed browser: every call fails the way Playwright reports it. */
  dead = false
  /** The case run number at which the browser closes (see the runner mock). */
  dieOnCaseRun?: number
  private draft: string[] = []
  private query = ""
  private readonly snapshots = new SnapshotCache()

  capabilities(): CapabilityMatrix {
    const actions = Object.fromEntries(
      ACTION_TYPES.map(type => [type, "LIVE_VERIFIED" as CapabilityStatus])
    ) as CapabilityMatrix["actions"]
    return {
      platform: "web",
      driver: "mock-session",
      actions,
      observe: "LIVE_VERIFIED",
      screenshot: "LIVE_VERIFIED",
      logs: "LIVE_VERIFIED",
    }
  }

  async start(): Promise<void> { this.starts++ }
  async stop(): Promise<ArtifactRef[]> { this.stops++; return [] }
  async screenshot(): Promise<Buffer> { return Buffer.from("") }
  async appState(): Promise<AppState> {
    return { appId: "mock-inventory", foreground: true, location: `http://localhost/${this.screen}` }
  }

  async observe(): Promise<Observation> {
    if (this.dead) throw new Error("Target page, context or browser has been closed")
    const root: UiNode = {
      id: "root",
      role: "document",
      name: "Inventory Dashboard",
      enabled: true,
      children: [
        { id: "h1", role: "heading", name: "Inventory Catalog", enabled: true, children: [] },
        { id: "search", role: "searchbox", name: "Search Products", enabled: true, children: [] },
        { id: "cat-sel", role: "combobox", name: "Category", enabled: true, children: [] },
        { id: "th-price", role: "columnheader", name: "Price", enabled: true, children: [] },
        {
          id: "table",
          role: "table",
          name: "Product Table",
          enabled: true,
          children: [
            ...this.records.filter(r => r.toLowerCase().includes(this.query)).map((r, idx) => ({
              id: `row-${idx}`,
              role: "row",
              name: r,
              text: `${r} $${(idx + 1) * 50}.00 Hardware`,
              enabled: true,
              children: [
                { id: `cell-${idx}-name`, role: "cell", text: r, enabled: true, children: [] },
                { id: `cell-${idx}-price`, role: "cell", text: `$${(idx + 1) * 50}.00`, enabled: true, children: [] },
              ],
            })),
            ...this.saved.map((values, idx) => ({
              id: `row-saved-${idx}`,
              role: "row",
              name: values[0],
              text: values.join(" "),
              enabled: true,
              children: values.map((value, cell) => ({ id: `cell-saved-${idx}-${cell}`, role: "cell", text: value, enabled: true, children: [] })),
            })),
          ],
        },
        // Form
        {
          id: "form-prod",
          role: "form",
          name: "Add Product Form",
          enabled: true,
          children: [
            { id: "inp-sku", role: "textbox", name: "SKU", nativeClass: "required", enabled: true, children: [] },
            { id: "inp-name", role: "textbox", name: "Product Name", nativeClass: "required", enabled: true, children: [] },
            { id: "inp-price", role: "spinbutton", name: "Price", nativeClass: "required", enabled: true, children: [] },
            { id: "btn-save", role: "button", name: "Save", enabled: true, children: [] },
            // Seeded no-op button
            { id: "btn-noop", role: "button", name: "Export CSV", enabled: true, children: [] },
          ],
        },
      ],
    }
    const snapshotId = this.snapshots.remember(root)
    return {
      snapshotId,
      platform: "web",
      capturedAt: new Date().toISOString(),
      app: await this.appState(),
      root,
      signature: screenSignature(root),
      nodeCount: 15,
      truncated: false,
      signals: emptySignals(),
    }
  }

  async perform(action: Action): Promise<ActionResult> {
    if (this.dead) throw new Error("WebDriver not started (or every tab was closed)")
    this.performed.push(action)
    if (action.type === "typeText" && action.text) {
      this.draft.push(action.text)
      if (action.text.includes("ITEM-") || action.text.includes("Tablet")) {
        this.records.push(action.text)
      }
    }
    // The search box filters the rows, as a working search does.
    if (action.type === "typeText" && "elementId" in action.target && action.target.elementId === "search") {
      this.query = action.text ?? ""
    }
    // "Save" stores what was typed, as a working create form does.
    if (action.type === "tap" && "elementId" in action.target && action.target.elementId === "btn-save") {
      if (this.draft.length) this.saved.push(this.draft)
      this.draft = []
    }
    return ok()
  }
}

describe("Milestone A & B: Complete Autonomous Testing Loop", () => {
  it("executes the full autonomous QA loop from raw target to final QA report", async () => {
    const driver = new MockSessionDriver()
    const events: string[] = []

    const report = await runAutonomousTestingSession({
      driver,
      appId: "mock-inventory",
      budgets: {
        maxActions: 30,
        maxTestCases: 4,
        maxRuntimeMs: 120_000,
      },
      onEvent: ev => events.push(`[${ev.type}] ${ev.message}`),
    })

    // Verify session metadata
    expect(report.sessionId).toBeDefined()
    expect(report.appId).toBe("mock-inventory")
    expect(report.platform).toBe("web")
    expect(report.durationMs).toBeGreaterThan(0)

    // Verify feature discovery
    expect(report.features.length).toBeGreaterThan(0)
    expect(report.features.some(f => f.category === "search_filter")).toBe(true)
    expect(report.features.some(f => f.category === "tables")).toBe(true)

    // Verify generated and executed test cases
    expect(report.generatedCases.length).toBeGreaterThan(0)
    expect(report.executedCases.length).toBeGreaterThan(0)
    expect(report.executedCases.length).toBeLessThanOrEqual(4)

    // Verify run reports
    expect(report.runReports.length).toBe(report.executedCases.length)

    // Verify coverage metrics
    expect(report.coverage.screenCoverage.visited).toBeGreaterThan(0)
    expect(report.coverage.overallPercent).toBeGreaterThan(0)

    // Typing a value into a field is not a validation bypass: nothing has been submitted.
    expect(report.defects.filter(defect => defect.kind === "validation_bypass")).toEqual([])
    // The form saves what was typed, so the create case is neither a no-op nor a failed save.
    expect(report.defects.filter(defect => defect.kind === "noop_button")).toEqual([])
    expect(report.runReports.find(run => run.title.startsWith("Create new entity"))?.status).toBe("passed")

    // Verify report summary (Phase 11 wording)
    expect(report.summary).toContain("mock-inventory")
    expect(report.objectiveCompleted !== undefined).toBe(true)
    expect(report.subgoals.length).toBeGreaterThan(0)
    expect(events.some(e => e.includes("Phase 1"))).toBe(true)
    expect(events.some(e => e.includes("Phase 2"))).toBe(true)
    expect(events.some(e => e.includes("Phase 3"))).toBe(true)
    expect(driver.starts).toBe(0)
    expect(driver.stops).toBe(0)
  })

  it("respects test case and action budgets and stops gracefully", async () => {
    const driver = new MockSessionDriver()

    const report = await runAutonomousTestingSession({
      driver,
      appId: "mock-inventory",
      budgets: {
        maxActions: 50,
        maxTestCases: 2, // Strict budget: only 2 cases
        // The product's default runtime: the case cap is what this test is about.
        maxRuntimeMs: 120_000,
      },
    })

    expect(report.executedCases.length).toBe(2)
  })

  it("writes per-case and aggregate reports, and reports real LLM spend", async () => {
    const dir = artifactDir()
    const report = await runAutonomousTestingSession({
      driver: new MockSessionDriver(),
      appId: "mock-inventory",
      artifactDir: dir,
      budgets: { maxActions: 50, maxTestCases: 2, maxRuntimeMs: 120_000, maxCostUsd: 10 },
    })

    expect(report.runReports.length).toBeGreaterThan(0)
    expect(report.budgetUsage.estimatedCostUsd).toBeCloseTo(0.6 * report.runReports.length)

    // Aggregate artifacts: one JUnit file for CI and an index linking the per-case pages.
    expect(report.sessionArtifacts?.reportsDir).toBe(join(dir, "reports"))
    expect(readFileSync(report.sessionArtifacts!.junit, "utf8")).toContain(`tests="${report.runReports.length}"`)
    expect(readFileSync(report.sessionArtifacts!.index, "utf8")).toContain(`${report.runReports.length} cases`)
    for (const caseReport of report.runReports) {
      const caseDir = join(dir, "reports", "cases", caseReport.caseKey.replace(/[^A-Za-z0-9_.-]/g, "_"))
      expect(existsSync(join(caseDir, "report.html"))).toBe(true)
      expect(existsSync(join(caseDir, "junit.xml"))).toBe(true)
      expect(JSON.parse(readFileSync(join(caseDir, "report.json"), "utf8"))).toMatchObject({ caseKey: caseReport.caseKey })
    }
  })

  it("stops before the next case once the cost budget is reached", async () => {
    // $0.60 a case against a $1 budget: the second case is still affordable, the third is never started.
    const capped = await runAutonomousTestingSession({
      driver: new MockSessionDriver(),
      appId: "mock-inventory",
      tiers: spendCapable,
      artifactDir: artifactDir(),
      budgets: { maxActions: 50, maxTestCases: 10, maxRuntimeMs: 120_000, maxCostUsd: 1 },
    })
    expect(capped.generatedCases.length).toBeGreaterThan(2)
    expect(capped.executedCases.length).toBe(2)
    expect(capped.budgetUsage.estimatedCostUsd).toBeCloseTo(1.2)

    // A zero budget admits no case at all, and says why it stopped.
    const free = await runAutonomousTestingSession({
      driver: new MockSessionDriver(),
      appId: "mock-inventory",
      tiers: spendCapable,
      artifactDir: artifactDir(),
      budgets: { maxActions: 50, maxTestCases: 10, maxRuntimeMs: 120_000, maxCostUsd: 0 },
    })
    expect(free.executedCases).toHaveLength(0)
    expect(free.sessionArtifacts).toBeUndefined()
    expect(free.stoppingReason).toBe("budget_exhausted_cost")
  })

  it("names the LLM call budget, not the case cap, when that is what stopped the session", async () => {
    // Nothing has been spent, so only a limit of zero can stop the very first case.
    const capped = await runAutonomousTestingSession({
      driver: new MockSessionDriver(),
      appId: "mock-inventory",
      tiers: spendCapable,
      artifactDir: artifactDir(),
      budgets: { maxActions: 50, maxTestCases: 10, maxRuntimeMs: 120_000, maxLlmCalls: 0 },
    })
    expect(capped.generatedCases.length).toBeGreaterThan(0)
    expect(capped.schedule?.queued).toBeGreaterThan(0)
    expect(capped.executedCases).toHaveLength(0)
    expect(capped.stoppingReason).toBe("budget_exhausted_llm_calls")
  })

  it("runs cases without a model however small the LLM budgets are, because nothing can be spent", async () => {
    // A real run (`--max-llm-calls 0`, no provider key): "0 >= 0" stopped the session before
    // every case and reported a budget stop, although no call or cost was ever possible.
    const driver = new MockSessionDriver()
    const report = await runAutonomousTestingSession({
      driver,
      appId: "mock-inventory",
      artifactDir: artifactDir(),
      budgets: { maxActions: 50, maxTestCases: 3, maxRuntimeMs: 120_000, maxLlmCalls: 0, maxCostUsd: 0 },
    })
    expect(report.budgetUsage.llmCalls).toBe(0)
    expect(report.generatedCases.length).toBeGreaterThan(0)
    expect(report.executedCases.length).toBeGreaterThan(0)
    expect(report.stoppingReason).not.toMatch(/^budget_exhausted_(llm_calls|cost)$/)
  })

  it("does not report the objective complete when a budget stop leaves scheduled cases unexecuted", async () => {
    // The first case fits a $0.60 budget; the second does not start, although more were scheduled.
    const report = await runAutonomousTestingSession({
      driver: new MockSessionDriver(),
      appId: "mock-inventory",
      tiers: spendCapable,
      artifactDir: artifactDir(),
      budgets: { maxActions: 50, maxTestCases: 10, maxRuntimeMs: 120_000, maxCostUsd: 0.6 },
    })
    expect(report.executedCases).toHaveLength(1)
    expect(report.schedule?.queued).toBeGreaterThan(1)

    // Before: one executed case made "execute-workflows" complete, the budget stop was overwritten
    // with "all_objectives_completed", and no resume was offered for the cases never run.
    expect(report.stoppingReason).toBe("budget_exhausted_cost")
    expect(report.objectiveCompleted).toBe(false)
    expect(report.incompleteSubgoals).toContain("execute-workflows")
    expect(report.subgoals.find(subgoal => subgoal.id === "execute-workflows")?.progress).toContain("not run (budget_exhausted_cost)")
    expect(report.resumeAvailable).toBe(true)
  })

  it("does not forget cases completed before an interruption when a resumed run is interrupted again", async () => {
    const first = await runAutonomousTestingSession({
      driver: new MockSessionDriver(),
      appId: "mock-inventory",
      artifactDir: artifactDir(),
      budgets: { maxActions: 50, maxTestCases: 1, maxRuntimeMs: 120_000 },
    })
    expect(first.stoppingReason).toBe("budget_exhausted_cases")
    const firstKey = first.executedCases[0]!.key
    const checkpoint1 = JSON.parse(readFileSync(first.checkpointPath!, "utf8")) as { completedCaseKeys: string[]; pendingCaseKeys: string[] }
    expect(checkpoint1.completedCaseKeys).toEqual([firstKey])
    expect(checkpoint1.pendingCaseKeys.length).toBeGreaterThan(0)

    const second = await runAutonomousTestingSession({
      driver: new MockSessionDriver(),
      appId: "mock-inventory",
      artifactDir: artifactDir(),
      resumeFrom: first.checkpointPath,
      budgets: { maxActions: 50, maxTestCases: 1, maxRuntimeMs: 120_000 },
    })
    const secondKey = second.executedCases[0]!.key
    expect(second.executedCases.map(c => c.key)).not.toContain(firstKey)
    expect(secondKey).not.toBe(firstKey)
    const checkpoint2 = JSON.parse(readFileSync(second.checkpointPath!, "utf8")) as { completedCaseKeys: string[]; pendingCaseKeys: string[] }
    // Before: this checkpoint listed only `secondKey`. The next resume then repeated the first
    // case — state-changing work included — because the earlier completion was forgotten.
    expect(checkpoint2.completedCaseKeys).toEqual(expect.arrayContaining([firstKey, secondKey]))
    expect(checkpoint2.pendingCaseKeys).not.toEqual(expect.arrayContaining([firstKey, secondKey]))

    const third = await runAutonomousTestingSession({
      driver: new MockSessionDriver(),
      appId: "mock-inventory",
      artifactDir: artifactDir(),
      resumeFrom: second.checkpointPath,
      budgets: { maxActions: 50, maxTestCases: 10, maxRuntimeMs: 120_000 },
    })
    const thirdKeys = third.executedCases.map(c => c.key)
    expect(thirdKeys).not.toContain(firstKey)
    expect(thirdKeys).not.toContain(secondKey)
    expect(thirdKeys.length).toBeGreaterThan(0)
  })

  it("stops with driver_lost and keeps untested cases pending when the browser closes mid-session", async () => {
    const driver = new MockSessionDriver()
    driver.dieOnCaseRun = 2
    const report = await runAutonomousTestingSession({
      driver,
      appId: "mock-inventory",
      artifactDir: artifactDir(),
      budgets: { maxActions: 50, maxTestCases: 10, maxRuntimeMs: 120_000 },
    })
    // Before: after the browser closed the session ran every remaining case in milliseconds,
    // each returning an error report, and wrote them all into completedCaseKeys.
    expect(report.schedule?.queued).toBeGreaterThan(2)
    expect(report.runReports.map(r => r.status)).toEqual([report.runReports[0]!.status, "error"])
    expect(report.runReports[0]!.status).not.toBe("error")
    expect(report.stoppingReason).toBe("driver_lost")
    expect(report.objectiveCompleted).toBe(false)
    expect(report.resumeAvailable).toBe(true)
    expect(report.subgoals.find(subgoal => subgoal.id === "execute-workflows")?.progress).toContain("not run (driver_lost)")

    const checkpoint = JSON.parse(readFileSync(report.checkpointPath!, "utf8")) as { completedCaseKeys: string[]; pendingCaseKeys: string[]; stoppingReason: string }
    const firstKey = report.executedCases[0]!.key
    const erroredKey = report.executedCases[1]!.key
    expect(checkpoint.completedCaseKeys).toEqual([firstKey])
    expect(checkpoint.completedCaseKeys).not.toContain(erroredKey)
    expect(checkpoint.pendingCaseKeys).toEqual(expect.arrayContaining([erroredKey]))
    expect(checkpoint.stoppingReason).toBe("driver_lost")

    // A resume retries the errored case and skips the one that actually completed.
    const resumed = await runAutonomousTestingSession({
      driver: new MockSessionDriver(),
      appId: "mock-inventory",
      artifactDir: artifactDir(),
      resumeFrom: report.checkpointPath,
      budgets: { maxActions: 50, maxTestCases: 10, maxRuntimeMs: 120_000 },
    })
    const resumedKeys = resumed.executedCases.map(c => c.key)
    expect(resumedKeys).not.toContain(firstKey)
    expect(resumedKeys).toContain(erroredKey)
  })

  it("names the time budget when the scheduler defers every admitted case for lack of time", async () => {
    const report = await runAutonomousTestingSession({
      driver: new MockSessionDriver(),
      appId: "mock-inventory",
      artifactDir: artifactDir(),
      budgets: { maxActions: 50, maxTestCases: 10, maxRuntimeMs: 1_000 },
    })
    // Before: schedule queued 0 and deferred all 5, and the report said "partial_objectives".
    expect(report.schedule?.queued).toBe(0)
    expect(report.schedule?.deferred).toBeGreaterThan(0)
    expect(report.executedCases).toHaveLength(0)
    expect(report.stoppingReason).toBe("budget_exhausted_time")
    expect(report.objectiveCompleted).toBe(false)
    expect(report.resumeAvailable).toBe(true)
  })

  it("does not count defect detection as done when no case was executed", async () => {
    const report = await runAutonomousTestingSession({
      driver: new MockSessionDriver(),
      appId: "mock-inventory",
      tiers: spendCapable,
      artifactDir: artifactDir(),
      budgets: { maxActions: 50, maxTestCases: 10, maxRuntimeMs: 120_000, maxCostUsd: 0 },
    })
    expect(report.executedCases).toHaveLength(0)
    expect(report.objectiveCompleted).toBe(false)
    expect(report.incompleteSubgoals).toEqual(expect.arrayContaining(["execute-workflows", "detect-defects"]))
  })
})
