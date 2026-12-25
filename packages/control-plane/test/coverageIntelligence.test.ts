import { describe, expect, it } from "vitest"
import { calculateFunctionalCoverage } from "../src/autonomy/coverageIntelligence"
import { TestCase } from "@uta/core"

describe("Milestone I: Multi-Dimensional Functional Coverage Intelligence", () => {
  const discoveredFeatures = [
    { id: "feat-auth-login", name: "User Authentication Login", category: "auth" },
    { id: "feat-crud-product", name: "Product Catalog Management", category: "crud" },
    { id: "feat-checkout", name: "Shopping Cart Checkout", category: "business" },
    { id: "feat-export", name: "CSV Audit Log Export", category: "reporting" },
    { id: "feat-settings", name: "Profile Security Settings", category: "settings" },
  ]

  const executedCases = [
    TestCase.parse({
      key: "CASE-AUTH-01",
      title: "User Authentication Login positive path",
      tags: ["feat-auth-login"],
      steps: [{ action: "Login" }],
    }),
    TestCase.parse({
      key: "CASE-CRUD-02",
      title: "Product Catalog Management create product",
      tags: ["feat-crud-product"],
      steps: [{ action: "Create Product" }],
    }),
    TestCase.parse({
      key: "CASE-CHECKOUT-03",
      title: "Shopping Cart Checkout process order",
      tags: ["feat-checkout"],
      steps: [{ action: "Checkout" }],
    }),
  ]

  it("calculates accurate feature coverage percentage and workflow rates", () => {
    const caseOutcomes = [
      { key: "CASE-AUTH-01", status: "pass" as const },
      { key: "CASE-CRUD-02", status: "pass" as const },
      { key: "CASE-CHECKOUT-03", status: "fail" as const },
    ]

    const report = calculateFunctionalCoverage({
      discoveredFeatures,
      executedCases,
      caseOutcomes,
      budgetExhausted: false,
    })

    // 3 of 5 features tested = 60.0%
    expect(report.summary.featureCoveragePercent).toBe(60.0)
    expect(report.features.discoveredCount).toBe(5)
    expect(report.features.testedCount).toBe(3)
    expect(report.features.untestedCount).toBe(2)

    // 2 of 3 workflows completed = 66.7%
    expect(report.summary.workflowCompletionRate).toBe(66.7)
    expect(report.workflows.completedWorkflows).toBe(2)
    expect(report.workflows.failedWorkflows).toBe(1)
  })

  it("identifies coverage gaps and unreachable features with diagnostic reasons", () => {
    const caseOutcomes = [
      { key: "CASE-AUTH-01", status: "pass" as const },
    ]

    const report = calculateFunctionalCoverage({
      discoveredFeatures,
      executedCases: [executedCases[0]!],
      caseOutcomes,
      budgetExhausted: true,
    })

    expect(report.coverageGaps.unreachedFeatures.length).toBe(4)
    expect(report.coverageGaps.budgetExhaustedFeatures.length).toBe(4)
    expect(report.coverageGaps.unreachedFeatures[0]?.reason).toContain("budget exhausted")
  })

  it("calculates risk-weighted coverage giving critical security/payment flows higher weight", () => {
    // Only test non-critical features
    const nonCriticalCase = TestCase.parse({
      key: "CASE-EXPORT",
      title: "CSV Audit Log Export test",
      tags: ["feat-export"],
      steps: [{ action: "Export" }],
    })

    const report = calculateFunctionalCoverage({
      discoveredFeatures,
      executedCases: [nonCriticalCase],
      caseOutcomes: [{ key: "CASE-EXPORT", status: "pass" }],
    })

    // Raw feature coverage is 1/5 = 20%, but risk weighted should be lower because critical auth & checkout are untested!
    expect(report.summary.featureCoveragePercent).toBe(20.0)
    expect(report.summary.riskWeightedCoveragePercent).toBeLessThan(15.0)
  })
})

