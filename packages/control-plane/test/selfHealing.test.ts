import { describe, expect, it } from "vitest"
import { TestCase, type Observation, type UiNode, emptySignals } from "@uta/core"
import { compileCase } from "@uta/testgen"
import { attemptSelfHealing, preventFalseHealing, runCase } from "../src"
import { FakeDriver } from "./fakeDriver"

function mockObservation(nodes: UiNode[]): Observation {
  const root: UiNode = {
    id: "root",
    role: "document",
    enabled: true,
    bounds: { x: 0, y: 0, width: 800, height: 600 },
    children: nodes.map(n => ({
      ...n,
      bounds: n.bounds ?? { x: 0, y: 0, width: 100, height: 40 },
    })),
  }
  return {
    snapshotId: "snap-1",
    platform: "web",
    capturedAt: new Date().toISOString(),
    app: { appId: "mock", foreground: true },
    root,
    signature: "sig-1",
    nodeCount: nodes.length + 1,
    truncated: false,
    signals: emptySignals(),
  }
}

describe("Milestone E: Self-Healing & False-Healing Prevention", () => {
  it("heals locators with whitespace or case differences via normalized text", () => {
    const obs = mockObservation([
      { id: "btn-1", role: "button", name: "  Submit   Form  ", enabled: true, children: [] },
    ])

    const result = attemptSelfHealing({ role: "button", name: "submit form" }, obs, "button")
    expect(result.status).toBe("healed")
    if (result.status === "healed") {
      expect(result.healedNode?.id).toBe("btn-1")
      expect(result.audit?.strategy).toBe("normalized_text")
      expect(result.audit?.confidence).toBeGreaterThanOrEqual(0.9)
    }
  })

  it("heals locators with slight wording modifications via fuzzy text matching", () => {
    const obs = mockObservation([
      { id: "btn-2", role: "button", name: "Save Changes", enabled: true, children: [] },
    ])

    const result = attemptSelfHealing({ role: "button", name: "Save Change" }, obs, "button")
    expect(result.status).toBe("healed")
    if (result.status === "healed") {
      expect(result.healedNode?.id).toBe("btn-2")
      expect(result.audit?.confidence).toBeGreaterThanOrEqual(0.75)
    }
  })

  it("never heals a record-scoped query onto a different record with a similar label", () => {
    const obs = mockObservation([
      { id: "r1", role: "button", name: "20% off at Keells Supermarket", enabled: true, children: [] },
      { id: "r2", role: "button", name: "20% off at Keells Express", enabled: true, children: [] },
    ])

    // "20% off at Keells Super" names one record; a similar label is another record, not a rename.
    const scoped = attemptSelfHealing({ role: "button", name: "20% off at Keells Super", within: { role: "row", hasText: "HNB" } }, obs, "button")
    expect(scoped.status).toBe("not_found")

    // An unscoped query keeps the fuzzy healing it always had.
    const loose = attemptSelfHealing({ role: "button", name: "20% off at Keells Super" }, obs, "button")
    expect(loose.status).not.toBe("not_found")
  })

  it("heals a record-scoped query only by an exact match inside the same record", () => {
    const obs = mockObservation([
      {
        id: "row",
        role: "row",
        enabled: true,
        children: [{ id: "inside", role: "button", name: "Review   Offer", enabled: true, children: [] }],
      },
      { id: "outside", role: "button", name: "Review Offer", enabled: true, children: [] },
    ])

    const healed = attemptSelfHealing({ role: "button", name: "review offer", within: { role: "row" } }, obs, "button")
    expect(healed.status).toBe("healed")
    if (healed.status === "healed") expect(healed.healedNode?.id).toBe("inside")
  })

  it("strictly prevents false-healing to destructive actions (Gate 1)", () => {
    const obs = mockObservation([
      { id: "btn-del", role: "button", name: "Delete Account", enabled: true, children: [] },
      { id: "btn-info", role: "button", name: "View Reports", enabled: true, children: [] },
    ])

    // Query asked for "Account" (non-destructive profile link/button),
    // candidate is "Delete Account" (destructive). Gate 1 must strictly block false healing!
    const result = attemptSelfHealing({ role: "button", name: "Account" }, obs, "button")
    expect(result.status).toBe("rejected")
    if (result.status === "rejected") {
      expect(result.gate).toBe("gate_1_destructive_intent")
      expect(result.reason).toContain("destructive")
    }
  })

  it("strictly prevents false-healing across incompatible roles (Gate 2)", () => {
    const obs = mockObservation([
      { id: "input-search", role: "textbox", name: "Search Products", enabled: true, children: [] },
    ])

    // Query asked for a button, candidate is a textbox
    const result = attemptSelfHealing({ role: "button", name: "Search Products" }, obs, "button")
    expect(result.status).toBe("rejected")
    if (result.status === "rejected") {
      expect(result.gate).toBe("gate_2_role_conflict")
    }
  })

  it("strictly prevents false-healing when candidates are ambiguous (Gate 3)", () => {
    const obs = mockObservation([
      { id: "btn-a", role: "button", name: "Edit Item Alpha", enabled: true, children: [] },
      { id: "btn-b", role: "button", name: "Edit Item Beta", enabled: true, children: [] },
    ])

    // "Edit Item" has almost identical score against both candidates (< 0.08 delta)
    const result = attemptSelfHealing({ role: "button", name: "Edit Item" }, obs, "button")
    expect(result.status).toBe("rejected")
    if (result.status === "rejected") {
      expect(result.gate).toBe("gate_3_ambiguity")
    }
  })

  it("integrates into the LangGraph execution spine and audits healed actions", async () => {
    // Driver screen has "Submit Orders", case has "Submit Order"
    const driver = new FakeDriver(
      {
        checkout: { title: "Checkout", buttons: ["Submit Orders"] },
        done: { title: "Order Complete", buttons: [] },
      },
      {
        "checkout:Submit Orders": "done",
      },
      "checkout",
    )

    const testCase = TestCase.parse({
      key: "HEAL-E2E-1",
      title: "Self-healing order submission",
      platforms: ["web"],
      setup: { launch: false },
      steps: [
        {
          action: "Tap Submit Order",
          do: { type: "tap", target: { role: "button", name: "Submit Order" } },
        },
      ],
    })

    const ir = compileCase(testCase)
    const report = await runCase({
      ir,
      driver,
      appId: "shop",
      mode: "auto",
      allowDestructive: false,
      screenshots: false,
      externalDriver: true,
    })

    expect(report.status).toBe("passed")
    const step = report.steps[0]!
    expect(step.status).toBe("passed")
    // Recovery audit should record the self-healing event
    expect(step.recoveries.some(r => r.includes("self-healed"))).toBe(true)
  })
})
