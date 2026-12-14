import { describe, expect, it } from "vitest"
import type { UiNode } from "@uta/core"
import { selectRelevantContext } from "../src"

describe("selectRelevantContext (LLM context minimizer)", () => {
  const tree: UiNode = {
    id: "root",
    role: "document",
    enabled: true,
    children: [
      {
        id: "header",
        role: "generic",
        enabled: true,
        children: [
          { id: "h1", role: "heading", name: "Checkout Store", enabled: true, children: [] },
        ],
      },
      {
        id: "main",
        role: "generic",
        enabled: true,
        children: [
          { id: "empty-div-1", role: "generic", enabled: true, children: [] },
          { id: "empty-div-2", role: "generic", enabled: true, children: [] },
          { id: "empty-div-3", role: "generic", enabled: true, children: [] },
          { id: "btn-pay", role: "button", name: "Pay Now $50", enabled: true, children: [] },
          { id: "inp-email", role: "textbox", name: "Email address", text: "user@example.com", enabled: true, children: [] },
          { id: "alert-1", role: "alert", text: "Payment method required", enabled: true, children: [] },
        ],
      },
    ],
  }

  it("filters out inert container nodes and keeps interactive, heading, and alert nodes", () => {
    const res = selectRelevantContext(tree)
    expect(res.totalNodesOriginal).toBe(10)
    expect(res.retainedNodesCount).toBe(4) // h1, btn-pay, inp-email, alert-1
    expect(res.elements.map(e => e.id)).toEqual(expect.arrayContaining(["btn-pay", "inp-email", "alert-1", "h1"]))
    expect(res.reductionPercentage).toBeGreaterThan(50)
  })

  it("boosts ranking of elements matching objective terms", () => {
    const res = selectRelevantContext(tree, { objective: "pay the money" })
    expect(res.elements[0]?.id).toBe("btn-pay")
  })

  it("respects maxElements limit", () => {
    const res = selectRelevantContext(tree, { maxElements: 2 })
    expect(res.elements.length).toBe(2)
  })
})
