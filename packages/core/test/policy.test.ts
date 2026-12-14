import { describe, expect, it } from "vitest"
import { classifyRisk, isSensitiveField } from "../src"

describe("field safety policy", () => {
  it("recognizes password and authentication secret fields", () => {
    expect(isSensitiveField({ id: "p", role: "textbox", name: "Password", enabled: true, children: [] })).toBe(true)
    expect(isSensitiveField({ id: "o", role: "textbox", placeholder: "One-time code", enabled: true, children: [] })).toBe(true)
    expect(isSensitiveField({ id: "u", role: "textbox", name: "Username", enabled: true, children: [] })).toBe(false)
  })
})

describe("action risk classification", () => {
  it("treats wait/nav helpers as read-only and tab changes as reversible", () => {
    expect(classifyRisk({ type: "waitFor", text: "Ready" })).toBe("readOnly")
    expect(classifyRisk({ type: "reload" })).toBe("readOnly")
    expect(classifyRisk({ type: "goForward" })).toBe("readOnly")
    expect(classifyRisk({ type: "openTab", url: "/help" })).toBe("reversible")
    expect(classifyRisk({ type: "closeTab" })).toBe("reversible")
    expect(classifyRisk({ type: "back" })).toBe("reversible")
  })
})
