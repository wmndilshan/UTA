import { describe, expect, it } from "vitest"
import {
  classifyPersistenceEvidence,
  evaluateArithmeticInvariant,
  evaluateRequiredFieldValidation,
  evaluateSortOrder,
  evaluateTemporalCorrectness,
} from "../src/defects/businessOracles"
import { emptySignals, type Observation, type UiNode } from "@uta/core"

function obs(text: string, location = "http://x/"): Observation {
  const root: UiNode = {
    id: "r",
    role: "document",
    name: "",
    text,
    children: [
      { id: "h", role: "heading", name: text.slice(0, 40), text: text.slice(0, 40), children: [], enabled: true },
      { id: "t", role: "text", name: text, text, children: [], enabled: true },
    ],
    enabled: true,
  }
  return {
    snapshotId: "s1",
    signature: `sig-${text.length}`,
    platform: "web",
    capturedAt: new Date().toISOString(),
    nodeCount: 3,
    truncated: false,
    root,
    app: { appId: "holdout", title: "Holdout", location, foreground: true },
    signals: emptySignals(),
  }
}

describe("Phase 12 business oracles", () => {
  it("confirms correct arithmetic", () => {
    const r = evaluateArithmeticInvariant({ quantity: 3, unitPrice: 40, observedTotal: 120 })
    expect(r.passed).toBe(true)
    expect(r.certainty).toBe("confirmed")
    expect(r.defect).toBeUndefined()
  })

  it("detects incorrect arithmetic", () => {
    const r = evaluateArithmeticInvariant({ quantity: 3, unitPrice: 40, observedTotal: 43 })
    expect(r.passed).toBe(false)
    expect(r.defect?.kind).toBe("incorrect_calculation")
  })

  it("allows floating tolerance", () => {
    const r = evaluateArithmeticInvariant({ quantity: 3, unitPrice: 10.1, observedTotal: 30.3, tolerance: 0.01 })
    expect(r.passed).toBe(true)
  })

  it("detects required-field bypass on success without invalid markers", () => {
    const r = evaluateRequiredFieldValidation({
      postObs: obs("Product saved"),
      requiredFieldNames: ["sku", "name"],
    })
    expect(r.passed).toBe(false)
    expect(r.defect?.kind).toBe("validation_bypass")
  })

  it("passes when validation error shown", () => {
    const r = evaluateRequiredFieldValidation({
      postObs: obs("Required fields missing"),
      requiredFieldNames: ["sku"],
    })
    expect(r.passed).toBe(true)
  })

  it("detects incorrect ascending sort", () => {
    const r = evaluateSortOrder({ values: [120, 90, 40], order: "asc" })
    expect(r.passed).toBe(false)
    expect(r.defect?.kind).toBe("sorting_inaccuracy")
  })

  it("tolerates equal sort keys", () => {
    const r = evaluateSortOrder({ values: [10, 10, 20], order: "asc" })
    expect(r.passed).toBe(true)
  })

  it("classifies persistence evidence levels honestly", () => {
    expect(classifyPersistenceEvidence({ uiChanged: true }).level).toBe("UI_CHANGE_OBSERVED")
    expect(classifyPersistenceEvidence({ uiChanged: true, apiStatus: 200 }).durable).toBe(false)
    expect(classifyPersistenceEvidence({ uiChanged: true, reloadVerified: true }).durable).toBe(true)
  })

  it("detects async regression without false-positive on in-flight work", () => {
    const early = obs("Order o1 Confirmed")
    const late = obs("Order o1 Pending")
    const regress = evaluateTemporalCorrectness({
      earlyObs: early,
      lateObs: late,
      mustNotRegressFrom: "Confirmed",
    })
    expect(regress.passed).toBe(false)
    expect(regress.defect?.kind).toBe("async_state_regression")

    const waiting = evaluateTemporalCorrectness({
      earlyObs: obs("Loading"),
      lateObs: obs("Still loading"),
      expectedFinalText: "Confirmed",
    })
    expect(waiting.certainty).toBe("insufficient_evidence")
    expect(waiting.passed).toBeNull()
  })
})
