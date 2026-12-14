import { describe, expect, it } from "vitest"
import { TestCase, emptySignals, type Observation, type UiNode } from "@uta/core"
import { admitGeneratedCases, evaluateCaseQualityGate } from "../src/caseQualityGate"

function obsWith(nodes: Partial<UiNode>[]): Observation {
  const children: UiNode[] = nodes.map((n, i) => ({
    id: `n${i}`,
    role: n.role ?? "button",
    name: n.name ?? "x",
    text: n.text,
    children: [],
    enabled: true,
    ...n,
  }))
  return {
    snapshotId: "s",
    signature: "sig",
    platform: "web",
    capturedAt: new Date().toISOString(),
    nodeCount: children.length + 1,
    truncated: false,
    root: { id: "r", role: "document", name: "", children, enabled: true },
    app: { appId: "a", title: "A", location: "http://x/", foreground: true },
    signals: emptySignals(),
  }
}

describe("caseQualityGate", () => {
  it("skips auth cases when login unavailable", () => {
    const tc = TestCase.parse({
      key: "AUTH-1",
      title: "User logs in with valid credentials",
      platforms: ["web"],
      tags: ["auth"],
      setup: { launch: false },
      steps: [{ action: "tap login", do: { type: "tap", target: { text: "Sign in" } }, expect: [{ kind: "noCrash" }] }],
      invariants: [{ kind: "noCrash" }],
      source: "heuristic",
    })
    const r = evaluateCaseQualityGate(tc, {
      observation: obsWith([{ role: "button", name: "Products" }]),
    })
    expect(r.decision).toBe("skip")
    expect(r.reasons.some(x => /login/i.test(x))).toBe(true)
  })

  it("admits metamorphic cases when sortable data exists", () => {
    const tc = TestCase.parse({
      key: "META-1",
      title: "Sort by Price monotonicity",
      platforms: ["web"],
      tags: ["metamorphic", "sorting"],
      setup: { launch: false },
      steps: [{ action: "sort", do: { type: "tap", target: { text: "Sort" } }, expect: [{ kind: "noCrash" }] }],
      invariants: [{ kind: "noCrash" }],
      source: "heuristic",
    })
    const r = evaluateCaseQualityGate(tc, {
      observation: obsWith([
        { role: "cell", name: "10", text: "10" },
        { role: "cell", name: "20", text: "20" },
        { role: "button", name: "Sort by Price" },
      ]),
    })
    expect(r.decision).toBe("admit")
  })

  it("does not admit auth when knowledge only has invented /login route", () => {
    const tc = TestCase.parse({
      key: "AUTH-FAKE",
      title: "User logs in with valid credentials",
      platforms: ["android"],
      tags: ["auth", "stateful"],
      setup: { launch: true },
      steps: [
        {
          action: "type email",
          do: { type: "typeText", text: "a@b.c", target: { role: "textbox" } },
          expect: [{ kind: "noCrash" }],
        },
      ],
      invariants: [{ kind: "noCrash" }],
      source: "heuristic",
    })
    const r = evaluateCaseQualityGate(tc, {
      observation: obsWith([{ role: "button", name: "FORMS", testId: "nav_forms" }]),
      knowledge: {
        appId: "x",
        platform: "android",
        screens: [],
        elements: [],
        forms: [],
        transitions: [],
        entities: [],
        relationships: [],
        workflows: [],
        auth: {
          publicScreens: ["Home"],
          authenticatedScreens: [],
          roles: {},
          loginRoute: "/login",
          provenance: "model_hypothesis",
        },
      } as never,
    })
    expect(r.decision).toBe("skip")
  })

  it("filters a mixed pool", () => {
    const auth = TestCase.parse({
      key: "A",
      title: "Sign in flow",
      platforms: ["web"],
      tags: ["auth", "login"],
      setup: { launch: false },
      steps: [{ action: "x", do: { type: "tap", target: { text: "Sign in" } }, expect: [{ kind: "noCrash" }] }],
      invariants: [{ kind: "noCrash" }],
      source: "heuristic",
    })
    const search = TestCase.parse({
      key: "B",
      title: "Search products",
      platforms: ["web"],
      tags: ["search", "grounded"],
      setup: { launch: false },
      steps: [{
        action: "type",
        do: { type: "typeText", text: "kit", target: { testId: "search-box", role: "searchbox" } },
        expect: [{ kind: "noCrash" }],
      }],
      invariants: [{ kind: "noCrash" }],
      source: "heuristic",
    })
    const { admitted, skipped } = admitGeneratedCases([auth, search], {
      observation: obsWith([{ role: "searchbox", name: "Search products", testId: "search-box" }]),
    })
    expect(skipped.some(s => s.key === "A")).toBe(true)
    expect(admitted.some(c => c.key === "B")).toBe(true)
  })
})
