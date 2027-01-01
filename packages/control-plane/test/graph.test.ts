import { tempDir } from "../../tools/test/tempDir"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import {
  TestCase,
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
  type TestCaseInput,
  type UiNode,
} from "@uta/core"
import { compileCase } from "@uta/testgen"
import { runCase, SkillStore } from "../src"
import { FakeDriver } from "./fakeDriver"

const app = () => new FakeDriver(
  {
    home: { title: "Home", buttons: ["Login", "Delete account", "Settings"] },
    login: { title: "Sign in", fields: ["Email"], buttons: ["Submit"] },
    welcome: { title: "Welcome", text: ["Hello qa"], buttons: [] },
    deleted: { title: "Account deleted", buttons: [] },
  },
  { "home:Login": "login", "login:Submit": "welcome", "home:Delete account": "deleted" },
  "home",
)

const ir = (input: Omit<TestCaseInput, "key" | "title">) => compileCase(TestCase.parse({ key: "T-1", title: "test", ...input }))

class ScriptedHuman implements HumanChannel {
  readonly asked: HumanRequest[] = []
  constructor(private readonly answers: HumanResponse[]) {}
  async ask(request: HumanRequest): Promise<HumanResponse> {
    this.asked.push(request)
    const answer = this.answers.shift()
    if (!answer) throw new Error(`unexpected question: ${request.kind}`)
    return answer
  }
}

describe("control plane graph", () => {
  it("runs plain-language steps deterministically and replays them as skills next time", async () => {
    const skills = new SkillStore(join(tempDir("uta-graph-"), "skills.json"))
    const testCase = ir({
      steps: [
        { action: 'Tap "Login"', expected: '"Sign in" is shown' },
        { action: 'Type "qa@example.com" into Email' },
        { action: 'Tap "Submit"', expected: '"Hello qa" is displayed' },
      ],
    })
    const first = await runCase({ ir: testCase, driver: app(), appId: "fake", skills, screenshots: false })
    expect(first.status).toBe("passed")
    expect(first.steps.map(step => step.plannedBy)).toEqual(["heuristic", "heuristic", "heuristic"])
    expect(first.steps.every(step => step.approvals[0]?.source === "policy")).toBe(true)

    const second = await runCase({ ir: testCase, driver: app(), appId: "fake", skills, screenshots: false })
    expect(second.status).toBe("passed")
    expect(second.metrics.skillReplays).toBe(3)
  })

  it("finds its way to a step learned on another screen, by navigation only", async () => {
    const shop = (entry: string) => new FakeDriver(
      { home: { title: "Home", buttons: [entry] }, offers: { title: "Offers", buttons: ["Claim"] }, done: { title: "Claimed", buttons: [] } },
      { [`home:${entry}`]: "offers", "offers:Claim": "done" },
      "home",
    )
    const learn = async (entry: string) => {
      const skills = new SkillStore(join(tempDir("uta-graph-"), "skills.json"))
      const taught = await runCase({ ir: ir({ steps: [{ action: `Tap "${entry}"` }, { action: 'Tap "Claim"', expected: '"Claimed" is shown' }] }), driver: shop(entry), appId: "fake", skills, screenshots: false })
      expect(taught.status).toBe("passed")
      const driver = shop(entry)
      return { driver, report: await runCase({ ir: ir({ steps: [{ action: 'Tap "Claim"', expected: '"Claimed" is shown' }] }), driver, appId: "fake", skills, maxAttempts: 1, screenshots: false }) }
    }
    const found = await learn("View offers")
    expect(found.report.status).toBe("passed")
    expect(found.report.steps[0]!.recoveries).toEqual(['followed a learned route: tap button "View offers"'])
    // "Save" may write something, so the detour stops before it.
    const refused = await learn("Save")
    expect(refused.report.status).not.toBe("passed")
    expect(refused.driver.performed.some(action => action.type === "tap")).toBe(false)
  })

  it("fails a case-authored step whose element never appears, and skips the rest", async () => {
    const report = await runCase({
      ir: ir({ steps: [{ action: "Tap missing", do: { type: "tap", target: { testId: "missing" } } }, { action: 'Tap "Login"' }] }),
      driver: app(), appId: "fake", maxAttempts: 1, screenshots: false,
    })
    expect(report.status).toBe("failed")
    expect(report.steps.map(step => step.status)).toEqual(["failed", "skipped"])
    expect(report.steps[0]!.error).toMatch(/nothing matches testId=missing/)
  })

  it("blocks destructive steps when nobody can approve", async () => {
    const driver = app()
    const report = await runCase({ ir: ir({ steps: [{ action: 'Tap "Delete account"' }] }), driver, appId: "fake", screenshots: false })
    expect(report.status).toBe("blocked")
    expect(report.steps[0]!.risk).toBe("destructive")
    expect(driver.performed.some(action => action.type === "tap")).toBe(false)
  })

  it("asks a person for destructive steps and records human approval", async () => {
    const human = new ScriptedHuman([{ kind: "approval", decision: "approve" }])
    const report = await runCase({ ir: ir({ steps: [{ action: 'Tap "Delete account"', expected: '"Account deleted" is shown' }] }), driver: app(), appId: "fake", human, screenshots: false })
    expect(human.asked[0]).toMatchObject({ kind: "approval", risk: "destructive" })
    expect(report.status).toBe("passed")
    expect(report.steps[0]!.approvals).toEqual([expect.objectContaining({ decision: "approved", source: "human", risk: "destructive" })])
  })

  it("stops when the reviewer rejects", async () => {
    const human = new ScriptedHuman([{ kind: "approval", decision: "reject", note: "not on prod" }])
    const report = await runCase({ ir: ir({ steps: [{ action: 'Tap "Delete account"' }, { action: 'Tap "Login"' }] }), driver: app(), appId: "fake", human, screenshots: false })
    expect(report.steps.map(step => step.status)).toEqual(["skipped", "skipped"])
    expect(report.status).toBe("incomplete")
  })

  it("asks for guidance when it cannot read a step, then follows it", async () => {
    const human = new ScriptedHuman([{ kind: "guidance", text: 'Tap "Login"' }])
    const report = await runCase({ ir: ir({ steps: [{ action: "Get to the login form somehow", expected: '"Sign in" is shown' }] }), driver: app(), appId: "fake", human, maxAttempts: 1, screenshots: false })
    expect(human.asked.map(request => request.kind)).toEqual(["guidance"])
    expect(report.status).toBe("passed")
    expect(report.steps[0]!.plannedBy).toBe("human")
  })

  it("is honest: unreadable steps without a model or person are INCOMPLETE, not passed", async () => {
    const report = await runCase({ ir: ir({ steps: [{ action: "Get to the login form somehow" }] }), driver: app(), appId: "fake", maxAttempts: 1, screenshots: false })
    expect(report.status).toBe("incomplete")
  })

  it("marks vague expectations unverifiable without a judge", async () => {
    const report = await runCase({ ir: ir({ steps: [{ action: 'Tap "Login"', expected: "The page feels welcoming" }] }), driver: app(), appId: "fake", screenshots: false })
    expect(report.steps[0]!.status).toBe("incomplete")
    expect(report.status).toBe("incomplete")
  })

  it("asks for approval at every mutating step in step-by-step mode", async () => {
    const human = new ScriptedHuman([{ kind: "approval", decision: "approve" }, { kind: "approval", decision: "approve" }])
    const report = await runCase({ ir: ir({ steps: [{ action: 'Tap "Login"' }, { action: "Wait 10 ms" }, { action: 'Tap "Submit"' }] }), driver: app(), appId: "fake", human, mode: "step-by-step", screenshots: false })
    expect(human.asked).toHaveLength(2)
    expect(report.status).toBe("passed")
  })

  it("waits for a person on human steps", async () => {
    const human = new ScriptedHuman([{ kind: "humanAction", done: true, note: "entered OTP" }])
    const report = await runCase({ ir: ir({ steps: [{ action: "Enter the OTP from SMS", human: { kind: "otp", instructions: "Type the code" } }] }), driver: app(), appId: "fake", human, screenshots: false })
    expect(report.status).toBe("passed")
    expect(report.steps[0]!.approvals[0]).toMatchObject({ source: "human", note: "entered OTP" })
  })

  it("routes password entry to the human and never performs or reports the secret", async () => {
    const driver = new FakeDriver({ home: { title: "Sign in", fields: ["Password"], buttons: [] } }, {}, "home")
    const human = new ScriptedHuman([{ kind: "humanAction", done: true, note: "entered in browser" }])
    const report = await runCase({
      ir: ir({ steps: [{ action: 'Type "SuperSecret123!" into Password' }] }),
      driver, appId: "fake", human, screenshots: false,
    })
    expect(human.asked[0]).toMatchObject({ kind: "humanAction", actionKind: "sensitive-input" })
    expect(human.asked[0]).not.toMatchObject({ instructions: expect.stringContaining("SuperSecret123") })
    expect(driver.performed.some(action => action.type === "typeText")).toBe(false)
    expect(report.steps[0]!.actionSummary).not.toContain("SuperSecret123")
    expect(report.status).toBe("passed")
  })

  it("asks the person to solve CAPTCHA without relaunching the browser", async () => {
    const driver = app()
    driver.blocker = "captcha_challenge: reCAPTCHA widget found"
    const human: HumanChannel = {
      ask: async request => {
        expect(request).toMatchObject({ kind: "humanAction", actionKind: "captcha" })
        expect(request.kind === "humanAction" && request.instructions).toContain("visible browser")
        driver.blocker = undefined
        return { kind: "humanAction", done: true }
      },
    }
    const report = await runCase({ ir: ir({ steps: [{ action: 'Tap "Login"' }] }), driver, appId: "fake", human, screenshots: false })
    expect(report.status).toBe("passed")
    expect(driver.performed.filter(action => action.type === "launchApp")).toHaveLength(1) // initial setup only; CAPTCHA recovery preserves the page
  })

  it("stops as blocked on a locked device when unattended", async () => {
    const driver = app()
    driver.blocker = "device is locked"
    const report = await runCase({ ir: ir({ steps: [{ action: 'Tap "Login"' }] }), driver, appId: "fake", screenshots: false })
    expect(report.status).toBe("blocked")
    expect(report.summary).toMatch(/device is locked/)
  })

  it("asks a person to unlock, then continues", async () => {
    const driver = app()
    driver.blocker = "device is locked"
    const human: HumanChannel = {
      ask: async request => {
        expect(request).toMatchObject({ kind: "humanAction", actionKind: "device" })
        driver.blocker = undefined
        return { kind: "humanAction", done: true }
      },
    }
    const report = await runCase({ ir: ir({ steps: [{ action: 'Tap "Login"' }] }), driver, appId: "fake", human, screenshots: false })
    expect(report.status).toBe("passed")
  })

  it("scrolls a detail before treating a listing value as missing", async () => {
    const title = "Up to 20% off on Selected items + Up to 06 months 0% installments at D.S. Jayasinghe Opticians"
    const driver = new ScrollableDetailDriver(title)
    const report = await runCase({
      ir: ir({
        steps: [
          { action: `Open "${title}"`, do: { type: "tap", target: { role: "button", name: title } }, expect: [{ kind: "textContains", text: title, provenance: "user_requirement" }] },
          { action: `Verify the detail shows "${title.slice(0, 80)}" and 1 more value(s) observed on the listing`, do: { type: "wait", ms: 10 }, expect: [{ kind: "textContains", text: title, provenance: "user_requirement" }, { kind: "textContains", text: "Maradana", provenance: "model_hypothesis" }] },
        ],
      }),
      driver, appId: "detail-scroll", screenshots: false, maxAttempts: 3, verifyTimeoutMs: 200,
    })
    expect(report.status).toBe("passed")
    expect(report.steps[1]!.recoveries.some(note => /scrolled the detail/.test(note))).toBe(true)
  })

  it("re-finds the next record after Back when the list shows only a window", async () => {
    const driver = new WindowedListDriver(["Alpha Shop detail title", "Beta Shop detail title"])
    const report = await runCase({
      ir: ir({
        steps: [
          { action: 'Open "Alpha Shop detail title"', do: { type: "tap", target: { role: "button", name: "Alpha Shop detail title" } }, expect: [{ kind: "textContains", text: "Alpha Shop detail title" }] },
          { action: 'Go back to the collection and find "Beta Shop detail title" again', do: { type: "back" }, expect: [{ kind: "appInForeground" }, { kind: "textContains", text: "Beta Shop detail title", provenance: "model_hypothesis" }] },
        ],
      }),
      driver, appId: "windowed", screenshots: false, maxAttempts: 4, verifyTimeoutMs: 200,
    })
    expect(report.status).toBe("passed")
    expect(report.steps[1]!.recoveries.some(note => /scrolled to find|restored the list/.test(note))).toBe(true)
    expect(driver.performed.filter(action => action.type === "back")).toHaveLength(1)
  })

  it("persists checkpoints to SQLite", async () => {
    const dir = tempDir("uta-graph-")
    const report = await runCase({ ir: ir({ steps: [{ action: 'Tap "Login"' }] }), driver: app(), appId: "fake", checkpointPath: join(dir, "cp.sqlite"), runId: "r1", screenshots: false })
    expect(report.status).toBe("passed")
  })
})

/** A detail whose listing location sits below the first viewport. */
class ScrollableDetailDriver implements DeviceDriver {
  readonly platform = "android" as const
  readonly performed: Action[] = []
  private screen: "list" | "detail" = "list"
  private detailWindow = 0
  private readonly snapshots = new SnapshotCache()

  constructor(private readonly title = "Alpha Shop detail title") {}

  capabilities(): CapabilityMatrix {
    const actions = Object.fromEntries(ACTION_TYPES.map(type => [type, "LIVE_VERIFIED" as CapabilityStatus])) as CapabilityMatrix["actions"]
    return { platform: "android", driver: "scrollable-detail", actions, observe: "LIVE_VERIFIED", screenshot: "LIVE_VERIFIED", logs: "LIVE_VERIFIED" }
  }

  async start(): Promise<void> {}
  async stop(): Promise<ArtifactRef[]> { return [] }
  async screenshot(): Promise<Buffer> { return Buffer.from("") }
  async appState(): Promise<AppState> {
    return { appId: "detail-scroll", foreground: true, location: "app://main" }
  }

  private tree(): UiNode {
    if (this.screen === "detail") {
      const children: UiNode[] = this.detailWindow > 0
        ? [{ id: "place", role: "text", text: "Maradana", enabled: true, children: [] }]
        : [{ id: "title", role: "heading", name: this.title, enabled: true, children: [] }]
      return {
        id: "root", role: "document", enabled: true, children: [{
          id: "detail", role: "scrollview", scrollable: true, enabled: true, bounds: { x: 0, y: 0, width: 400, height: 800 }, children,
        }],
      }
    }
    return {
      id: "root", role: "document", enabled: true, children: [
        { id: "row", role: "button", name: this.title, clickable: true, enabled: true, children: [] },
      ],
    }
  }

  async observe(): Promise<Observation> {
    const root = this.tree()
    const snapshotId = this.snapshots.remember(root)
    return { snapshotId, platform: "android", capturedAt: new Date().toISOString(), app: await this.appState(), root, signature: screenSignature(root), nodeCount: 3, truncated: false, signals: emptySignals() }
  }

  async perform(action: Action): Promise<ActionResult> {
    const nodes = this.snapshots.check(action)
    if (!Array.isArray(nodes)) return nodes
    this.performed.push(action)
    this.snapshots.invalidate()
    if (action.type === "tap") this.screen = "detail"
    if (action.type === "scroll" && this.screen === "detail") this.detailWindow = action.direction === "up" ? 0 : 1
    return ok()
  }
}

/** A list that renders one record at a time. Back returns to the top window. */
class WindowedListDriver implements DeviceDriver {
  readonly platform = "android" as const
  readonly performed: Action[] = []
  private screen: "list" | "detail" = "list"
  private window = 0
  private opened = ""
  private readonly snapshots = new SnapshotCache()

  constructor(private readonly records: string[]) {}

  capabilities(): CapabilityMatrix {
    const actions = Object.fromEntries(ACTION_TYPES.map(type => [type, "LIVE_VERIFIED" as CapabilityStatus])) as CapabilityMatrix["actions"]
    return { platform: "android", driver: "windowed-list", actions, observe: "LIVE_VERIFIED", screenshot: "LIVE_VERIFIED", logs: "LIVE_VERIFIED" }
  }

  async start(): Promise<void> {}
  async stop(): Promise<ArtifactRef[]> { return [] }
  async screenshot(): Promise<Buffer> { return Buffer.from("") }
  async appState(): Promise<AppState> {
    return { appId: "windowed", foreground: true, location: "app://main" }
  }

  private tree(): UiNode {
    if (this.screen === "detail") {
      return {
        id: "root", role: "document", enabled: true, children: [
          { id: "title", role: "heading", name: this.opened, enabled: true, children: [] },
        ],
      }
    }
    const title = this.records[this.window] ?? this.records[0]!
    return {
      id: "root", role: "document", enabled: true, children: [{
        id: "list", role: "scrollview", scrollable: true, enabled: true, bounds: { x: 0, y: 0, width: 400, height: 800 }, children: [
          { id: "row", role: "button", name: title, clickable: true, enabled: true, bounds: { x: 0, y: 40, width: 400, height: 80 }, children: [] },
        ],
      }],
    }
  }

  async observe(): Promise<Observation> {
    const root = this.tree()
    const snapshotId = this.snapshots.remember(root)
    return { snapshotId, platform: "android", capturedAt: new Date().toISOString(), app: await this.appState(), root, signature: screenSignature(root), nodeCount: 3, truncated: false, signals: emptySignals() }
  }

  async perform(action: Action): Promise<ActionResult> {
    const nodes = this.snapshots.check(action)
    if (!Array.isArray(nodes)) return nodes
    this.performed.push(action)
    this.snapshots.invalidate()
    if (action.type === "tap") {
      const name = nodes[0]?.name ?? ""
      if (this.records.includes(name)) {
        this.opened = name
        this.screen = "detail"
      }
    } else if (action.type === "back") {
      this.screen = "list"
      this.window = 0
    } else if (action.type === "scroll") {
      this.window = Math.max(0, Math.min(this.records.length - 1, this.window + (action.direction === "up" ? -1 : 1)))
    }
    return ok()
  }
}
