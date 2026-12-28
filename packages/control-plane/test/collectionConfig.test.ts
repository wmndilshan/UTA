import { describe, expect, it } from "vitest"
import { emptySignals, screenSignature, type Observation, type UiNode } from "@uta/core"
import { buildCollectionConfigFromObservation } from "../src/autonomy/collectionConfig"

function obs(root: UiNode, location = "http://127.0.0.1/long-horizon.html"): Observation {
  return {
    snapshotId: "s1",
    platform: "web",
    capturedAt: new Date().toISOString(),
    app: { appId: "fixture", foreground: true, location },
    root,
    signature: screenSignature(root),
    nodeCount: 10,
    truncated: false,
    signals: emptySignals(),
  }
}

/** A card: a clickable container sharing the cards' test id, showing a title and a price. */
function card(id: string, title: string, price: string): UiNode {
  return {
    id,
    role: "button",
    testId: "record-card",
    name: `${title} ${price}`,
    enabled: true,
    children: [
      { id: `${id}-title`, role: "text", text: title, enabled: true, children: [] },
      { id: `${id}-price`, role: "text", text: price, enabled: true, children: [] },
    ],
  }
}

describe("collection config builder", () => {
  it("derives itemQuery from shared testId evidence and sees Load More as paging, not a record", () => {
    const root: UiNode = {
      id: "root",
      role: "document",
      enabled: true,
      children: [
        card("c1", "Catalog Item 1", "record-1"),
        card("c2", "Catalog Item 2", "record-2"),
        { id: "more", role: "button", name: "Load More", enabled: true, children: [] },
      ],
    }
    const result = buildCollectionConfigFromObservation(obs(root), { targetCount: 20, objective: "inspect 20" })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    // Every record shares the test id, so it names the kind of record on a fresh observation.
    expect(result.itemQuery.testId).toBe("record-card")
    expect(result.paginationStrategy).toBe("load_more")
    expect(result.loadMoreQuery).toEqual({ role: "button", name: "Load More" })
    // Without a test id of its own, a record is recognised again by the longest text it shows.
    const first = result.identity(root.children[0]!)
    const second = result.identity(root.children[1]!)
    expect(first).toBe("Catalog Item 1")
    expect(second).toBe("Catalog Item 2")
    expect(new Set([first, second]).size).toBe(2)
  })

  it("requests clarification when no repeated records exist", () => {
    const root: UiNode = {
      id: "root",
      role: "document",
      enabled: true,
      children: [{ id: "h", role: "heading", name: "Empty", enabled: true, children: [] }],
    }
    const result = buildCollectionConfigFromObservation(obs(root))
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.needsHumanClarification).toBe(true)
  })

  it("refuses records that show nothing but a shared label", () => {
    // Two cards with the same name and no other value: no way to tell which detail is which.
    const twin = (id: string): UiNode => ({
      id,
      role: "button",
      testId: "record-card",
      name: "Special offer",
      enabled: true,
      children: [
        { id: `${id}-title`, role: "text", text: "Special offer", enabled: true, children: [] },
        { id: `${id}-sub`, role: "text", text: "Today only", enabled: true, children: [] },
      ],
    })
    const result = buildCollectionConfigFromObservation(obs({ id: "root", role: "document", enabled: true, children: [twin("a"), twin("b")] }))
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.needsHumanClarification).toBe(true)
    expect(result.reason).toMatch(/cannot be told apart/)
  })
})
