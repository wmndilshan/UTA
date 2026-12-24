import { describe, expect, it } from "vitest"
import { Assertion, evaluateAssertion } from "../src/assertion"
import { declaredSortOrder, isTextSorted, tableColumns, type UiNode } from "../src/ui"
import { emptySignals, type Observation } from "../src"

/**
 * The assertion a session builds for a defect its sort oracle found. A real run found the Tools
 * table running opposite to the "Name ↑" its header shows; this is what reproduces it.
 */

function table(header: string, secondHeader: string, rows: string[][]): UiNode {
  const row = (cells: UiNode[], id: string): UiNode => ({ id, role: "row", enabled: true, children: cells })
  const cell = (text: string, id: string): UiNode => ({ id, role: "cell", name: text, text, enabled: true, children: [] })
  const head = (text: string, id: string): UiNode => ({ id, role: "columnheader", name: text, text, enabled: true, children: [] })
  return {
    id: "t", role: "table", enabled: true,
    children: [
      { id: "thead", role: "generic", enabled: true, children: [row([head(header, "h1"), head(secondHeader, "h2")], "r0")] },
      { id: "tbody", role: "generic", enabled: true, children: rows.map((values, r) => row(values.map((value, c) => cell(value, `c-${r}-${c}`)), `r${r + 1}`)) },
    ],
  }
}

function screen(root: UiNode): Observation {
  return {
    snapshotId: "s1", signature: "sig", platform: "web", capturedAt: new Date().toISOString(),
    nodeCount: 8, truncated: false,
    app: { appId: "lendlog", title: "Tools", location: "http://127.0.0.1/#/tools", foreground: true },
    root: { id: "doc", role: "document", enabled: true, children: [root] }, signals: emptySignals(),
  }
}

const check = (root: UiNode, header: string, order: "asc" | "desc") =>
  evaluateAssertion(Assertion.parse({ kind: "columnSorted", header, order }), screen(root))

describe("columns and their stated order", () => {
  it("pairs each header with the cells beneath it, across row groups", () => {
    const columns = tableColumns(table("Name ↑", "Qty", [["Chisel set", "6"], ["Spirit level", "1"]]))
    expect(columns.map(column => [column.header.name, column.cells.map(cell => cell.text)])).toEqual([
      ["Name ↑", ["Chisel set", "Spirit level"]],
      ["Qty", ["6", "1"]],
    ])
  })

  it("reads the order a header states, and nothing from a header that states none", () => {
    const header = (name: string): UiNode => ({ id: "h", role: "columnheader", name, enabled: true, children: [] })
    expect(declaredSortOrder(header("Late fee ↑"))).toBe("asc")
    expect(declaredSortOrder(header("Due date (descending)"))).toBe("desc")
    expect(declaredSortOrder(header("Member"))).toBeUndefined()
  })

  it("accepts every common text ordering, and no ordering that is simply wrong", () => {
    expect(isTextSorted(["Chisel set", "Cordless drill", "Spirit level"], "asc")).toBe(true)
    expect(isTextSorted(["ada", "Ben", "farid"], "asc")).toBe(true)
    expect(isTextSorted(["Item 2", "Item 10", "Item 11"], "asc")).toBe(true)
    expect(isTextSorted(["Spirit level", "Cordless drill", "Chisel set"], "desc")).toBe(true)
    expect(isTextSorted(["Spirit level", "Safety goggles", "Orbital sander"], "asc")).toBe(false)
  })
})

describe("the columnSorted assertion", () => {
  it("fails on a column that runs opposite to the order its header states", () => {
    const result = check(table("Name ↑", "Qty", [["Spirit level", "1"], ["Safety goggles", "4"], ["Orbital sander", "2"]]), "Name ↑", "asc")
    expect(result.status).toBe("fail")
    expect(result.detail).toBe('column "Name ↑" is not in asc order: Spirit level | Safety goggles | Orbital sander')
  })

  it("passes a column in the stated order", () => {
    expect(check(table("Name ↑", "Qty", [["Chisel set", "6"], ["Cordless drill", "3"], ["Spirit level", "1"]]), "Name ↑", "asc").status).toBe("pass")
  })

  it("judges a descending header against descending order", () => {
    const root = table("Name ↓", "Qty", [["Spirit level", "1"], ["Cordless drill", "3"], ["Chisel set", "6"]])
    expect(check(root, "Name ↓", "desc").status).toBe("pass")
    expect(check(root, "Name ↓", "asc").status).toBe("fail")
  })

  it("fails when the header it was told to read is not on the screen", () => {
    expect(check(table("Name ↑", "Qty", [["Chisel set", "6"]]), "Name ↑", "asc").detail).toBe('column "Name ↑" shows 1 value(s): nothing to compare')
    expect(check(table("Name ↑", "Qty", [["Chisel set", "6"]]), "Price ↑", "asc")).toMatchObject({ status: "fail", detail: 'no column header named "Price ↑"' })
  })
})
