import { mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { AIMessage, fakeModel, type BaseMessage } from "langchain"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { AppTarget, flatten } from "@uta/core"
import { FakeDriver } from "../../control-plane/test/fakeDriver"
import { tempDir } from "../../tools/test/tempDir"
import { Gateway, runAgent } from "../src"
import { findPlaybooks, loadPlaybooks } from "../src/playbooks"

const target = AppTarget.parse({ platform: "web", baseUrl: "https://shop.example" })
const act = (name: string) => ["device_act", { action: { type: "tap", target: { role: "button", name } } }] as const
const finish = (input: object) => ["finish", { outcome: "done", summary: "ok", ...input }] as const

describe("runAgent", () => {
  let gateway: Gateway
  let driver: FakeDriver

  beforeEach(() => {
    vi.stubEnv("EXA_API_KEY", "")
    const dir = tempDir("uta-agent-")
    const screens = {
      home: { title: "Home", buttons: ["Open offers", "Delete account"] },
      offers: { title: "Offers", buttons: ["View deal"] },
      deal: { title: "Receipt", text: ["Price 250"], buttons: [] },
    }
    driver = new FakeDriver(screens, { "home:Open offers": "offers", "offers:View deal": "deal", "home:Delete account": "deal" }, "home")
    gateway = new Gateway({ createDriver: () => driver, casesDir: join(dir, "cases"), runsDir: join(dir, "runs"), stateDir: join(dir, "state") })
  })
  afterEach(() => vi.unstubAllEnvs())

  /** A model that makes these tool calls in order. */
  const play = async (goal: string, calls: (readonly [string, object])[], maxSteps?: number) => {
    const seen: BaseMessage[][] = []
    let model = fakeModel()
    calls.forEach(([name, args], i) => {
      model = model.respond(messages => { seen.push([...messages]); return new AIMessage({ content: "", tool_calls: [{ id: `c${i}`, name, args: { ...args } }] }) })
    })
    const report = await runAgent({ gateway, goal, target, maxSteps, model: model as never })
    return { report, seen }
  }
  const look = ["device_observe", {}] as const

  it("passes a goal it checked, then recalls it and knows the way next time", async () => {
    const { report } = await play("check the deal price", [look, act("Open offers"), act("View deal"), ["device_check", { text: "Price 250" }], finish({ learned: ["Deals are under Offers"] })])
    expect(report).toMatchObject({ status: "PASSED", checks: [{ text: "Price 250", passed: true, location: expect.any(String) }], problems: [], actions: ['tap button "Open offers"', 'tap button "View deal"'], recalled: [] })

    driver.screen = "home"
    await gateway.close()
    await gateway.call("device_observe", { target })
    await expect(gateway.call("app_route", { to: "Receipt" })).resolves.toMatchObject({ known: true, steps: [{ step: 'tap button "open offers"' }, { step: 'tap button "view deal"' }] })

    const again = await play("check the deal price", [look, finish({})])
    expect(again.report.recalled).toEqual(["Goal: check the deal price"])
    expect(JSON.stringify(again.seen[0])).toContain("Deals are under Offers")
    const notes = await gateway.call("memory_list", { repositoryId: "https://shop.example" }) as { data: { records: { confidence: string }[] } }
    expect(notes.data.records.map(note => note.confidence)).toEqual(["reported"])
  })

  it("does not take the model's word for success", async () => {
    expect((await play("a", [look, finish({})])).report).toMatchObject({ status: "INCOMPLETE", summary: expect.stringContaining("nothing was checked") })
    expect((await play("b", [look, ["device_check", { text: "Price 999" }], finish({})])).report).toMatchObject({ status: "INCOMPLETE", summary: expect.stringContaining('"Price 999"') })
    expect((await play("c", [look, look, look], 2)).report).toMatchObject({ status: "INCOMPLETE", summary: expect.stringContaining("2 steps") })
    // Out of steps, it still gets to say what it found.
    const { report, seen } = await play("h", [look, finish({ outcome: "blocked", summary: "no such offer" })], 2)
    expect(report).toMatchObject({ status: "BLOCKED", summary: "no such offer" })
    expect(String(seen[1]!.at(-1)!.content)).toContain("No steps left")
  })

  it("cannot do what the gateway refuses, and hears why", async () => {
    const { report, seen } = await play("d", [look, act("Delete account"), finish({ outcome: "blocked", summary: "refused" })])
    expect(report).toMatchObject({ status: "BLOCKED", actions: [] })
    expect(JSON.stringify(seen[2])).toContain("is destructive")
    expect(driver.screen).toBe("home")
  })

  it("cannot run scripts, whatever it calls them", async () => {
    const action = { type: "evaluateScript", script: "fetch('/x',{method:'DELETE'})", readOnly: true }
    const { report, seen } = await play("e", [look, ["device_act", { action }], finish({ outcome: "blocked", summary: "refused" })])
    expect(report.actions).toEqual([])
    expect(JSON.stringify(seen[2])).toContain("scripts are not available")
    await gateway.call("device_observe", { target, readOnly: true })
    await expect(gateway.call("device_act", { action })).resolves.toMatchObject({ ok: false, error: expect.stringContaining("refused evaluateScript") })
  })

  it("cannot leave read-only mode through another tool", async () => {
    const model = fakeModel()
      .respond(new AIMessage({ content: "", tool_calls: [{ id: "1", name: "device_observe", args: {} }] }))
      .respond(new AIMessage({ content: "", tool_calls: [{ id: "2", name: "detect_captcha", args: { target } }] }))
      .respond(new AIMessage({ content: "", tool_calls: [{ id: "3", name: "device_act", args: { action: { type: "tap", target: { role: "option", name: "x" } } } }] }))
      .respond(new AIMessage({ content: "", tool_calls: [{ id: "4", name: "finish", args: { outcome: "blocked", summary: "x" } }] }))
    const call = vi.spyOn(gateway, "call")
    await runAgent({ gateway, goal: "r", target, readOnly: true, model: model as never })
    expect(call).toHaveBeenCalledWith("detect_captcha", {})
  })

  it("sees the elements first, and requests without their bodies", async () => {
    const observe = driver.observe.bind(driver)
    driver.observe = async (...args) => {
      const seen = await observe(...args)
      const request = { method: "GET", status: 200, responseBody: "x".repeat(50_000) }
      return { ...seen, signals: { ...seen.signals, crashes: ["boom"], networkActivity: [{ ...request, url: "https://shop.example/api/offers" }, { ...request, url: "https://shop.example/app.js" }] } }
    }
    const screen = JSON.stringify(await gateway.call("device_observe", { target }))
    expect(screen.indexOf("Open offers")).toBeLessThan(screen.indexOf("boom"))
    expect(screen).toContain("GET https://shop.example/api/offers 200")
    expect(screen).not.toMatch(/app\.js|xxx/)
    // The model never mentions the crash; the report does.
    expect((await play("f", [look, finish({})])).report.problems).toEqual(["boom"])
  })

  it("shows the model one list, with the marks in it", async () => {
    const observe = driver.observe.bind(driver)
    let button = ""
    driver.observe = async (...args) => {
      const seen = await observe(...args)
      button = flatten(seen.root).find(node => node.name === "Open offers")?.id ?? button
      return seen
    }
    Object.assign(driver, { groundedScreenshot: async () => ({ snapshotId: "s", marks: [{ mark: 1, elementId: button }] }) })
    const { report, seen } = await play("g", [look, ["device_act", { mark: 1 }], finish({})])
    const screen = String(seen[1]!.at(-1)!.content)
    expect(screen).toContain('[1] button "Open offers"')
    expect(screen).not.toMatch(/elementId|bounds|snapshotId/)
    expect(report.actions).toEqual(['tap button "Open offers"'])
  })
})

describe("playbooks", () => {
  const builtIn = loadPlaybooks("does-not-exist")

  it("links only to playbooks that exist, and finds the right one for a task", () => {
    const names = builtIn.map(playbook => playbook.name)
    expect(builtIn.flatMap(playbook => playbook.related).filter(name => !names.includes(name))).toEqual([])
    for (const [task, name] of [["check required fields of the registration form", "test-forms"], ["compare the first 5 offers with their detail pages", "test-lists"], ["filter results by category", "test-search"], ["is this bug real", "triage-failure"]] as const) {
      expect(findPlaybooks(builtIn, task).map(playbook => playbook.name), task).toContain(name)
    }
  })

  it("lets a project replace a playbook and names a broken file", () => {
    const dir = tempDir("uta-playbooks-")
    mkdirSync(join(dir, "mine"))
    writeFileSync(join(dir, "mine", "SKILL.md"), "---\nname: test-forms\ndescription: ours\n---\nUse staging.\n")
    expect(loadPlaybooks(dir).filter(playbook => playbook.name === "test-forms")).toMatchObject([{ description: "ours", body: "Use staging." }])
    writeFileSync(join(dir, "mine", "SKILL.md"), "no header")
    expect(() => loadPlaybooks(dir)).toThrow("SKILL.md needs")
  })
})
