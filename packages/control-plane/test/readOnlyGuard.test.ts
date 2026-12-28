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
import { runCase } from "../src/runner"
import { withReadOnlyGuard } from "../src/readOnlyGuard"

class MutatingDriver implements DeviceDriver {
  readonly platform = "web" as const
  saved = false
  deleted = false
  opened = false
  readonly performed: string[] = []
  private readonly snapshots = new SnapshotCache()
  capabilities(): CapabilityMatrix {
    const actions = Object.fromEntries(ACTION_TYPES.map(type => [type, "LIVE_VERIFIED" as CapabilityStatus])) as CapabilityMatrix["actions"]
    return { platform: "web", driver: "mutating-fake", actions, observe: "LIVE_VERIFIED", screenshot: "LIVE_VERIFIED", logs: "LIVE_VERIFIED" }
  }
  async start(): Promise<void> {}
  async stop(): Promise<ArtifactRef[]> { return [] }
  async screenshot(): Promise<Buffer> { return Buffer.from("") }
  async appState(): Promise<AppState> { return { appId: "shop", foreground: true, location: this.opened ? "/detail" : "/" } }
  async observe(): Promise<Observation> {
    const root: UiNode = {
      id: "root", role: "document", enabled: true, children: this.opened
        ? [
            { id: "h", role: "heading", name: "Keells Super", enabled: true, children: [] },
            { id: "save", role: "button", name: "Save", clickable: true, enabled: true, children: [] },
          ]
        : [
            { id: "card", role: "button", name: "Keells Super merchant card", clickable: true, enabled: true, children: [
              { id: "open", role: "button", name: "Open", clickable: true, enabled: true, children: [] },
              { id: "del", role: "button", name: "Delete", clickable: true, enabled: true, children: [] },
            ] },
            { id: "fav", role: "switch", name: "Favorite", clickable: true, enabled: true, children: [] },
            { id: "mystery", role: "button", name: "Do the thing", clickable: true, enabled: true, children: [] },
          ],
    }
    const snapshotId = this.snapshots.remember(root)
    return { snapshotId, platform: "web", capturedAt: "", app: await this.appState(), root, signature: screenSignature(root), nodeCount: 8, truncated: false, signals: emptySignals() }
  }
  async perform(action: Action): Promise<ActionResult> {
    const nodes = this.snapshots.check(action)
    if (!Array.isArray(nodes)) return nodes
    this.performed.push(action.type === "tap" ? `tap:${nodes[0]?.name}` : action.type)
    this.snapshots.invalidate()
    if (action.type === "tap" && nodes[0]?.name === "Save") this.saved = true
    if (action.type === "tap" && nodes[0]?.name === "Delete") this.deleted = true
    if (action.type === "tap" && (nodes[0]?.name === "Open" || nodes[0]?.id === "card")) this.opened = true
    if (action.type === "tap" && nodes[0]?.name === "Favorite") this.saved = true
    return ok()
  }
}

describe("read-only execution guard", () => {
  it("lets a generated case open a record and refuses Save, Delete, Favorite and unknown actions", async () => {
    const driver = new MutatingDriver()
    const guarded = withReadOnlyGuard(driver)
    await guarded.start()
    let observation = await guarded.observe()
    const open = await guarded.perform({ type: "tap", target: { snapshotId: observation.snapshotId, elementId: "open" } })
    expect(open.ok).toBe(true)
    expect(driver.opened).toBe(true)

    observation = await guarded.observe()
    const save = await guarded.perform({ type: "tap", target: { snapshotId: observation.snapshotId, elementId: "save" } })
    expect(save.ok).toBe(false)
    expect(save.failure?.kind).toBe("denied")
    expect(driver.saved).toBe(false)

    const fresh = new MutatingDriver()
    const wrap = withReadOnlyGuard(fresh)
    const screen = await wrap.observe()
    expect((await wrap.perform({ type: "tap", target: { snapshotId: screen.snapshotId, elementId: "del" } })).ok).toBe(false)
    expect(fresh.deleted).toBe(false)
    const again = await wrap.observe()
    expect((await wrap.perform({ type: "tap", target: { snapshotId: again.snapshotId, elementId: "fav" } })).ok).toBe(false)
    const third = await wrap.observe()
    expect((await wrap.perform({ type: "tap", target: { snapshotId: third.snapshotId, elementId: "mystery" } })).ok).toBe(false)
  })

  it("blocks a resumed or generated case from tapping Save even when the case asks for it", async () => {
    const driver = new MutatingDriver()
    driver.opened = true
    const ir = compileCase(TestCase.parse({
      key: "SAVE-1",
      title: "save",
      steps: [{ action: 'Tap "Save"', do: { type: "tap", target: { role: "button", name: "Save" } } }],
    }))
    const report = await runCase({ ir, driver, appId: "shop", screenshots: false, readOnly: true, maxAttempts: 1, verifyTimeoutMs: 200 })
    expect(driver.saved).toBe(false)
    expect(report.steps[0]!.status).toBe("blocked")
    expect(report.steps[0]!.error).toMatch(/read-only/)
  })
})
