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
  type HumanChannel,
  type HumanRequest,
  type HumanResponse,
  type Observation,
  type UiNode,
  TestCase,
} from "@uta/core"
import { compileCase } from "@uta/testgen"
import { runCase } from "../src/runner"

class AmbiguousDriver implements DeviceDriver {
  readonly platform = "web" as const
  private readonly snapshots = new SnapshotCache()
  saved = false

  capabilities(): CapabilityMatrix {
    const actions = Object.fromEntries(ACTION_TYPES.map(type => [type, "LIVE_VERIFIED" as CapabilityStatus])) as CapabilityMatrix["actions"]
    return { platform: "web", driver: "ambiguous", actions, observe: "LIVE_VERIFIED", screenshot: "LIVE_VERIFIED", logs: "LIVE_VERIFIED" }
  }
  async start(): Promise<void> {}
  async stop(): Promise<ArtifactRef[]> { return [] }
  async screenshot(): Promise<Buffer> { return Buffer.from("") }
  async appState(): Promise<AppState> {
    return { appId: "ambiguous", foreground: true, location: "http://local/ambiguous-save.html" }
  }
  async observe(): Promise<Observation> {
    const root: UiNode = {
      id: "root",
      role: "document",
      enabled: true,
      children: [
        {
          id: "form-profile",
          role: "form",
          name: "Profile",
          enabled: true,
          children: [{ id: "save-profile", role: "button", name: "Save", enabled: true, children: [] }],
        },
        {
          id: "form-prefs",
          role: "form",
          name: "Preferences",
          enabled: true,
          children: [{ id: "save-preferences", role: "button", name: "Save", enabled: true, children: [] }],
        },
        {
          id: "form-account",
          role: "form",
          name: "Account",
          enabled: true,
          children: [{ id: "save-account", role: "button", name: "Save", enabled: true, children: [] }],
        },
        {
          id: "status",
          role: "status",
          name: this.saved ? "Preferences saved" : "Ready",
          text: this.saved ? "Preferences saved" : "Ready",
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
      nodeCount: 8,
      truncated: false,
      signals: emptySignals(),
    }
  }
  async perform(action: Action): Promise<ActionResult> {
    if (action.type === "tap" && action.target.elementId === "save-preferences") this.saved = true
    return ok()
  }
}

class PickingHuman implements HumanChannel {
  last?: HumanRequest
  calls: string[] = []
  async ask(request: HumanRequest): Promise<HumanResponse> {
    this.calls.push(request.kind)
    this.last = request
    if (request.kind === "targetSelection") {
      const prefs = request.candidates.find(c => c.container?.includes("Preferences") || c.elementId.includes("preferences"))
      return { kind: "targetSelection", selectedElementId: prefs?.elementId ?? request.candidates[1]?.elementId }
    }
    if (request.kind === "approval") return { kind: "approval", decision: "approve" }
    if (request.kind === "guidance") return { kind: "guidance", text: "", skip: true }
    if (request.kind === "humanAction") return { kind: "humanAction", done: true }
    return { kind: "reviewCases", approvedKeys: [] }
  }
}

describe("Phase 11 ambiguous-target HITL", () => {
  it("asks a human to pick among Save buttons and resumes with the chosen element", async () => {
    const driver = new AmbiguousDriver()
    const human = new PickingHuman()
    const events: string[] = []
    const tc = TestCase.parse({
      key: "AMB-SAVE-001",
      title: "Save preferences",
      platforms: ["web"],
      tags: ["hitl"],
      setup: { launch: true, reset: false, restart: false },
      steps: [{ action: 'Tap "Save"', expect: [{ kind: "textContains", text: "Preferences saved" }] }],
    })
    const report = await runCase({
      ir: compileCase(tc),
      driver,
      appId: "ambiguous",
      human,
      mode: "auto",
      allowDestructive: true,
      screenshots: false,
      onEvent: e => events.push(`${e.type}:${e.message}`),
    })
    expect(human.calls, `events=${events.join(" | ")} status=${report.status} steps=${JSON.stringify(report.steps.map(s => ({ status: s.status, by: s.plannedBy, err: s.error, rec: s.recoveries })))}`).toContain("targetSelection")
    expect(report.status).toBe("passed")
    expect(driver.saved).toBe(true)
  })

  it("fails safely when unattended and targets are ambiguous", async () => {
    const driver = new AmbiguousDriver()
    const tc = TestCase.parse({
      key: "AMB-SAVE-002",
      title: "Save without human",
      platforms: ["web"],
      tags: ["hitl"],
      setup: { launch: true, reset: false, restart: false },
      steps: [{ action: 'Tap "Save"', expect: [{ kind: "appInForeground" }] }],
    })
    const report = await runCase({
      ir: compileCase(tc),
      driver,
      appId: "ambiguous",
      mode: "auto",
      screenshots: false,
    })
    expect(["incomplete", "failed", "blocked"]).toContain(report.status)
  })
})
