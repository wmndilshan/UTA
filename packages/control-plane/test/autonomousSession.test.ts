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
  type UiNode,
} from "@uta/core"
import { runAutonomousTestingSession } from "../src/autonomousSession"

class MockSessionDriver implements DeviceDriver {
  readonly platform = "web" as const
  readonly performed: Action[] = []
  starts = 0
  stops = 0
  screen = "catalog"
  records: string[] = ["Laptop Pro", "Wireless Mouse"]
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
          children: this.records.map((r, idx) => ({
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
    this.performed.push(action)
    if (action.type === "typeText" && action.text) {
      if (action.text.includes("ITEM-") || action.text.includes("Tablet")) {
        this.records.push(action.text)
      }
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
        maxRuntimeMs: 30_000,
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
        maxRuntimeMs: 30_000,
      },
    })

    expect(report.executedCases.length).toBe(2)
  })
})
