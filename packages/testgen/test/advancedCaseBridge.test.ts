import { describe, expect, it } from "vitest"
import { emptySignals, screenSignature, type Observation, type UiNode } from "@uta/core"
import { buildKnowledgeModel } from "../src/knowledgeModel"
import { buildAdvancedGeneratedCases, metamorphicToTestCases } from "../src/advancedCaseBridge"
import { generateMetamorphicTestCases } from "../src/metamorphicGenerator"

function makeObs(): Observation {
  const root: UiNode = {
    id: "root",
    role: "document",
    enabled: true,
    children: [
      { id: "th-price", role: "columnheader", name: "Price", enabled: true, children: [] },
      { id: "sort", role: "button", name: "Sort by Price", enabled: true, children: [] },
      {
        id: "form",
        role: "form",
        name: "Add Item",
        enabled: true,
        children: [
          { id: "price", role: "spinbutton", name: "Price", nativeClass: "required", enabled: true, children: [] },
          { id: "name", role: "textbox", name: "Product Name", nativeClass: "required", enabled: true, children: [] },
          { id: "save", role: "button", name: "Save", enabled: true, children: [] },
        ],
      },
    ],
  }
  return {
    snapshotId: "adv-1",
    platform: "web",
    capturedAt: new Date().toISOString(),
    app: { appId: "adv", foreground: true, location: "http://local/" },
    root,
    signature: screenSignature(root),
    nodeCount: 8,
    truncated: false,
    signals: emptySignals(),
  }
}

describe("Phase 11 advanced case bridge", () => {
  it("produces executable metamorphic and property cases from observation", () => {
    const observation = makeObs()
    const knowledge = buildKnowledgeModel({ appId: "adv", platform: "web", observation })
    const cases = buildAdvancedGeneratedCases({
      knowledge,
      observation,
      platform: "web",
      includeMetamorphic: true,
      includeProperty: true,
      includeStateful: false,
    })
    expect(cases.some(c => c.source === "metamorphic")).toBe(true)
    expect(cases.some(c => c.source === "property")).toBe(true)
    for (const item of cases) {
      expect(item.testCase.key).toBeTruthy()
      expect(item.testCase.steps.length).toBeGreaterThan(0)
      expect(item.testCase.tags).toContain("generated")
    }
  })

  it("metamorphicToTestCases keeps provenance tags", () => {
    const observation = makeObs()
    const knowledge = buildKnowledgeModel({ appId: "adv", platform: "web", observation })
    const relations = generateMetamorphicTestCases(knowledge, observation)
    const cases = metamorphicToTestCases(relations, "web")
    expect(cases.length).toBeGreaterThan(0)
    expect(cases[0]!.testCase.tags).toContain("metamorphic")
  })
})
