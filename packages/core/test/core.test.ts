import { describe, expect, it } from "vitest"
import {
  Action,
  actionableCount,
  hostInScope,
  pngSize,
  ActionSpec,
  classifyRisk,
  decideApproval,
  emptySignals,
  evaluateAssertion,
  findAncestors,
  resolveQuery,
  scoreCandidate,
  screenSignature,
  screenSimilarity,
  SnapshotCache,
  TestCase,
  type Observation,
  type UiNode,
} from "../src"

const tree: UiNode = {
  id: "root", role: "document", enabled: true, children: [
    { id: "h", role: "heading", name: "Sign in", enabled: true, children: [] },
    { id: "f", role: "form", enabled: true, children: [
      { id: "l", role: "text", text: "Email", enabled: true, children: [] },
      { id: "e", role: "textbox", name: "Email", testId: "email", enabled: true, children: [] },
      { id: "b", role: "button", name: "Sign in", testId: "submit", enabled: true, clickable: true, children: [] },
      { id: "d", role: "button", name: "Delete account", enabled: false, children: [] },
    ] },
  ],
}

const observation = (root: UiNode = tree): Observation => ({
  snapshotId: "s1", platform: "web", capturedAt: "", app: { appId: "x", foreground: true, location: "https://app/login" },
  root, signature: screenSignature(root), nodeCount: 7, truncated: false, signals: emptySignals(),
})

describe("element queries", () => {
  it("resolves by test id, role+name, and loose text", () => {
    expect(resolveQuery(tree, { testId: "email" })).toMatchObject({ ok: true, node: { id: "e" } })
    expect(resolveQuery(tree, { role: "button", name: "sign in" })).toMatchObject({ ok: true, node: { id: "b" } })
    expect(resolveQuery(tree, { role: "textbox", text: "mail" })).toMatchObject({ ok: true, node: { id: "e" } })
  })

  it("prefers the single interactive match over headings with the same name", () => {
    expect(resolveQuery(tree, { name: "Sign in" })).toMatchObject({ ok: true, node: { id: "b" } })
  })

  it("calculates transparent candidate scores and resolves dominant matches with confidence", () => {
    const candidateScore = scoreCandidate(tree.children[1]!.children[2]!, { role: "button", name: "Sign in" })
    expect(candidateScore.score).toBeGreaterThan(100)
    expect(candidateScore.reasons).toContain("role match")
    expect(candidateScore.reasons).toContain("exact name")
    expect(candidateScore.reasons).toContain("actionable")
  })

  it("acts on the outer button when a clickable child repeats its label", () => {
    const nested: UiNode = { id: "r", role: "document", enabled: true, children: [
      { id: "btn", role: "button", name: "Card Promotions", clickable: true, enabled: true, children: [
        { id: "span", role: "generic", text: "Card Promotions", clickable: true, enabled: true, children: [] },
      ] },
    ] }
    expect(resolveQuery(nested, { name: "Card Promotions" })).toMatchObject({ ok: true, node: { id: "btn" } })
  })

  it("reports not_found and supports within", () => {
    expect(resolveQuery(tree, { testId: "nope" })).toMatchObject({ ok: false, reason: "not_found" })
    expect(resolveQuery(tree, { role: "button", name: "Sign in", within: { role: "form" } })).toMatchObject({ ok: true, node: { id: "b" } })
  })

  it("accepts Android short resource ids", () => {
    const android: UiNode = { id: "r", role: "document", enabled: true, children: [{ id: "a1", role: "button", testId: "com.shop:id/checkout", enabled: true, children: [] }] }
    expect(resolveQuery(android, { testId: "checkout" })).toMatchObject({ ok: true, node: { id: "a1" } })
  })
})

describe("assertions", () => {
  it("evaluates deterministic assertions", () => {
    const obs = observation()
    expect(evaluateAssertion({ kind: "visible", query: { testId: "submit" } }, obs).status).toBe("pass")
    expect(evaluateAssertion({ kind: "textContains", text: "sign IN" }, obs).status).toBe("pass")
    expect(evaluateAssertion({ kind: "enabled", query: { name: "Delete account" }, value: true }, obs).status).toBe("fail")
    expect(evaluateAssertion({ kind: "locationMatches", pattern: "/login$" }, obs).status).toBe("pass")
    expect(evaluateAssertion({ kind: "noCrash" }, { ...obs, signals: { ...emptySignals(), crashes: ["FATAL EXCEPTION"] } }).status).toBe("fail")
  })

  it("checks dialogs, downloads and scope from signals", () => {
    const obs = { ...observation(), signals: { ...emptySignals(), dialogs: ["confirm: Archive this item?"], downloads: ["report.txt"], blockedNavigations: ["https://other.example/"] } }
    expect(evaluateAssertion({ kind: "dialogShown", text: "archive" }, obs).status).toBe("pass")
    expect(evaluateAssertion({ kind: "downloaded", name: "report" }, obs).status).toBe("pass")
    expect(evaluateAssertion({ kind: "stayedInScope" }, obs).status).toBe("fail")
    expect(evaluateAssertion({ kind: "dialogShown" }, observation()).status).toBe("fail")
  })

  it("evaluates visibility with bounds awareness and container-scoped text", () => {
    const hiddenNode: UiNode = { id: "h0", role: "button", name: "Hidden", bounds: { x: 0, y: 0, width: 0, height: 0 }, enabled: true, children: [] }
    const visibleNode: UiNode = { id: "v1", role: "button", name: "Visible", bounds: { x: 10, y: 10, width: 100, height: 40 }, enabled: true, children: [] }
    const container: UiNode = {
      id: "cont",
      role: "dialog",
      bounds: { x: 0, y: 0, width: 400, height: 300 },
      enabled: true,
      children: [hiddenNode, visibleNode, { id: "msg", role: "text", text: "Scoped Message Inside Dialog", bounds: { x: 10, y: 60, width: 200, height: 20 }, enabled: true, children: [] }],
    }
    const obs = { ...observation(), root: container }

    // Bounds filtering: 0x0 element is not visible
    expect(evaluateAssertion({ kind: "visible", query: { name: "Hidden" } }, obs).status).toBe("fail")
    expect(evaluateAssertion({ kind: "notVisible", query: { name: "Hidden" } }, obs).status).toBe("pass")

    // Non-zero element is visible
    expect(evaluateAssertion({ kind: "visible", query: { name: "Visible" } }, obs).status).toBe("pass")
    expect(evaluateAssertion({ kind: "notVisible", query: { name: "Visible" } }, obs).status).toBe("fail")

    // Scoped textContains
    expect(evaluateAssertion({ kind: "textContains", text: "Scoped Message", query: { role: "dialog" } }, obs).status).toBe("pass")
    expect(evaluateAssertion({ kind: "textContains", text: "Scoped Message", query: { name: "Visible" } }, obs).status).toBe("fail")
    expect(evaluateAssertion({ kind: "textContains", text: "Scoped Message", query: { role: "textbox" } }, obs).status).toBe("fail")
  })

  it("evaluates valueEquals, fieldInvalid, urlEquals, elementCount, and no500Errors with provenance", () => {
    const inputNode: UiNode = { id: "in1", testId: "in1", role: "textbox", name: "Email", value: "user@example.com", bounds: { x: 0, y: 0, width: 200, height: 40 }, enabled: true, children: [] }
    const badInput: UiNode = { id: "in2", role: "textbox", name: "Email invalid", nativeClass: "form-control is-invalid", bounds: { x: 0, y: 50, width: 200, height: 40 }, enabled: true, children: [] }
    const root: UiNode = { id: "root", role: "document", enabled: true, children: [inputNode, badInput] }
    const obs = {
      ...observation(),
      root,
      app: { appId: "https://shop.example", location: "https://shop.example/checkout", title: "Checkout", foreground: true },
      signals: { ...emptySignals(), networkErrors: ["GET /api/pay -> 500 Internal Server Error"] },
    }

    // valueEquals
    const valRes = evaluateAssertion({ kind: "valueEquals", value: "user@example.com", query: { testId: "in1" }, provenance: "user_requirement" }, obs)
    expect(valRes.status).toBe("pass")
    expect(valRes.provenance).toBe("user_requirement")

    expect(evaluateAssertion({ kind: "valueEquals", value: "wrong", query: { testId: "in1" } }, obs).status).toBe("fail")

    // fieldInvalid
    expect(evaluateAssertion({ kind: "fieldInvalid", query: { name: "Email invalid" } }, obs).status).toBe("pass")
    expect(evaluateAssertion({ kind: "fieldInvalid", query: { name: "Email" } }, obs).status).toBe("fail")

    // urlEquals
    expect(evaluateAssertion({ kind: "urlEquals", url: "https://shop.example/checkout" }, obs).status).toBe("pass")
    expect(evaluateAssertion({ kind: "urlEquals", url: "https://shop.example/login" }, obs).status).toBe("fail")

    // elementCount
    expect(evaluateAssertion({ kind: "elementCount", query: { role: "textbox" }, count: 2 }, obs).status).toBe("pass")
    expect(evaluateAssertion({ kind: "elementCount", query: { role: "textbox" }, min: 1, max: 3 }, obs).status).toBe("pass")
    expect(evaluateAssertion({ kind: "elementCount", query: { role: "textbox" }, count: 5 }, obs).status).toBe("fail")

    // no500Errors
    expect(evaluateAssertion({ kind: "no500Errors" }, obs).status).toBe("fail")
    expect(evaluateAssertion({ kind: "no500Errors" }, observation()).status).toBe("pass")
  })

  it("never decides judge assertions deterministically", () => {
    expect(evaluateAssertion({ kind: "judge", expectation: "looks right" }, observation()).status).toBe("unverifiable")
  })
})

describe("risk policy", () => {
  const tap = { type: "tap", target: { snapshotId: "s1", elementId: "d" } } as const
  it("treats labelled destructive taps as destructive and lets authors only raise risk", () => {
    expect(classifyRisk(tap, tree.children[1]!.children[3])).toBe("destructive")
    expect(classifyRisk({ type: "scroll", direction: "down", amount: 0.5 })).toBe("readOnly")
    expect(classifyRisk({ type: "wait", ms: 10 }, undefined, "destructive")).toBe("destructive")
    expect(classifyRisk(tap, tree.children[1]!.children[3], "readOnly")).toBe("destructive")
  })

  it("identifies generic confirmation buttons inside destructive containers as destructive", () => {
    const confirmBtn: UiNode = { id: "c1", role: "button", name: "Confirm", enabled: true, children: [] }
    const continueBtn: UiNode = { id: "c2", role: "button", name: "Continue", enabled: true, children: [] }
    const normalBtn: UiNode = { id: "c3", role: "button", name: "Confirm", enabled: true, children: [] }

    const deleteDialog: UiNode = {
      id: "dlg",
      role: "dialog",
      name: "Confirm account deletion",
      text: "Are you sure you want to permanently delete your account?",
      enabled: true,
      children: [confirmBtn, continueBtn],
    }
    const searchFilter: UiNode = {
      id: "flt",
      role: "form",
      name: "Filter products",
      text: "Select categories to browse",
      enabled: true,
      children: [normalBtn],
    }

    const tapConfirm = { type: "tap", target: { snapshotId: "s1", elementId: "c1" } } as const
    const tapContinue = { type: "tap", target: { snapshotId: "s1", elementId: "c2" } } as const
    const tapNormal = { type: "tap", target: { snapshotId: "s1", elementId: "c3" } } as const

    // Inside delete dialog -> destructive
    expect(classifyRisk(tapConfirm, confirmBtn, undefined, { container: deleteDialog })).toBe("destructive")
    expect(classifyRisk(tapContinue, continueBtn, undefined, { container: deleteDialog })).toBe("destructive")

    // Inside normal form -> reversible
    expect(classifyRisk(tapNormal, normalBtn, undefined, { container: searchFilter })).toBe("reversible")
    // Without context -> reversible
    expect(classifyRisk(tapConfirm, confirmBtn)).toBe("reversible")

    // findAncestors test
    const ancestors = findAncestors(deleteDialog, "c1")
    expect(ancestors.map(a => a.id)).toEqual(["dlg"])
  })

  it("asks, allows or denies by mode", () => {
    expect(decideApproval("reversible", "review-destructive")).toBe("allow")
    expect(decideApproval("destructive", "review-destructive")).toBe("ask")
    expect(decideApproval("destructive", "auto")).toBe("deny")
    expect(decideApproval("destructive", "auto", { allowDestructive: true })).toBe("allow")
    expect(decideApproval("reversible", "step-by-step")).toBe("ask")
  })
})

describe("snapshots", () => {
  it("rejects actions against a stale snapshot", () => {
    const cache = new SnapshotCache()
    const id = cache.remember(tree)
    expect(Array.isArray(cache.check({ type: "tap", target: { snapshotId: id, elementId: "b" } }))).toBe(true)
    cache.remember(tree)
    expect(cache.check({ type: "tap", target: { snapshotId: id, elementId: "b" } })).toMatchObject({ ok: false, failure: { kind: "stale_snapshot" } })
  })

  it("scores screen similarity", () => {
    expect(screenSimilarity(tree, tree)).toBe(1)
    const other: UiNode = { ...tree, children: [{ id: "x", role: "button", name: "Other", enabled: true, children: [] }] }
    expect(screenSimilarity(tree, other)).toBeLessThan(0.5)
  })
})

describe("schemas", () => {
  it("parses action specs and rejects empty queries", () => {
    expect(ActionSpec.parse({ type: "typeText", target: { testId: "email" }, text: "a" })).toMatchObject({ clear: true, submit: false })
    expect(() => ActionSpec.parse({ type: "tap", target: {} })).toThrow()
    expect(() => Action.parse({ type: "tap", target: { testId: "x" } })).toThrow()
  })

  it("parses browser-agent navigation and wait actions", () => {
    expect(ActionSpec.parse({ type: "waitFor", text: "Hello", timeoutMs: 5_000 })).toMatchObject({
      type: "waitFor",
      text: "Hello",
      timeoutMs: 5_000,
    })
    expect(ActionSpec.parse({ type: "waitFor", loadState: "networkidle" })).toMatchObject({ loadState: "networkidle" })
    expect(ActionSpec.parse({ type: "goForward" })).toEqual({ type: "goForward" })
    expect(ActionSpec.parse({ type: "reload" })).toEqual({ type: "reload" })
    expect(ActionSpec.parse({ type: "openTab", url: "/cart" })).toMatchObject({ type: "openTab", url: "/cart" })
    expect(ActionSpec.parse({ type: "closeTab", tabIndex: -1 })).toMatchObject({ type: "closeTab", tabIndex: -1 })
    expect(ActionSpec.parse({ type: "tap", target: { testId: "menu" }, button: "right" })).toMatchObject({ button: "right" })
    expect(ActionSpec.parse({
      type: "typeText",
      target: { testId: "q" },
      text: "shoes",
      human: true,
      typingMode: "search",
    })).toMatchObject({ human: true, typingMode: "search" })
  })

  it("applies test case defaults", () => {
    const parsed = TestCase.parse({ key: "A-1", title: "t", steps: [{ action: "Tap \"x\"" }] })
    expect(parsed.setup).toEqual({ launch: true, restart: false, reset: false })
    expect(parsed.platforms).toEqual(["web", "android", "ios"])
  })
})

describe("host scope", () => {
  it("allows the base host, listed hosts and wildcards only", () => {
    const base = "https://shop.example.com/app"
    expect(hostInScope("/cart", base)).toBe(true)
    expect(hostInScope("https://shop.example.com/x", base)).toBe(true)
    expect(hostInScope("https://evil.test/", base)).toBe(false)
    expect(hostInScope("https://auth.example.com/login", base, ["auth.example.com"])).toBe(true)
    expect(hostInScope("https://cdn.example.com/a", base, ["*.example.com"])).toBe(true)
    expect(hostInScope("https://example.com.evil.test/", base, ["*.example.com"])).toBe(false)
    expect(hostInScope("about:blank", base)).toBe(true)
  })
})

describe("canvas screens", () => {
  it("detects screens with nothing to act on by id", () => {
    const withBox: UiNode = { id: "r", role: "document", enabled: true, children: [{ id: "b", role: "button", name: "Play", enabled: true, bounds: { x: 0, y: 0, width: 80, height: 40 }, children: [] }] }
    expect(actionableCount(withBox)).toBe(1)
    expect(actionableCount({ id: "r", role: "document", enabled: true, children: [{ id: "c", role: "generic", testId: "android:id/content", enabled: true, children: [] }] })).toBe(0)
  })

  it("reads PNG dimensions", () => {
    const header = Buffer.alloc(24)
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(header, 0)
    header.writeUInt32BE(13, 8)
    header.write("IHDR", 12, "ascii")
    header.writeUInt32BE(720, 16)
    header.writeUInt32BE(1520, 20)
    expect(pngSize(header)).toEqual({ width: 720, height: 1520 })
  })

  it("judges coordinate taps by what the planner said it taps", () => {
    expect(classifyRisk({ type: "tapPoint", x: 1, y: 2, reason: "Play button" })).toBe("reversible")
    expect(classifyRisk({ type: "tapPoint", x: 1, y: 2, reason: "Buy now: 100 coins" })).toBe("destructive")
  })

  it("verifies tableSorted assertion for alphabetical and numeric ordering", () => {
    const sortedObs: Observation = {
      snapshotId: "s1",
      platform: "web",
      capturedAt: new Date().toISOString(),
      app: { appId: "test", foreground: true },
      nodeCount: 4,
      truncated: false,
      signature: "sig1",
      signals: emptySignals(),
      root: {
        id: "table",
        role: "table",
        enabled: true,
        children: [
          { id: "c1", role: "cell", text: "Alpha", enabled: true, children: [] },
          { id: "c2", role: "cell", text: "Beta", enabled: true, children: [] },
          { id: "c3", role: "cell", text: "Gamma", enabled: true, children: [] },
        ],
      },
    }

    const ascRes = evaluateAssertion({ kind: "tableSorted", query: { role: "cell" }, order: "asc", numeric: false }, sortedObs)
    expect(ascRes.status).toBe("pass")

    const descRes = evaluateAssertion({ kind: "tableSorted", query: { role: "cell" }, order: "desc", numeric: false }, sortedObs)
    expect(descRes.status).toBe("fail")

    // Numeric sorting check
    const numObs: Observation = {
      ...sortedObs,
      root: {
        id: "table",
        role: "table",
        enabled: true,
        children: [
          { id: "n1", role: "cell", text: "$10.50", enabled: true, children: [] },
          { id: "n2", role: "cell", text: "$25.00", enabled: true, children: [] },
          { id: "n3", role: "cell", text: "$100.00", enabled: true, children: [] },
        ],
      },
    }
    const numAsc = evaluateAssertion({ kind: "tableSorted", query: { role: "cell" }, order: "asc", numeric: true }, numObs)
    expect(numAsc.status).toBe("pass")
  })

  it("verifies tableFiltered assertion for row content validation", () => {
    const tableObs: Observation = {
      snapshotId: "s1",
      platform: "web",
      capturedAt: new Date().toISOString(),
      app: { appId: "test", foreground: true },
      nodeCount: 3,
      truncated: false,
      signature: "sig1",
      signals: emptySignals(),
      root: {
        id: "table",
        role: "table",
        enabled: true,
        children: [
          { id: "r1", role: "row", text: "MacBook Pro - Electronics - $2000", enabled: true, children: [] },
          { id: "r2", role: "row", text: "iPhone 15 - Electronics - $999", enabled: true, children: [] },
        ],
      },
    }

    const passRes = evaluateAssertion({ kind: "tableFiltered", query: { role: "row" }, text: "Electronics", minRows: 2 }, tableObs)
    expect(passRes.status).toBe("pass")

    const failRes = evaluateAssertion({ kind: "tableFiltered", query: { role: "row" }, text: "Clothing", minRows: 1 }, tableObs)
    expect(failRes.status).toBe("fail")
  })

  it("verifies recordPersisted assertion for verified stored values", () => {
    const recordObs: Observation = {
      snapshotId: "s1",
      platform: "web",
      capturedAt: new Date().toISOString(),
      app: { appId: "test", foreground: true },
      nodeCount: 3,
      truncated: false,
      signature: "sig-rec",
      signals: emptySignals(),
      root: {
        id: "container",
        role: "table",
        enabled: true,
        children: [
          { id: "r1", role: "row", text: "SKU-9900 Wireless Mouse $29.99 InStock", enabled: true, children: [] },
        ],
      },
    }

    const passRes = evaluateAssertion({
      kind: "recordPersisted",
      query: { role: "row" },
      expectedValues: { sku: "SKU-9900", name: "Wireless Mouse", price: "29.99" },
    }, recordObs)
    expect(passRes.status).toBe("pass")

    const failRes = evaluateAssertion({
      kind: "recordPersisted",
      query: { role: "row" },
      expectedValues: { sku: "SKU-9900", missingField: "Nonexistent" },
    }, recordObs)
    expect(failRes.status).toBe("fail")
  })

  it("verifies searchCompleteness assertion for comprehensive results verification", () => {
    const searchObs: Observation = {
      snapshotId: "s1",
      platform: "web",
      capturedAt: new Date().toISOString(),
      app: { appId: "test", foreground: true },
      nodeCount: 4,
      truncated: false,
      signature: "sig-search",
      signals: emptySignals(),
      root: {
        id: "table",
        role: "table",
        enabled: true,
        children: [
          { id: "r1", role: "row", text: "Apple MacBook M3 Laptop", enabled: true, children: [] },
          { id: "r2", role: "row", text: "Apple iPad Pro Tablet", enabled: true, children: [] },
        ],
      },
    }

    const passRes = evaluateAssertion({
      kind: "searchCompleteness",
      query: { role: "row" },
      expectedMatches: ["MacBook", "iPad"],
      excludedMatches: ["Dell", "Samsung"],
    }, searchObs)
    expect(passRes.status).toBe("pass")

    const failMissingRes = evaluateAssertion({
      kind: "searchCompleteness",
      query: { role: "row" },
      expectedMatches: ["MacBook", "iPhone"],
    }, searchObs)
    expect(failMissingRes.status).toBe("fail")

    const failExcludedRes = evaluateAssertion({
      kind: "searchCompleteness",
      query: { role: "row" },
      expectedMatches: ["MacBook"],
      excludedMatches: ["iPad"],
    }, searchObs)
    expect(failExcludedRes.status).toBe("fail")
  })

  it("verifies temporalCondition assertion for settling states", () => {
    const obs: Observation = {
      snapshotId: "s1",
      platform: "web",
      capturedAt: new Date().toISOString(),
      app: { appId: "test", foreground: true },
      nodeCount: 2,
      truncated: false,
      signature: "sig-temp",
      signals: emptySignals(),
      root: {
        id: "root",
        role: "document",
        enabled: true,
        children: [
          { id: "toast", role: "alert", text: "Saved successfully", enabled: true, children: [] },
        ],
      },
    }

    const vis = evaluateAssertion({ kind: "temporalCondition", query: { role: "alert" }, condition: "becomes_visible" }, obs)
    expect(vis.status).toBe("pass")

    const hid = evaluateAssertion({ kind: "temporalCondition", query: { role: "alert" }, condition: "becomes_hidden" }, obs)
    expect(hid.status).toBe("fail")

    const settled = evaluateAssertion({ kind: "temporalCondition", query: { role: "alert" }, condition: "text_settled", text: "Saved" }, obs)
    expect(settled.status).toBe("pass")
  })
})
