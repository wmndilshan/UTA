import { describe, expect, it } from "vitest"
import {
  ACTION_TYPES,
  emptySignals,
  ok,
  screenSignature,
  SnapshotCache,
  TestCase,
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
import { compileCase } from "@uta/testgen"
import { runCase } from "../src"

/** Like an Android RecyclerView: only `window` rows exist in the tree; scrolling shifts them. */
class RecycledListDriver implements DeviceDriver {
  readonly platform = "android" as const
  top = 0
  opened?: string
  readonly scrolls: string[] = []
  private readonly snapshots = new SnapshotCache()
  constructor(private readonly titles: string[], private readonly window = 4) {}

  capabilities(): CapabilityMatrix {
    const actions = Object.fromEntries(ACTION_TYPES.map(type => [type, "LIVE_VERIFIED" as CapabilityStatus])) as CapabilityMatrix["actions"]
    return { platform: "android", driver: "recycled-fake", actions, observe: "LIVE_VERIFIED", screenshot: "LIVE_VERIFIED", logs: "LIVE_VERIFIED" }
  }
  async start(): Promise<void> {}
  async stop(): Promise<ArtifactRef[]> { return [] }
  async screenshot(): Promise<Buffer> { return Buffer.from("") }
  async appState(): Promise<AppState> { return { appId: "videos", foreground: true, location: this.opened ? "player" : "results" } }

  async observe(): Promise<Observation> {
    let n = 0
    const rows: UiNode[] = this.opened
      ? [{ id: `p${++n}`, role: "text", name: `Now playing: ${this.opened}`, enabled: true, children: [] }]
      : this.titles.slice(this.top, this.top + this.window).map(title => title
        ? { id: `r${++n}`, role: "button", name: `${title}, 1 million views – play video`, clickable: true, enabled: true, bounds: { x: 0, y: n * 100, width: 700, height: 100 }, children: [] }
        // An unlabelled shelf row (e.g. a Shorts grid that is not exposed to accessibility).
        : { id: `r${++n}`, role: "generic", enabled: true, bounds: { x: 0, y: n * 100, width: 700, height: 100 }, children: [] })
    const root: UiNode = { id: "root", role: "document", enabled: true, children: [{ id: "list", role: "scrollview", enabled: true, children: rows }] }
    const snapshotId = this.snapshots.remember(root)
    return { snapshotId, platform: "android", capturedAt: "", app: await this.appState(), root, signature: screenSignature(root), nodeCount: 20, truncated: false, signals: emptySignals() }
  }

  async perform(action: Action): Promise<ActionResult> {
    const nodes = this.snapshots.check(action)
    if (!Array.isArray(nodes)) return nodes
    this.snapshots.invalidate()
    if (action.type === "scroll") {
      this.scrolls.push(action.direction)
      const step = Math.max(1, Math.floor(this.window / 2))
      this.top = action.direction === "down" ? Math.min(this.titles.length - this.window, this.top + step) : Math.max(0, this.top - step)
    }
    if (action.type === "tap") this.opened = nodes[0]!.name!.split(",")[0]
    return ok()
  }
}

describe("forEach over a recycled (scrolling) list", () => {
  it("reads items in order across scrolls, then reaches back to item 2 by its identity", async () => {
    const titles = Array.from({ length: 9 }, (_, i) => `Song ${i + 1}`)
    const driver = new RecycledListDriver(titles)
    const ir = compileCase(TestCase.parse({
      key: "R-1", title: "results", setup: { launch: false },
      steps: [
        { action: "Read each result", forEach: { id: "results", items: { role: "button", text: "views" }, limit: 6 }, steps: [{ action: "Read the item" }] },
        { action: "Open result 2", item: { of: "results", number: 2 }, expect: [{ kind: "textContains", text: "Now playing: Song 2" }] },
      ],
    }))
    const report = await runCase({ ir, driver, appId: "videos", screenshots: false, verifyTimeoutMs: 200 })
    expect(report.status).toBe("passed")
    const reads = report.steps.slice(0, 6)
    expect(reads.map(step => step.evidence?.text.split(",")[0])).toEqual(["Song 1", "Song 2", "Song 3", "Song 4", "Song 5", "Song 6"])
    expect(report.steps[6]!.item).toEqual({ ordinal: 2, label: "Song 2, 1 million views – play video" })
    // It scrolled down to discover items 5–6, then back up for item 2.
    expect(driver.scrolls[0]).toBe("down")
    expect(driver.scrolls.at(-1)).toBe("up")
  })

  it("crosses unlabelled shelves without flip-flopping, both down and back up", async () => {
    // The fake scrolls one row at a time, so a 4-row shelf stays within the 6-empty-scroll budget.
    const titles = ["Song 1", "Song 2", "", "", "", "", "Song 3", "Song 4"]
    const driver = new RecycledListDriver(titles, 2)
    const ir = compileCase(TestCase.parse({
      key: "R-3", title: "shelf", setup: { launch: false },
      steps: [
        { action: "Read each result", forEach: { id: "results", items: { role: "button", text: "views" }, limit: 4 }, steps: [{ action: "Read the item" }] },
        { action: "Open result 1", item: { of: "results", number: 1 }, expect: [{ kind: "textContains", text: "Now playing: Song 1" }] },
      ],
    }))
    const report = await runCase({ ir, driver, appId: "videos", screenshots: false, verifyTimeoutMs: 200 })
    expect(report.status).toBe("passed")
    const back = driver.scrolls.slice(driver.scrolls.lastIndexOf("down") + 1)
    expect(back.length).toBeGreaterThan(0)
    expect(back.every(direction => direction === "up")).toBe(true)
  })

  it("fails honestly when the list ends before the limit", async () => {
    const driver = new RecycledListDriver(["Only 1", "Only 2", "Only 3"], 4)
    const ir = compileCase(TestCase.parse({
      key: "R-2", title: "short list", setup: { launch: false },
      steps: [{ action: "Read each result", forEach: { id: "results", items: { role: "button", text: "views" }, limit: 5 }, steps: [{ action: "Read the item" }] }],
    }))
    const report = await runCase({ ir, driver, appId: "videos", screenshots: false, verifyTimeoutMs: 200, maxAttempts: 2 })
    expect(report.steps.map(step => step.status)).toEqual(["passed", "passed", "passed", "failed", "failed"])
    expect(report.status).toBe("failed")
  })
})
