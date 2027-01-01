import { mkdirSync } from "node:fs"
import { join } from "node:path"
import { beforeAll, describe, expect, it } from "vitest"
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
  type ArtifactStore,
  type CapabilityMatrix,
  type CapabilityStatus,
  type DeviceDriver,
  type Observation,
  type UiNode,
} from "@uta/core"
import { FileCaseStore } from "@uta/testgen"
import { tempDir } from "../../tools/test/tempDir"
import { Gateway } from "../src/gateway"

class MutatingDriver implements DeviceDriver {
  readonly platform = "web" as const
  saved = false
  private readonly snapshots = new SnapshotCache()
  capabilities(): CapabilityMatrix {
    const actions = Object.fromEntries(ACTION_TYPES.map(type => [type, "LIVE_VERIFIED" as CapabilityStatus])) as CapabilityMatrix["actions"]
    return { platform: "web", driver: "mutating-fake", actions, observe: "LIVE_VERIFIED", screenshot: "LIVE_VERIFIED", logs: "LIVE_VERIFIED" }
  }
  async start(): Promise<void> {}
  async stop(): Promise<ArtifactRef[]> { return [] }
  async screenshot(): Promise<Buffer> { return Buffer.from("") }
  async appState(): Promise<AppState> { return { appId: "shop", foreground: true, location: "/" } }
  async observe(): Promise<Observation> {
    const root: UiNode = {
      id: "root",
      role: "document",
      enabled: true,
      children: [
        { id: "open", role: "button", name: "Open Keells Super merchant card", clickable: true, enabled: true, children: [] },
        { id: "save", role: "button", name: "Save", clickable: true, enabled: true, children: [] },
      ],
    }
    const snapshotId = this.snapshots.remember(root)
    return { snapshotId, platform: "web", capturedAt: "", app: await this.appState(), root, signature: screenSignature(root), nodeCount: 4, truncated: false, signals: emptySignals() }
  }
  async extractData() { return { ok: true, count: 1 } }
  async detectCaptcha() { return { detected: true, type: "recaptcha" } }
  async perform(action: Action): Promise<ActionResult> {
    const nodes = this.snapshots.check(action)
    if (!Array.isArray(nodes)) return nodes
    this.snapshots.invalidate()
    if (action.type === "tap" && nodes[0]?.name === "Save") this.saved = true
    return ok()
  }
}

describe("MCP/gateway read-only execution", () => {
  let dir: string
  let driver: MutatingDriver
  let gateway: Gateway

  beforeAll(() => {
    dir = tempDir("uta-gw-readonly-")
    mkdirSync(join(dir, "state"), { recursive: true })
    driver = new MutatingDriver()
    gateway = new Gateway({
      createDriver: (_target, _artifacts: ArtifactStore) => driver,
      casesDir: join(dir, "cases"),
      runsDir: join(dir, "runs"),
      stateDir: join(dir, "state"),
    })
    new FileCaseStore(join(dir, "cases")).write({
      key: "SAVE-1",
      title: "Save the record",
      platforms: ["web"],
      steps: [{ action: 'Tap "Save"', do: { type: "tap", target: { role: "button", name: "Save" } } }],
    })
  })

  it("refuses a direct device_act Save when the session was opened read-only", async () => {
    const observed = await gateway.call("device_observe", {
      target: { platform: "web", baseUrl: "http://127.0.0.1:9/" },
      readOnly: true,
    }) as { snapshotId: string }
    expect(observed.snapshotId).toBeTruthy()
    const acted = await gateway.call("device_act", { action: { type: "tap", target: { role: "button", name: "Save" } } }) as { ok: boolean; error?: string }
    expect(acted.ok).toBe(false)
    expect(acted.error).toMatch(/read-only/)
    expect(driver.saved).toBe(false)
    // Reading stays possible.
    await expect(gateway.call("extract_data", { fields: { title: "h1" } })).resolves.toMatchObject({ ok: true, count: 1 })
    await expect(gateway.call("detect_captcha", {})).resolves.toMatchObject({ detected: true })
  })

  it("refuses a stored case that taps Save when run_case is asked to stay read-only", async () => {
    driver.saved = false
    const report = await gateway.call("run_case", {
      key: "SAVE-1",
      target: { platform: "web", baseUrl: "http://127.0.0.1:9/" },
      mode: "auto",
      readOnly: true,
    }) as { status: string }
    expect(driver.saved).toBe(false)
    expect(report.status).not.toBe("passed")
  })
})
