import { describe, expect, it } from "vitest"
import { emptySignals, TestCase, type StepReport } from "@uta/core"
import { classifyFailure, investigateDefect, minimizeReproductionSteps } from "../src"
import { FakeDriver } from "./fakeDriver"

describe("Defect Investigation & Bounded Reproduction", () => {
  it("classifies failure categories accurately based on signals and errors", () => {
    // 1. Crash signal -> application_defect
    const crashSig = { ...emptySignals(), crashes: ["AndroidRuntime: NullPointerException at CheckoutActivity.kt:42"] }
    expect(classifyFailure("app crashed", crashSig)).toBe("application_defect")

    // 2. Unsupported capability -> unsupported_capability
    expect(classifyFailure("unsupported", emptySignals(), undefined, { ok: false, failure: { kind: "unsupported", message: "gesture" } })).toBe("unsupported_capability")

    // 3. Permission denied -> environment_failure
    expect(classifyFailure("denied", emptySignals(), undefined, { ok: false, failure: { kind: "denied", message: "path outside" } })).toBe("environment_failure")

    // 4. Server 500 in network errors -> application_defect
    const serverErrSig = { ...emptySignals(), networkErrors: ["POST /api/orders -> 500 Internal Server Error"] }
    expect(classifyFailure("http error", serverErrSig)).toBe("application_defect")

    // 5. Model planning error -> agent_planning_error
    expect(classifyFailure("planning failed: invalid discriminator value", emptySignals())).toBe("agent_planning_error")

    // 6. Test selector error -> test_defect
    expect(classifyFailure("target container not found: role=form", emptySignals())).toBe("test_defect")
  })

  it("investigates a failing step, reproduces the defect, and generates a regression test", async () => {
    const driver = new FakeDriver(
      {
        checkout: { title: "Checkout", buttons: ["Pay Now"] },
      },
      {},
      "checkout",
    )

    const originalCase = TestCase.parse({
      key: "CASE-PAY-1",
      title: "Submit payment",
      platforms: ["web"],
      setup: { launch: false },
      steps: [
        { action: "Wait for page settle", do: { type: "wait", ms: 50 } },
        {
          action: "Tap Pay Now",
          do: { type: "tap", target: { role: "button", name: "Pay Now" } },
          expect: [{ kind: "textContains", text: "Order Confirmed" }], // Not on fake checkout screen -> will fail!
        },
      ],
    })

    const failedStep: StepReport = {
      index: 1,
      description: "Tap Pay Now",
      status: "failed",
      error: "text 'Order Confirmed' not on screen",
      assertions: [
        {
          assertion: { kind: "textContains", text: "Order Confirmed" },
          status: "fail",
          detail: "text 'Order Confirmed' not on screen",
          by: "deterministic",
        },
      ],
      approvals: [],
      attempts: 1,
      recoveries: [],
      startedAt: new Date().toISOString(),
    }

    const report = await investigateDefect({
      driver,
      appId: "shop",
      originalCase,
      failedStepIndex: 1,
      failedStep,
      signals: emptySignals(),
      maxReproductionAttempts: 2,
      allowDestructive: true,
    })

    expect(report.category).toBe("application_defect")
    expect(report.confidence).toBe("confirmed")
    expect(report.successfulReproductions).toBe(2)
    expect(report.reproductionAttempts).toBe(2)

    // Step minimization: the wait step was excluded from reproductionSteps!
    expect(report.reproductionSteps.length).toBe(1)
    expect(report.reproductionSteps[0]).toContain("Tap Pay Now")

    // Standalone regression test case created
    expect(report.regressionCase).toBeDefined()
    expect(report.regressionCase?.tags).toContain("regression")
    expect(report.regressionCase?.steps.length).toBe(1)
  })

  it("refuses to execute destructive steps during defect replay without explicit allowDestructive authorization", async () => {
    const driver = new FakeDriver(
      {
        checkout: { title: "Checkout", buttons: ["Pay Now"] },
      },
      {},
      "checkout",
    )

    const originalCase = TestCase.parse({
      key: "CASE-PAY-2",
      title: "Submit payment",
      platforms: ["web"],
      setup: { launch: false },
      steps: [
        {
          action: "Tap Pay Now",
          do: { type: "tap", target: { role: "button", name: "Pay Now" } },
          expect: [{ kind: "textContains", text: "Order Confirmed" }],
        },
      ],
    })

    const failedStep: StepReport = {
      index: 0,
      description: "Tap Pay Now",
      status: "failed",
      error: "text 'Order Confirmed' not on screen",
      assertions: [
        {
          assertion: { kind: "textContains", text: "Order Confirmed" },
          status: "fail",
          detail: "text 'Order Confirmed' not on screen",
          by: "deterministic",
        },
      ],
      approvals: [],
      attempts: 1,
      recoveries: [],
      startedAt: new Date().toISOString(),
    }

    // Notice: allowDestructive is omitted (defaults to false)
    const report = await investigateDefect({
      driver,
      appId: "shop",
      originalCase,
      failedStepIndex: 0,
      failedStep,
      signals: emptySignals(),
      maxReproductionAttempts: 1,
    })

    // Without allowDestructive: true, unattended replay of a destructive action is blocked by policy
    expect(report.successfulReproductions).toBe(0)
    expect(report.confidence).toBe("unreproducible")
  })

  it("minimizes reproduction steps using delta-debugging to prune extraneous actions", async () => {
    // Driver with 3 screens: home -> catalog -> item
    // 'Dismiss Banner' on home is extraneous
    const driver = new FakeDriver(
      {
        home: { title: "Home", buttons: ["Dismiss Banner", "Browse Catalog"] },
        catalog: { title: "Catalog", buttons: ["View Item"] },
        item: { title: "Item Detail", buttons: ["Add to Cart"] },
      },
      {
        "home:Browse Catalog": "catalog",
        "catalog:View Item": "item",
      },
      "home",
    )

    const complexCase = TestCase.parse({
      key: "CASE-FLOW-1",
      title: "Add item to cart flow",
      platforms: ["web"],
      setup: { launch: false },
      steps: [
        {
          action: "Dismiss Banner",
          do: { type: "tap", target: { role: "button", name: "Dismiss Banner" } },
        },
        {
          action: "Browse Catalog",
          do: { type: "tap", target: { role: "button", name: "Browse Catalog" } },
        },
        {
          action: "View Item",
          do: { type: "tap", target: { role: "button", name: "View Item" } },
        },
        {
          action: "Add to Cart",
          do: { type: "tap", target: { role: "button", name: "Add to Cart" } },
          expect: [{ kind: "textContains", text: "Cart Total: $99.00" }], // Will fail because text is absent!
        },
      ],
    })

    const minimized = await minimizeReproductionSteps({
      driver,
      appId: "shop",
      originalCase: complexCase,
      steps: complexCase.steps,
      allowDestructive: true,
      maxMinimizationRounds: 5,
    })

    // The extraneous 'Dismiss Banner' step should be pruned,
    // while 'Browse Catalog' and 'View Item' are required to reach 'Add to Cart'!
    expect(minimized.length).toBe(3)
    expect(minimized.map(s => s.action)).toEqual(["Browse Catalog", "View Item", "Add to Cart"])
  })
})
