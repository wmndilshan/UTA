import { describe, expect, it } from "vitest"
import { emptySignals, screenSignature, type Observation, type UiNode } from "@uta/core"
import { buildCollectionConfigFromObservation } from "../src/collectionConfig"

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

describe("Phase 11 collection config builder", () => {
  it("derives itemQuery from shared testId evidence", () => {
    const root: UiNode = {
      id: "root",
      role: "document",
      enabled: true,
      children: [
        {
          id: "c1",
          role: "button",
          testId: "record-card",
          name: "Catalog Item 1 record-1",
          enabled: true,
          children: [],
        },
        {
          id: "c2",
          role: "button",
          testId: "record-card",
          name: "Catalog Item 2 record-2",
          enabled: true,
          children: [],
        },
        { id: "more", role: "button", name: "Load More", enabled: true, children: [] },
      ],
    }
    const result = buildCollectionConfigFromObservation(obs(root), { targetCount: 20, objective: "inspect 20" })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.itemQuery).toEqual({ testId: "record-card" })
    expect(result.paginationStrategy).toBe("load_more")
    expect(result.identity(root.children[0]!)).toMatch(/record-1/)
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
})
