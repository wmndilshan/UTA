import { join } from "node:path"
import { beforeEach, describe, expect, it } from "vitest"
import { ACTION_TYPES, emptySignals, ok, screenSignature, SnapshotCache, type Action, type CapabilityMatrix, type DeviceDriver, type Observation, type UiNode } from "@uta/core"
import { FileCaseStore } from "@uta/testgen"
import { tempDir } from "../../tools/test/tempDir"
import { Gateway } from "../src/gateway"

const button = (id: string, name: string): UiNode => ({ id, role: "button", name, enabled: true, clickable: true, children: [] })

/** Two same-named buttons; the second one opens a detail. */
class ListDriver implements DeviceDriver {
  readonly platform = "android" as const
  opened = false
  private readonly snapshots = new SnapshotCache()
  private root!: UiNode
  capabilities(): CapabilityMatrix {
    return { platform: "android", driver: "fake", actions: Object.fromEntries(ACTION_TYPES.map(type => [type, "IMPLEMENTED"])) as CapabilityMatrix["actions"], observe: "IMPLEMENTED", screenshot: "IMPLEMENTED", logs: "IMPLEMENTED" }
  }
  async start() { this.opened = false }
  async stop() { return [] }
  async screenshot() { return Buffer.from("") }
  async appState() { return { appId: "shop", foreground: true, location: "main" } }
  async observe(): Promise<Observation> {
    this.root = { id: "root", role: "document", enabled: true, children: this.opened ? [{ id: "t", role: "text", text: "Offer details", enabled: true, children: [] }, button("del", "Delete account")] : [button("a", "View"), button("b", "View")] }
    return { snapshotId: this.snapshots.remember(this.root), platform: "android", capturedAt: "", app: await this.appState(), root: this.root, signature: screenSignature(this.root), nodeCount: 3, truncated: false, signals: emptySignals() }
  }
  async groundedScreenshot() {
    return { snapshotId: this.snapshots.latestId!, image: Buffer.from(""), marks: this.root.children.filter(n => n.role === "button").map((n, i) => ({ mark: i + 1, elementId: n.id })) }
  }
  async perform(action: Action) {
    if (action.type === "launchApp" || action.type === "terminateApp") { this.opened = false; return ok() }
    const nodes = this.snapshots.check(action)
    if (!Array.isArray(nodes)) return nodes
    this.snapshots.invalidate()
    if (action.type === "tap" && nodes[0]?.id === "b") this.opened = true
    return ok()
  }
}

describe("acting by mark and recording a test case", () => {
  const target = { platform: "android", packageName: "shop" }
  let dir: string
  let gateway: Gateway

  beforeEach(() => {
    dir = tempDir("uta-gw-record-")
    gateway = new Gateway({ createDriver: () => new ListDriver(), casesDir: join(dir, "cases"), runsDir: join(dir, "runs"), stateDir: join(dir, "state") })
  })

  it("records a tap on a mark as a case that replays and passes", async () => {
    const screen = await gateway.call("device_observe", { target, grounded: true, restart: true }) as { grounding: { marks: unknown[] } }
    expect(screen.grounding.marks).toEqual([{ mark: 1, elementId: "a", role: "button", label: "View" }, { mark: 2, elementId: "b", role: "button", label: "View" }])
    await expect(gateway.call("device_act", { mark: 2 })).resolves.toMatchObject({ ok: true, action: 'tap button "View"', recordedSteps: 1 })
    await expect(gateway.call("record_case", { key: "OPEN-1", title: "Open" })).rejects.toThrow("device_check")
    await expect(gateway.call("device_check", { text: "Not there" })).resolves.toMatchObject({ status: "fail" })
    await expect(gateway.call("device_check", { text: "Offer details" })).resolves.toMatchObject({ status: "pass" })
    await gateway.call("record_case", { key: "OPEN-1", title: "Open" })
    await expect(gateway.call("record_case", { key: "OPEN-1", title: "Open" })).rejects.toThrow("already exists")

    const saved = new FileCaseStore(join(dir, "cases")).read("OPEN-1")
    // The name alone is ambiguous, so the recording keeps the position.
    expect(saved.steps).toMatchObject([{ do: { type: "tap", target: { role: "button", name: "View", index: 1 } }, expect: [{ kind: "textContains", text: "Offer details" }] }])
    await expect(gateway.call("run_case", { key: "OPEN-1", target })).resolves.toMatchObject({ status: "passed" })
  })

  it("keeps the destructive policy for marks and refuses stale or ambiguous input", async () => {
    await expect(gateway.call("device_act", { mark: 1 })).rejects.toThrow("device_observe first")
    await gateway.call("device_observe", { target, grounded: true })
    await expect(gateway.call("device_act", {})).rejects.toThrow("exactly one")
    await gateway.call("device_act", { mark: 2 })
    await expect(gateway.call("device_act", { mark: 1 })).resolves.toMatchObject({ ok: false, risk: "destructive" })
    await expect(gateway.call("device_act", { mark: 2 })).resolves.toMatchObject({ ok: false, error: expect.stringContaining("no mark 2") })
  })
})
