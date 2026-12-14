import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"
import { TestCase } from "@uta/core"
import { scanRepository } from "@uta/code-intel"
import { compileCase, generateFormCases, generateSmokeSuite, loadCase, parseExpectation, parseInstruction } from "../src"

const fixtures = (path: string) => fileURLToPath(new URL(`../../../fixtures/${path}`, import.meta.url))

describe("plain-language instructions", () => {
  it.each([
    ['Tap "Sign in"', { type: "tap", target: { name: "Sign in" } }],
    ['Tap "Sign in" button', { type: "tap", target: { role: "button", name: "Sign in" } }],
    ["Click on Orders", { type: "tap", target: { text: "Orders" } }],
    ['Type "secret" into Password', { type: "typeText", target: { role: "textbox", text: "Password" }, text: "secret" }],
    ['Enter email as "qa@example.com"', { type: "typeText", target: { role: "textbox", text: "email" }, text: "qa@example.com" }],
    ["Open /settings", { type: "navigate", url: "/settings" }],
    ["Open shop://cart", { type: "openDeepLink", url: "shop://cart" }],
    ["Scroll down", { type: "scroll", direction: "down" }],
    ["Go back", { type: "back" }],
    ["Wait 2 seconds", { type: "wait", ms: 2000 }],
    ["Press Enter", { type: "pressKey", key: "Enter" }],
    ["Launch the app fresh", { type: "launchApp", reset: true }],
    ["Hover over Products", { type: "hover", target: { text: "Products" } }],
    ['Upload "receipt.txt" to Attachment', { type: "uploadFile", target: { text: "Attachment" }, files: ["receipt.txt"] }],
    ['Select "Japan" from Country', { type: "selectOption", target: { text: "Country" }, option: "Japan" }],
    ["Accept the next dialog", { type: "handleNextDialog", accept: true }],
    ['Accept the prompt with "Gift box"', { type: "handleNextDialog", accept: true, promptText: "Gift box" }],
    ["Dismiss the next confirmation", { type: "handleNextDialog", accept: false }],
    ["Close the popup", { type: "dismissOverlay" }],
    ["Dismiss any notice", { type: "dismissOverlay" }],
  ])("%s", (text, expected) => {
    expect(parseInstruction(text)?.spec).toMatchObject(expected)
  })

  it("takes typed values from step data", () => {
    expect(parseInstruction("Enter email", "qa@example.com")?.spec).toMatchObject({ type: "typeText", text: "qa@example.com" })
  })

  it("leaves vague steps to the model", () => {
    expect(parseInstruction("Make sure the user is happy")).toBeUndefined()
  })
})

describe("expectations", () => {
  it("turns quoted text into deterministic assertions", () => {
    expect(parseExpectation('"Welcome, qa" is displayed')).toEqual({ assertions: [{ kind: "textContains", text: "Welcome, qa" }], complete: true })
    expect(parseExpectation('"Error" is no longer shown').assertions).toEqual([{ kind: "notVisible", query: { text: "Error" } }])
  })

  it("keeps vague expectations for the judge", () => {
    const parsed = parseExpectation("The dashboard loads with the latest orders")
    expect(parsed.complete).toBe(false)
  })

  it("repeats a step N times, each reported separately", () => {
    const ir = compileCase(TestCase.parse({ key: "R-1", title: "r", steps: [{ action: "Play a card", repeat: 3 }] }))
    expect(ir.steps.map(step => step.description)).toEqual(["[1/3] Play a card", "[2/3] Play a card", "[3/3] Play a card"])
    expect(ir.steps.every(step => step.instruction === "Play a card" && step.continueOnFailure)).toBe(true)
  })

  it("compiles 'Wait for' into a polled text check", () => {
    const ir = compileCase(TestCase.parse({ key: "W-1", title: "w", steps: [{ action: 'Wait for "Sort by Card Type"' }] }))
    expect(ir.steps[0]).toMatchObject({ spec: { type: "wait", ms: 500 }, assertions: [{ kind: "textContains", text: "Sort by Card Type" }], timeoutMs: 30_000 })
  })

  it("compiles a case: structured checks kept, vague expectations become judge assertions", () => {
    const ir = compileCase(loadCase(fixtures("cases/web-login.yaml")))
    expect(ir.steps).toHaveLength(4)
    expect(ir.steps[0]!.assertions).toEqual([{ kind: "textContains", text: "Email" }, { kind: "textContains", text: "Password" }])
    expect(ir.steps[3]!.assertions.map(assertion => assertion.kind)).toEqual(["locationMatches", "textContains"])
    expect(ir.invariants).toEqual([{ kind: "noCrash" }])
  })
})

describe("generation", () => {
  it("builds a smoke suite from static routes only", async () => {
    const model = await scanRepository(fixtures("repos/react-app"))
    const suite = generateSmokeSuite(model, { platform: "web" })
    expect(suite.map(testCase => testCase.key)).toEqual(["SMOKE-LAUNCH", "SMOKE-ROUTE-ROOT", "SMOKE-ROUTE-LOGIN", "SMOKE-ROUTE-ORDERS"])
    expect(suite[2]!.steps[0]!.do).toEqual({ type: "navigate", url: "/login" })
  })

  it("builds Android deep-link smoke cases", async () => {
    const model = await scanRepository(fixtures("repos/android-app"))
    const suite = generateSmokeSuite(model, { platform: "android" })
    expect(suite.some(testCase => testCase.steps[0]!.do?.type === "openDeepLink")).toBe(true)
  })

  it("builds happy-path and required-field cases from forms", async () => {
    const model = await scanRepository(fixtures("repos/react-app"))
    const cases = generateFormCases(model, "web")
    expect(cases.map(testCase => testCase.key)).toEqual(["FORM-LOGINPAGE-HAPPY", "FORM-LOGINPAGE-REQUIRED"])
    expect(cases[0]!.steps.at(-1)!.do).toEqual({ type: "tap", target: { testId: "login-submit" } })
    expect(cases[0]!.setup.path).toBe("/login")
  })
})
