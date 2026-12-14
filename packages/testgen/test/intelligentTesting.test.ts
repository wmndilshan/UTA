import { describe, expect, it } from "vitest"
import { emptySignals, TestCase, type Observation, type UiNode } from "@uta/core"
import type { ImpactReport } from "@uta/code-intel"
import {
  discoverFeatures,
  generateIntelligentFormSuite,
  scoreTestCase,
  selectRegressionTests,
  TestDataGenerator,
} from "../src"

describe("Milestone A: Feature Discovery & Objective Generation", () => {
  const sampleObs: Observation = {
    snapshotId: "snap-disc",
    platform: "web",
    capturedAt: new Date().toISOString(),
    app: { appId: "https://shop.example.com", foreground: true, title: "Product Catalog" },
    nodeCount: 8,
    truncated: false,
    signature: "sig-catalog",
    signals: emptySignals(),
    root: {
      id: "root",
      role: "document",
      enabled: true,
      children: [
        { id: "s1", role: "searchbox", name: "Search products", enabled: true, bounds: { x: 10, y: 10, width: 200, height: 40 }, children: [] },
        { id: "btn-login", role: "button", name: "Sign In", enabled: true, bounds: { x: 250, y: 10, width: 100, height: 40 }, children: [] },
        {
          id: "tbl",
          role: "table",
          enabled: true,
          bounds: { x: 10, y: 80, width: 600, height: 300 },
          children: [
            { id: "r1", role: "row", text: "Product A", enabled: true, children: [] },
            { id: "r2", role: "row", text: "Product B", enabled: true, children: [] },
          ],
        },
        { id: "btn-next", role: "button", name: "Next Page", enabled: true, bounds: { x: 500, y: 400, width: 80, height: 30 }, children: [] },
        { id: "btn-add", role: "button", name: "Add New Product", enabled: true, bounds: { x: 10, y: 400, width: 150, height: 40 }, children: [] },
      ],
    },
  }

  it("discovers features across search, auth, tables, pagination, and crud", () => {
    const result = discoverFeatures(sampleObs)
    expect(result.coverage.totalFeatures).toBeGreaterThanOrEqual(4)

    const categories = result.features.map(f => f.category)
    expect(categories).toContain("search_filter")
    expect(categories).toContain("auth")
    expect(categories).toContain("tables")
    expect(categories).toContain("pagination")
    expect(categories).toContain("crud")
  })

  it("generates structured objectives across positive, negative, boundary, and recovery categories", () => {
    const result = discoverFeatures(sampleObs)
    expect(result.objectives.length).toBeGreaterThanOrEqual(8)

    const objCats = result.objectives.map(o => o.category)
    expect(objCats).toContain("positive")
    expect(objCats).toContain("negative")
    expect(objCats).toContain("boundary")
    expect(objCats).toContain("recovery")
  })
})

describe("Milestone B: Deterministic Test Data Generation", () => {
  it("generates deterministic and seed-repeatable test data", () => {
    const gen1 = new TestDataGenerator(999)
    const gen2 = new TestDataGenerator(999)

    expect(gen1.email("valid")).toBe(gen2.email("valid"))
    expect(gen1.number("valid_float")).toBe(gen2.number("valid_float"))
    expect(gen1.text("normal")).toBe(gen2.text("normal"))
  })

  it("generates specialized edge-case and boundary data types", () => {
    const gen = new TestDataGenerator(42)
    expect(gen.email("invalid_format")).not.toContain("@")
    expect(gen.email("missing_domain")).toMatch(/@$/)
    expect(gen.password("too_short").length).toBeLessThan(6)
    expect(gen.password("valid_strong")).toMatch(/[A-Z]/)
    expect(gen.text("max_length").length).toBe(500)
    expect(gen.text("html_injection")).toContain("<script>")
    expect(gen.text("sql_injection")).toContain("' OR '1'='1")
  })
})

describe("Milestone B: Form Intelligence and Quality Scoring", () => {
  const formNode: UiNode = {
    id: "user-form",
    role: "form",
    enabled: true,
    children: [
      { id: "f-name", testId: "input-name", role: "textbox", name: "Full Name *", nativeClass: "required", enabled: true, children: [] },
      { id: "f-email", testId: "input-email", role: "textbox", name: "Email Address", nativeClass: "email", enabled: true, children: [] },
      { id: "f-price", testId: "input-price", role: "textbox", name: "Price", nativeClass: "number", enabled: true, children: [] },
      { id: "f-submit", testId: "btn-submit", role: "button", name: "Save Record", enabled: true, children: [] },
    ],
  }

  it("generates positive, negative (missing required), and boundary test suites for discovered forms", () => {
    const suite = generateIntelligentFormSuite(formNode, { screenName: "UserProfile" })
    expect(suite.length).toBeGreaterThanOrEqual(3)

    const keys = suite.map(tc => tc.key)
    expect(keys.some(k => k.includes("valid-submission"))).toBe(true)
    expect(keys.some(k => k.includes("negative-missing-required"))).toBe(true)
    expect(keys.some(k => k.includes("boundary-inputs"))).toBe(true)

    // Verify negative test asserts fieldInvalid
    const negCase = suite.find(tc => tc.key.includes("negative-missing-required"))!
    const submitStep = negCase.steps[negCase.steps.length - 1]!
    expect(submitStep.expect?.[0]?.kind).toBe("fieldInvalid")
  })

  it("scores test cases accurately on assertion strength and relevance", () => {
    const suite = generateIntelligentFormSuite(formNode)
    const validCase = suite[0]!
    const score = scoreTestCase(validCase)

    expect(score.totalScore).toBeGreaterThanOrEqual(50)
    expect(score.verdict).toBeDefined()
    expect(score.assertionStrength).toBeGreaterThan(0)
  })
})

describe("Milestone I: Smart Regression Test Selection", () => {
  it("selects and ranks regression tests based on code impact analysis", () => {
    const impact: ImpactReport = {
      changedFiles: ["src/pages/LoginPage.tsx", "src/auth.ts"],
      impactedFiles: ["src/pages/LoginPage.tsx", "src/auth.ts", "src/App.tsx"],
      screens: [{ name: "LoginPage", kind: "view", file: "src/pages/LoginPage.tsx", platform: "web" }],
      routes: [{ path: "/login", component: "LoginPage", dynamic: false, file: "src/pages/LoginPage.tsx", platform: "web" }],
      traits: ["auth", "forms"],
      risk: "CRITICAL",
      reasons: ["auth: src/pages/LoginPage.tsx", "forms: src/pages/LoginPage.tsx"],
    }

    const testSuite = [
      TestCase.parse({
        key: "TC-AUTH-1",
        title: "User login with valid password",
        platforms: ["web"],
        tags: ["auth", "smoke"],
        setup: { launch: false },
        steps: [
          { action: "Navigate to /login", do: { type: "navigate", url: "/login" } },
          { action: "Submit credentials", do: { type: "tap", target: { testId: "login-submit" } } },
        ],
      }),
      TestCase.parse({
        key: "TC-AUTH-REG-2",
        title: "Fix for LoginPage session expiration defect",
        platforms: ["web"],
        tags: ["auth", "regression", "defect"],
        setup: { launch: false },
        steps: [
          { action: "Navigate to /login", do: { type: "navigate", url: "/login" } },
        ],
      }),
      TestCase.parse({
        key: "TC-ORDERS-3",
        title: "Refresh orders list",
        platforms: ["web"],
        tags: ["orders"],
        setup: { launch: false },
        steps: [
          { action: "Tap refresh", do: { type: "tap", target: { testId: "refresh-orders" } } },
        ],
      }),
      TestCase.parse({
        key: "TC-SETTINGS-4",
        title: "Toggle app dark mode",
        platforms: ["web"],
        tags: ["settings"],
        setup: { launch: false },
        steps: [
          { action: "Tap theme toggle", do: { type: "tap", target: { role: "button", name: "Theme" } } },
        ],
      }),
    ]

    const report = selectRegressionTests({
      impact,
      testCases: testSuite,
      minScoreThreshold: 20,
    })

    // Both auth cases must be selected because LoginPage is the changed screen and 'auth' is impacted
    expect(report.selected.length).toBe(2)
    // The regression case should be ranked #1 due to the regression safeguard score bonus
    expect(report.selected[0]!.testCase.key).toBe("TC-AUTH-REG-2")
    expect(report.selected[1]!.testCase.key).toBe("TC-AUTH-1")

    // Unselected cases should include the orders and settings tests
    expect(report.unselected.map(u => u.testCase.key)).toContain("TC-SETTINGS-4")
    expect(report.selectionRatio).toBe(0.5)

    // Bounded max selection
    const bounded = selectRegressionTests({
      impact,
      testCases: testSuite,
      minScoreThreshold: 20,
      maxSelected: 1,
    })
    expect(bounded.selected.length).toBe(1)
    expect(bounded.selected[0]!.testCase.key).toBe("TC-AUTH-REG-2")
  })
})

