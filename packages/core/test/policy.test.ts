import { describe, expect, it } from "vitest"
import { classifyRisk, containsBounded, emptySignals, isSensitiveField, readOnlyDecision, valueShape } from "../src"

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

describe("read-only execution policy", () => {
  const tap = { type: "tap" as const, target: { snapshotId: "s", elementId: "e" } }
  const node = (role: string, name: string, extra: Record<string, unknown> = {}) => ({
    id: "e", role, name, enabled: true, children: [], ...extra,
  })

  it("allows choosing in a filter panel, but not the same control elsewhere or a saving one", () => {
    const decide = (heading: string, role: string, name: string) => {
      const control = node(role, name)
      const box = { id: "box", role: "listbox", name: "Bank", enabled: true, children: [control] }
      const title = { id: "h", role: "heading", name: heading, enabled: true, children: [] }
      const root = { id: "root", role: "document", enabled: true, children: [{ id: "side", role: "complementary", enabled: true, children: [{ id: "top", role: "generic", enabled: true, children: [title] }, box] }] }
      return readOnlyDecision(tap, control, { snapshotId: "s", platform: "web", capturedAt: "", app: { appId: "a", foreground: true }, root, signature: "", nodeCount: 5, truncated: false, signals: emptySignals() }).allow
    }
    expect(decide("Filters", "option", "Sampath Bank")).toBe(true)
    expect(decide("Filters", "combobox", "Category")).toBe(true)
    expect(decide("Filters", "option", "Save as default")).toBe(false)
    expect(decide("Filters", "checkbox", "Sampath Bank")).toBe(false)
    expect(decide("Payment", "option", "Sampath Bank")).toBe(false)
    expect(decide("Filter settings", "option", "Sampath Bank")).toBe(false)
  })

  it("allows Enter only while a search field has the focus", () => {
    const press = (role: string, name: string, focused: boolean) => readOnlyDecision({ type: "pressKey", key: "Enter" }, undefined, {
      snapshotId: "s", platform: "web", capturedAt: "", app: { appId: "a", foreground: true }, root: { id: "root", role: "document", enabled: true, children: [node(role, name, { focused })] },
      signature: "", nodeCount: 2, truncated: false, signals: emptySignals(),
    }).allow
    expect(press("searchbox", "Search offers", true)).toBe(true)
    expect(press("searchbox", "Search offers", false)).toBe(false)
    expect(press("textbox", "Comment", true)).toBe(false)
    expect(press("button", "Search and replace", true)).toBe(false)
  })

  it("allows navigation, record opening, search typing and scrolling", () => {
    expect(readOnlyDecision({ type: "scroll", direction: "down", amount: 0.5 }).allow).toBe(true)
    expect(readOnlyDecision({ type: "back" }).allow).toBe(true)
    expect(readOnlyDecision(tap, node("tab", "Offers")).allow).toBe(true)
    expect(readOnlyDecision(tap, node("link", "Merchants")).allow).toBe(true)
    expect(readOnlyDecision(tap, node("link", "Publish & sync")).allow).toBe(true)
    expect(readOnlyDecision(tap, node("button", "Publish")).allow).toBe(false)
    expect(readOnlyDecision(tap, node("button", "20% off at Keells Super, HNB, PUBLISHED", { clickable: true })).allow).toBe(true)
    expect(readOnlyDecision({ type: "typeText", target: { snapshotId: "s", elementId: "e" }, text: "Keells", clear: true, submit: false }, node("searchbox", "Search offers")).allow).toBe(true)
    const title = node("button", "Printer queue stuck", { clickable: true })
    const listing = {
      snapshotId: "s", platform: "web" as const, capturedAt: "", app: { appId: "desk", foreground: true },
      root: {
        id: "root", role: "document", enabled: true, children: [{
          id: "table", role: "table", enabled: true, children: [{
            id: "row", role: "row", enabled: true, children: [
              { id: "id", role: "cell", name: "T-104", enabled: true, children: [] },
              { id: "e", role: "cell", enabled: true, children: [title] },
              { id: "owner", role: "cell", name: "Nimal Perera", enabled: true, children: [] },
            ],
          }],
        }],
      },
      signature: "sig", nodeCount: 6, truncated: false,
      signals: emptySignals(),
    }
    expect(readOnlyDecision(tap, title, listing).allow).toBe(true)
    const chip = (id: string, name: string, x: number, selected: boolean) => ({
      id, role: "button", name, enabled: true, clickable: true, selected, bounds: { x, y: 20, width: 80, height: 32 }, children: [],
    })
    const filters = {
      snapshotId: "s", platform: "android" as const, capturedAt: "", app: { appId: "offers", foreground: true },
      root: {
        id: "root", role: "document", enabled: true, children: [{
          id: "bar", role: "generic", enabled: true, children: [
            chip("all", "සියලුම දීමනා", 0, true),
            chip("e", "HNB", 90, false),
            chip("boc", "BOC", 180, false),
          ],
        }],
      },
      signature: "sig", nodeCount: 4, truncated: false,
      signals: emptySignals(),
    }
    expect(readOnlyDecision(tap, filters.root.children[0]!.children[1]!, filters).allow).toBe(true)
    const card = { id: "e", role: "button", name: "මගේ බැංකු සහ කාඩ්", enabled: true, clickable: true, children: [
      { id: "save", role: "button", name: "දීමනාව සුරකින්න", enabled: true, clickable: true, children: [] },
    ] }
    const feed = {
      snapshotId: "s", platform: "android" as const, capturedAt: "", app: { appId: "offers", foreground: true },
      root: { id: "root", role: "document", enabled: true, children: [{ id: "list", role: "scrollview", enabled: true, scrollable: true, children: [card] }] },
      signature: "sig", nodeCount: 3, truncated: false,
      signals: emptySignals(),
    }
    expect(readOnlyDecision(tap, card, feed).allow).toBe(true)
    expect(readOnlyDecision({ type: "tap", target: { snapshotId: "s", elementId: "save" } }, card.children[0]!, feed).allow).toBe(false)
  })

  it("refuses writes, toggles, unknown buttons and coordinate taps", () => {
    expect(readOnlyDecision(tap, node("button", "Save")).allow).toBe(false)
    expect(readOnlyDecision(tap, node("button", "Delete")).allow).toBe(false)
    expect(readOnlyDecision(tap, node("button", "Approve")).allow).toBe(false)
    expect(readOnlyDecision(tap, node("switch", "Favorite")).allow).toBe(false)
    expect(readOnlyDecision(tap, node("button", "Do the thing")).allow).toBe(false)
    const save = node("button", "Save", { clickable: true })
    const card = {
      snapshotId: "s", platform: "web" as const, capturedAt: "", app: { appId: "desk", foreground: true },
      root: {
        id: "root", role: "document", enabled: true, children: [{
          id: "card", role: "article", enabled: true, clickable: true, name: "Keells Super", children: [
            { id: "title", role: "heading", name: "Keells Super", enabled: true, children: [] },
            save,
          ],
        }],
      },
      signature: "sig", nodeCount: 3, truncated: false,
      signals: emptySignals(),
    }
    expect(readOnlyDecision({ type: "tap", target: { snapshotId: "s", elementId: "e" } }, save, card).allow).toBe(false)
    expect(readOnlyDecision({ type: "tapPoint", x: 10, y: 10, reason: "somewhere" }).allow).toBe(false)
    expect(readOnlyDecision({ type: "launchApp", reset: true }).allow).toBe(false)
  })
})

describe("value shapes", () => {
  it("recognises distances, percents, dates and mixed-script badges", () => {
    expect(valueShape("2 days left")).toBe("relative-time")
    expect(valueShape("දින 2ක් ඉතිරියි")).toBe("relative-time")
    expect(valueShape("2.8 km")).toBe("distance")
    expect(valueShape("2,8 km")).toBe("distance")
    expect(valueShape("700 m")).toBe("distance")
    expect(valueShape("100% වට්ටමක්")).toBe("percent")
    expect(valueShape("වලංගු දිනය 2027 ජන 31")).toBe("date")
    expect(valueShape("2026-12-28")).toBe("date")
    expect(valueShape("HNB")).toBe("code")
  })

  it("does not treat a numbered label as a prefix of a longer number", () => {
    expect(containsBounded("activity item 11", "activity item 1")).toBe(false)
    expect(containsBounded("activity item 1, 1 min ago", "activity item 1")).toBe(true)
    expect(containsBounded("keells super", "keells")).toBe(true)
  })
})
