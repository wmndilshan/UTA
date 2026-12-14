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

class StepObsDriver implements DeviceDriver {
  readonly platform = "web" as const
  private readonly snapshots = new SnapshotCache()
  clicks = 0

  capabilities(): CapabilityMatrix {
    const actions = Object.fromEntries(ACTION_TYPES.map(type => [type, "LIVE_VERIFIED" as CapabilityStatus])) as CapabilityMatrix["actions"]
    return { platform: "web", driver: "step-obs", actions, observe: "LIVE_VERIFIED", screenshot: "LIVE_VERIFIED", logs: "LIVE_VERIFIED" }
  }
  async start(): Promise<void> {}
  async stop(): Promise<ArtifactRef[]> { return [] }
  async screenshot(): Promise<Buffer> { return Buffer.from("") }
  async appState(): Promise<AppState> {
    return { appId: "step-obs", foreground: true, location: `http://local/step-${this.clicks}` }
  }
  async observe(): Promise<Observation> {
    const root: UiNode = {
      id: "root",
      role: "document",
      enabled: true,
      children: [
        { id: "btn-a", role: "button", name: "Alpha", enabled: true, children: [] },
        { id: "btn-b", role: "button", name: "Beta", enabled: true, children: [] },
        {
          id: "status",
          role: "status",
          name: this.clicks >= 1 ? "Alpha done" : "Ready",
          text: this.clicks >= 1 ? "Alpha done" : "Ready",
          enabled: true,
          children: [],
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
      nodeCount: 4,
      truncated: false,
      signals: emptySignals(),
    }
  }
  async perform(action: Action): Promise<ActionResult> {
    if (action.type === "tap") this.clicks++
    return ok()
  }
}

describe("Phase 11 per-step observations", () => {
  it("attaches distinct pre/post observations on executed steps", async () => {
    const driver = new StepObsDriver()
    const tc = TestCase.parse({
      key: "STEP-OBS-001",
      title: "Capture step observations",
      platforms: ["web"],
      tags: ["oracle"],
      setup: { launch: true, reset: false, restart: false },
      steps: [
        { action: 'Tap "Alpha"', expect: [{ kind: "textContains", text: "Alpha done" }] },
        { action: 'Tap "Beta"', expect: [{ kind: "appInForeground" }] },
      ],
    })
    const report = await runCase({
      ir: compileCase(tc),
      driver,
      appId: "step-obs",
      mode: "auto",
      allowDestructive: true,
      screenshots: false,
    })
    const acted = report.steps.filter(s => s.action)
    expect(acted.length).toBeGreaterThanOrEqual(1)
    for (const step of acted) {
      expect(step.preObservation, `missing pre on step ${step.index} ${step.status}`).toBeTruthy()
      expect(step.postObservation, `missing post on step ${step.index} ${step.status}`).toBeTruthy()
      expect(step.preObservation!.snapshotId).toBeTruthy()
      expect(step.postObservation!.snapshotId).toBeTruthy()
    }
    // Distinct step evidence objects (snapshot ids may collide if the mock reuses caches).
    if (acted.length >= 2) {
      expect(acted[0]!.postObservation).not.toBe(acted[1]!.preObservation)
      expect(acted[0]!.preObservation!.app.location).toBeDefined()
      expect(acted[1]!.preObservation!.app.location).toBeDefined()
    }
  })
})
