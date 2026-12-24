import { describe, expect, it } from "vitest"
import { emptySignals, resolveQuery, type Observation, type UiNode } from "@uta/core"
import { generateObservationGroundedCases } from "../src/observationGroundedGenerator"

function dashObs(): Observation {
  const children: UiNode[] = [
    {
      id: "t",
      role: "heading",
      name: "Dashboard",
      text: "Dashboard",
      testId: "com.ex:id/dashboard_title",
      enabled: true,
      children: [],
    },
    {
      id: "nf",
      role: "button",
      name: "FORMS",
      text: "FORMS",
      testId: "com.ex:id/nav_forms",
      resourceId: "com.ex:id/nav_forms",
      clickable: true,
      enabled: true,
      children: [],
    },
    {
      id: "nd",
      role: "button",
      name: "DEFECT FIXTURES",
      text: "DEFECT FIXTURES",
      testId: "com.ex:id/nav_defects",
      resourceId: "com.ex:id/nav_defects",
      clickable: true,
      enabled: true,
      children: [],
    },
  ]
  return {
    platform: "android",
    snapshotId: "d1",
    signature: "sd",
    capturedAt: new Date().toISOString(),
    truncated: false,
    root: { id: "r", role: "document", name: "", children, enabled: true },
    nodeCount: children.length + 1,
    app: { appId: "com.ex", title: "Main", location: "com.ex/.Main", foreground: true },
    signals: emptySignals(),
  }
}

function formsObs(): Observation {
  const children: UiNode[] = [
    {
      id: "ft",
      role: "heading",
      name: "Forms",
      text: "Forms",
      testId: "com.ex:id/forms_title",
      enabled: true,
      children: [],
    },
    {
      id: "in",
      role: "textbox",
      name: "Name (required)",
      placeholder: "Name (required)",
      testId: "com.ex:id/input_name",
      resourceId: "com.ex:id/input_name",
      clickable: true,
      enabled: true,
      children: [],
    },
    {
      id: "iq",
      role: "textbox",
      name: "Quantity",
      placeholder: "Quantity",
      testId: "com.ex:id/input_qty",
      resourceId: "com.ex:id/input_qty",
      clickable: true,
      enabled: true,
      children: [],
    },
    {
      id: "sb",
      role: "button",
      name: "SUBMIT FORM",
      text: "SUBMIT FORM",
      testId: "com.ex:id/btn_submit_form",
      resourceId: "com.ex:id/btn_submit_form",
      clickable: true,
      enabled: true,
      children: [],
    },
  ]
  return {
    platform: "android",
    snapshotId: "f1",
    signature: "sf",
    capturedAt: new Date().toISOString(),
    truncated: false,
    root: { id: "r", role: "document", name: "", children, enabled: true },
    nodeCount: children.length + 1,
    app: { appId: "com.ex", title: "Main", location: "com.ex/.Main", foreground: true },
    signals: emptySignals(),
  }
}

function defectsObs(): Observation {
  const children: UiNode[] = [
    {
      id: "dt",
      role: "heading",
      name: "Defect Fixtures",
      text: "Defect Fixtures",
      testId: "com.ex:id/defects_title",
      enabled: true,
      children: [],
    },
    {
      id: "ib",
      role: "textbox",
      name: "Base amount",
      placeholder: "Base amount",
      text: "100",
      testId: "com.ex:id/input_total_base",
      resourceId: "com.ex:id/input_total_base",
      clickable: true,
      enabled: true,
      children: [],
    },
    {
      id: "it",
      role: "textbox",
      name: "Tax",
      placeholder: "Tax",
      text: "10",
      testId: "com.ex:id/input_total_tax",
      resourceId: "com.ex:id/input_total_tax",
      clickable: true,
      enabled: true,
      children: [],
    },
    {
      id: "bb",
      role: "button",
      name: "Compute Total (seeded bug)",
      text: "COMPUTE TOTAL (SEEDED BUG)",
      testId: "com.ex:id/btn_compute_buggy",
      resourceId: "com.ex:id/btn_compute_buggy",
      clickable: true,
      enabled: true,
      children: [],
    },
  ]
  return {
    platform: "android",
    snapshotId: "x1",
    signature: "sx",
    capturedAt: new Date().toISOString(),
    truncated: false,
    root: { id: "r", role: "document", name: "", children, enabled: true },
    nodeCount: children.length + 1,
    app: { appId: "com.ex", title: "Main", location: "com.ex/.Main", foreground: true },
    signals: emptySignals(),
  }
}

describe("generateObservationGroundedCases", () => {
  it("preserves resource ids / testIds on generated targets", () => {
    const cases = generateObservationGroundedCases({
      observations: [dashObs(), formsObs(), defectsObs()],
      platform: "android",
      maxCases: 20,
    })
    expect(cases.length).toBeGreaterThan(0)
    expect(cases.every(c => c.source === "observation")).toBe(true)
    expect(cases.some(c => c.testCase.tags.includes("grounded"))).toBe(true)

    const withTestId = cases.filter(c =>
      c.testCase.steps.some(s => {
        const t = (s.do as { target?: { testId?: string } }).target
        return Boolean(t?.testId)
      }),
    )
    expect(withTestId.length).toBeGreaterThan(0)

    // Material ALL-CAPS nav still resolves case-insensitively against lowercase query names
    const nav = cases.find(c => c.testCase.tags.includes("navigation"))
    expect(nav).toBeTruthy()
    const target = (nav!.testCase.steps[0]!.do as { target: { testId?: string } }).target
    expect(target.testId).toMatch(/nav_/)
    expect(resolveQuery(dashObs().root, target).ok).toBe(true)

    const arith = cases.find(c => c.testCase.tags.includes("arithmetic"))
    expect(arith).toBeTruthy()
    const arithTargets = arith!.testCase.steps
      .map(s => (s.do as { target?: { testId?: string } }).target?.testId)
      .filter(Boolean)
    expect(arithTargets.some(t => /input_total|btn_compute/i.test(t!))).toBe(true)
  })
})

describe("navigation cases on a web site", () => {
  it("does not spend a case on a control that leads to the screen it is on", () => {
    const location = "http://127.0.0.1:4000/#/"
    const link = (id: string, name: string, href: string): UiNode => ({ id, role: "link", name, href, enabled: true, children: [] })
    const children: UiNode[] = [
      link("brand", "LendLog", location),
      link("home", "Dashboard", "#/"),
      link("loans", "Loans", "#/loans"),
    ]
    const dashboard: Observation = {
      platform: "web",
      snapshotId: "w1",
      signature: "sw",
      capturedAt: new Date().toISOString(),
      truncated: false,
      root: { id: "r", role: "document", name: "", children, enabled: true },
      nodeCount: children.length + 1,
      app: { appId: "lendlog", title: "LendLog", location, foreground: true },
      signals: emptySignals(),
    }
    const cases = generateObservationGroundedCases({ observations: [dashboard], platform: "web" })
    expect(cases.filter(c => c.testCase.tags.includes("navigation")).map(c => c.testCase.title)).toEqual([
      "Navigate to Loans via grounded control",
    ])
  })
})
