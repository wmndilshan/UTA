import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { TestCase, type HumanChannel, type HumanRequest, type HumanResponse, type TestCaseInput } from "@uta/core"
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
    const skills = new SkillStore(join(mkdtempSync(join(tmpdir(), "uta-")), "skills.json"))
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

  it("persists checkpoints to SQLite", async () => {
    const dir = mkdtempSync(join(tmpdir(), "uta-"))
    const report = await runCase({ ir: ir({ steps: [{ action: 'Tap "Login"' }] }), driver: app(), appId: "fake", checkpointPath: join(dir, "cp.sqlite"), runId: "r1", screenshots: false })
    expect(report.status).toBe("passed")
  })
})
