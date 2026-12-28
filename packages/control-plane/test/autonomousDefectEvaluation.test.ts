import { describe, expect, it } from "vitest"
import { parseObjective } from "../src/autonomy/goals"
import { runBusinessOracles } from "../src/defects/businessOracles"
import { detectDefectsInTransition } from "../src/defects/defectDiscovery"
import { Action, emptySignals, type Observation, type UiNode } from "@uta/core"

/**
 * Regressions for defects the defect benchmark found in real runs of the deterministic
 * (keyless) agent. Each test names the behaviour a user saw that was wrong.
 */

function page(children: UiNode[], location = "http://127.0.0.1/#/"): Observation {
  const root: UiNode = { id: "root", role: "document", name: "LendLog", enabled: true, children }
  return {
    snapshotId: "s1",
    signature: "sig",
    platform: "web",
    capturedAt: new Date().toISOString(),
    nodeCount: children.length,
    truncated: false,
    root,
    app: { appId: "lendlog", title: "LendLog", location, foreground: true },
    signals: emptySignals(),
  }
}

const tile = (id: string, label: string, value: string): UiNode[] => [
  { id: `${id}-label`, role: "text", name: label, text: label, enabled: true, children: [] },
  { id: `${id}-value`, role: "generic", name: value, text: value, enabled: true, children: [] },
]

describe("objective parsing recognizes ordinary plurals", () => {
  const frozenObjective = "Explore this web application, test its important workflows, and report any defects you find."

  it("the benchmark objective asks to test workflows and report defects, and is understood that way", () => {
    const parsed = parseObjective(frozenObjective)
    expect(parsed.kinds).toEqual(expect.arrayContaining(["explore", "test_workflow", "find_defects"]))
    expect(parsed.subgoals.map(subgoal => subgoal.id)).toEqual(expect.arrayContaining(["explore-screens", "execute-workflows", "detect-defects"]))
  })

  it.each([
    "report any defects you find",
    "report any defect you find",
    "find bugs",
    "find a bug",
    "look for defects",
  ])("%s is a defect-hunting objective", objective => {
    expect(parseObjective(objective).kinds).toContain("find_defects")
  })

  it.each([
    "test the workflows",
    "test workflow behavior",
    "test its important workflows",
    "test the app",
    "run tests",
    "exercise the checkout and login flows",
    "fill in the form",
  ])("%s is a testing objective", objective => {
    expect(parseObjective(objective).kinds).toContain("test_workflow")
  })

  it.each(["Inspect the first 20 records", "explore the app", "crawl the site and list its screens"])("%s stays explore-only", objective => {
    expect(parseObjective(objective).kinds).not.toContain("test_workflow")
  })
})

describe("the automatic sort oracle judges only a column declared sorted", () => {
  // A table as the accessibility tree presents it: table → row groups → row → header / cell.
  const header = (label: string): UiNode => ({ id: `h-${label}`, role: "columnheader", name: label, text: label, enabled: true, children: [] })
  const cell = (value: string, row: number, column: number): UiNode => ({ id: `c-${row}-${column}`, role: "cell", name: value, text: value, enabled: true, children: [] })
  const table = (headers: string[], rows: string[][]): UiNode => {
    const row = (cells: UiNode[], index: number): UiNode => ({ id: `r-${index}`, role: "row", enabled: true, children: cells })
    return {
      id: "t", role: "table", enabled: true,
      children: [
        { id: "thead", role: "generic", enabled: true, children: [row(headers.map(header), 0)] },
        { id: "tbody", role: "generic", enabled: true, children: rows.map((values, r) => row(values.map((value, c) => cell(value, r, c)), r + 1)) },
      ],
    }
  }
  const sortOracles = (observation: Observation) => runBusinessOracles({ observation }).filter(result => result.kind === "sort_order")

  it("does not accuse a dashboard of being unsorted because its four summary tiles differ", () => {
    // A real benchmark run: the Dashboard's Active loans / Overdue loans / Members / Tools tiles
    // were read as a list that should ascend, and reported as a confirmed sorting defect.
    const dashboard = page([
      ...tile("active", "Active loans", "8"),
      ...tile("overdue", "Overdue loans", "2"),
      ...tile("members", "Members", "6"),
      ...tile("tools", "Tools", "8"),
    ])
    expect(sortOracles(dashboard)).toEqual([])
    expect(runBusinessOracles({ observation: dashboard }).some(result => result.defect)).toBe(false)
  })

  it("says nothing about a table whose columns do not state an order", () => {
    const fees = page([table(["Tool", "Late fee"], [["Cordless drill", "1.50"], ["Chisel set", "5.00"], ["Spirit level", "0.50"]])])
    expect(sortOracles(fees)).toEqual([])
  })

  it("confirms a numeric column that states ascending order and is not ascending", () => {
    const fees = page([table(["Tool", "Late fee ↑"], [["Cordless drill", "1.50"], ["Chisel set", "5.00"], ["Spirit level", "0.50"]])])
    expect(sortOracles(fees)).toEqual([
      expect.objectContaining({
        passed: false,
        certainty: "confirmed",
        title: 'Column "Late fee ↑" says ascending but is not sorted',
        evidence: ["1.5", "5", "0.5"],
        defect: expect.objectContaining({ kind: "sorting_inaccuracy", status: "confirmed", evidence: expect.objectContaining({ targetLabel: "Late fee ↑" }) }),
      }),
    ])
  })

  it("passes a numeric column that states ascending order and is ascending", () => {
    const fees = page([table(["Tool", "Late fee ↑"], [["Spirit level", "0.50"], ["Cordless drill", "1.50"], ["Chisel set", "5.00"]])])
    const [oracle] = sortOracles(fees)
    expect(oracle).toMatchObject({ passed: true })
    expect(oracle?.defect).toBeUndefined()
  })

  it("judges a column that states descending order against descending order", () => {
    const fees = page([table(["Tool", "Late fee ↓"], [["Chisel set", "5.00"], ["Cordless drill", "1.50"], ["Spirit level", "0.50"]])])
    expect(sortOracles(fees)).toEqual([expect.objectContaining({ passed: true })])
  })

  it("reads money and thousands separators, and treats equal values as sorted", () => {
    const prices = page([table(["Item", "Price ↑"], [["Bolt", "$1,200.00"], ["Nut", "$1,200"], ["Washer", "1500.75"]])])
    expect(sortOracles(prices)).toEqual([expect.objectContaining({ passed: true, evidence: ["1200", "1200", "1500.75"] })])
  })

  it("reads only the declared column, not numbers from the column beside it", () => {
    const table2 = page([
      table(
        ["Qty", "Fee ↑"],
        [["3", "1.50"], ["6", "5.00"], ["0", "0.50"]],
      ),
    ])
    expect(sortOracles(table2)).toEqual([expect.objectContaining({ passed: false, evidence: ["1.5", "5", "0.5"] })])
  })

  it("leaves a sorted text column alone when it has nothing to compare (a single row)", () => {
    const single = page([table(["Tool ↑", "Fee"], [["Spirit level", "0.50"]])])
    expect(sortOracles(single)).toEqual([])
  })

  it("reports, as suspected, a text column that states ascending order but runs the other way", () => {
    // Text order depends on the application's collation, so this is not called confirmed.
    const tools = page([table(["Name ↑", "Qty"], [["Spirit level", "1"], ["Cordless drill", "3"], ["Chisel set", "6"]])])
    expect(sortOracles(tools)).toEqual([
      expect.objectContaining({
        passed: false,
        certainty: "suspected",
        title: 'Column "Name ↑" says ascending but its rows are not in that order',
        defect: expect.objectContaining({ kind: "sorting_inaccuracy", status: "suspected", confidence: 0.6 }),
      }),
    ])
  })

  it.each([
    ["by code point", ["Chisel set", "Cordless drill", "Spirit level"]],
    ["ignoring case", ["ada", "Ben", "farid"]],
    ["with digits compared as numbers", ["Item 2", "Item 10", "Item 11"]],
    ["by locale", ["Mendes", "Okafor", "Whitfield"]],
    ["as dates", ["2026-11-13", "2026-11-27", "2026-12-03"]],
  ])("accepts a text column sorted %s", (_ordering, texts) => {
    const sorted = page([table(["Value ↑", "Other"], texts.map((text, index) => [text, String(index)]))])
    const [oracle] = sortOracles(sorted)
    expect(oracle).toMatchObject({ passed: true })
    expect(oracle?.defect).toBeUndefined()
  })

  it("judges several declared columns of one table independently", () => {
    const both = page([
      table(
        ["Name ↓", "Fee ↑"],
        [["Spirit level", "0.50"], ["Cordless drill", "5.00"], ["Chisel set", "1.50"]],
      ),
    ])
    const results = sortOracles(both)
    expect(results.map(result => [result.detail.includes('column="Name ↓"'), result.passed])).toEqual([[true, true], [false, false]])
  })
})

describe("a control that leads to the page it is on is not a dead control", () => {
  const base = "http://127.0.0.1:4000/#/"
  const screen = (href: string | undefined): Observation =>
    page(
      [
        { id: "brand", role: "link", name: "LendLog", href, enabled: true, children: [] },
        { id: "h", role: "heading", name: "Dashboard", enabled: true, children: [] },
      ],
      base,
    )
  const tapBrand = Action.parse({ type: "tap", target: { snapshotId: "s1", elementId: "brand" } })

  it("reports nothing when tapping a link to the current page leaves the screen unchanged", () => {
    // A real benchmark run: the cases "Navigate to LendLog" and "Navigate to Dashboard" tapped two
    // links back to the dashboard the agent was already on, and each was reported as a confirmed
    // no-op button — on the healthy application as well as the defective one.
    const defects = detectDefectsInTransition({ action: tapBrand, preObs: screen(base), postObs: screen(base) })
    expect(defects).toEqual([])
  })

  it("still reports a control that promises another page and does nothing", () => {
    const defects = detectDefectsInTransition({ action: tapBrand, preObs: screen("#/loans"), postObs: screen("#/loans") })
    expect(defects.map(defect => defect.kind)).toEqual(["noop_button"])
    expect(defects[0]?.status).toBe("confirmed")
  })
})

describe("a control is only dead when nothing at all changed", () => {
  const base = "http://127.0.0.1:4000/#/tools"
  const row = (name: string): UiNode => ({ id: `r-${name}`, role: "row", enabled: true, children: [{ id: `c-${name}`, role: "cell", name, text: name, enabled: true, children: [] }] })
  const screen = (rows: string[], message?: string): Observation =>
    page(
      [
        { id: "h", role: "heading", name: "Add tool", enabled: true, children: [] },
        { id: "name", role: "textbox", name: "Tool name", enabled: true, children: [] },
        { id: "add", role: "button", name: "Add tool", enabled: true, children: [] },
        { id: "t", role: "table", enabled: true, children: rows.map(row) },
        ...(message ? [{ id: "alert", role: "alert", text: message, enabled: true, children: [] }] : []),
      ],
      base,
    )
  const tapAdd = Action.parse({ type: "tap", target: { snapshotId: "s1", elementId: "add" } })

  it("does not report a control that added a row or showed a message", () => {
    // A real benchmark run: the application rejected the submission with a visible message, and
    // the control was still reported as having "produced zero UI or state change", because the
    // comparison ignored everything that is not a control or a heading.
    expect(detectDefectsInTransition({ action: tapAdd, preObs: screen(["Chisel set"]), postObs: screen(["Chisel set", "ITEM-6443"]) })).toEqual([])
    expect(detectDefectsInTransition({ action: tapAdd, preObs: screen(["Chisel set"]), postObs: screen(["Chisel set"], "Quantity must be a whole number") })).toEqual([])
  })

  it("reports a control that left the screen exactly as it was", () => {
    const defects = detectDefectsInTransition({ action: tapAdd, preObs: screen(["Chisel set"]), postObs: screen(["Chisel set"]) })
    expect(defects.map(defect => defect.kind)).toEqual(["noop_button"])
  })
})
