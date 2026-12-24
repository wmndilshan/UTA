import { describe, expect, it } from "vitest"
import {
  DataLifecycleTracker,
  generateBusinessWorkflows,
  TestDataGenerator,
  type FeatureDiscoveryResult,
} from "../src"
import type { UiNode } from "@uta/core"

describe("Milestone C & D: Autonomous Business Workflow & Data Management", () => {
  it("generates comprehensive CRUD, search, sorting, and negative test cases", () => {
    const mockDiscovery: FeatureDiscoveryResult = {
      features: [
        {
          id: "feat-crud",
          name: "Product Catalog CRUD",
          category: "crud",
          screen: "Inventory",
          confidence: 0.95,
          verified: true,
          provenance: "observed",
          elementIds: ["f1", "f2"],
          description: "CRUD operations on inventory",
        },
        {
          id: "feat-search",
          name: "Product Search & Filter",
          category: "search_filter",
          screen: "Inventory",
          confidence: 0.9,
          verified: true,
          provenance: "observed",
          elementIds: ["s1"],
          description: "Search catalog",
        },
        {
          id: "feat-table",
          name: "Catalog Table",
          category: "tables",
          screen: "Inventory",
          confidence: 0.9,
          verified: true,
          provenance: "observed",
          elementIds: ["t1"],
          description: "Inventory table",
        },
        {
          id: "feat-auth",
          name: "Session Auth",
          category: "auth",
          screen: "Inventory",
          confidence: 0.85,
          verified: true,
          provenance: "observed",
          elementIds: ["a1"],
          description: "User session",
        },
      ],
      objectives: [],
      coverage: {
        totalFeatures: 4,
        featuresByCategory: {
          auth: 1,
          crud: 1,
          search_filter: 1,
          pagination: 0,
          forms: 0,
          tables: 1,
          dialogs: 0,
          settings: 0,
          file_transfer: 0,
          navigation: 0,
        },
        objectivesByCategory: {
          positive: 0,
          negative: 0,
          boundary: 0,
          state_transition: 0,
          recovery: 0,
        },
      },
    }

    const suite = generateBusinessWorkflows(mockDiscovery, {
      platform: "web",
      appId: "enterprise-inventory",
      disposableEnv: true,
    })

    // Verify CRUD suite generated
    expect(suite.crudCases.length).toBeGreaterThanOrEqual(3)
    const createCase = suite.crudCases.find(c => c.key === "CRUD-01-CREATE-VERIFY")
    expect(createCase).toBeDefined()
    expect(createCase?.tags).toContain("crud")
    expect(createCase?.tags).toContain("persistence")
    // Assert create case contains recordPersisted assertion
    const submitStep = createCase?.steps[createCase.steps.length - 1]
    expect(submitStep?.expect?.some(e => e.kind === "recordPersisted")).toBe(true)

    // Verify Search and Filter suite
    expect(suite.searchFilterCases.length).toBeGreaterThanOrEqual(2)
    const searchCase = suite.searchFilterCases.find(c => c.key === "SEARCH-01-KEYWORD")
    expect(searchCase).toBeDefined()
    expect(searchCase?.steps[0]?.expect?.some(e => e.kind === "searchCompleteness")).toBe(true)

    // Verify Sorting suite
    expect(suite.sortingCases.length).toBeGreaterThanOrEqual(1)
    const sortCase = suite.sortingCases.find(c => c.key === "SORT-01-NUMERIC-PRICE")
    expect(sortCase).toBeDefined()
    expect(sortCase?.steps[0]?.expect?.some(e => e.kind === "tableSorted")).toBe(true)

    // Verify Auth suite: the rejected sign-in is generated; a valid one needs credentials that
    // were supplied, so without them no case may claim a successful login.
    expect(suite.authCases.map(c => c.key)).toEqual(["AUTH-02-INVALID-PASSWORD"])
    expect(suite.authCases[0]!.steps.every(step => (step.expect ?? []).every(e => e.kind !== "textContains" || e.text === "Invalid"))).toBe(true)

    // Verify Negative validation suite
    expect(suite.negativeCases.length).toBeGreaterThanOrEqual(2)
    const negCase = suite.negativeCases.find(c => c.key === "NEG-02-NUMERIC-BOUNDARY-REJECTION")
    expect(negCase).toBeDefined()
  })

  it("generates constraint-aware dependent test data", () => {
    const dataGen = new TestDataGenerator(999)

    // Dependent password matching
    const pwd = dataGen.password("valid_strong")
    expect(dataGen.confirmPassword(pwd, true)).toBe(pwd)
    expect(dataGen.confirmPassword(pwd, false)).not.toBe(pwd)

    // Dependent date range (return after departure)
    const depDate = "2026-11-20"
    const retAfter = dataGen.dateRange(depDate, "after", 7)
    expect(new Date(retAfter).getTime()).toBeGreaterThan(new Date(depDate).getTime())

    const retBefore = dataGen.dateRange(depDate, "before", 3)
    expect(new Date(retBefore).getTime()).toBeLessThan(new Date(depDate).getTime())

    // Dependent categories
    const elec = dataGen.dependentCategory("electronics")
    expect(elec.valid).toBe("Laptops")
    expect(elec.invalid).toBe("Fresh Apples")

    // Price quantity total consistency
    const calc = dataGen.priceQuantityTotal(19.99, 3)
    expect(calc.total).toBe(59.97)
    expect(calc.formattedTotal).toBe("$59.97")
  })

  it("does not generate login workflows from a logout-only live screen", () => {
    const authOnlyDiscovery: FeatureDiscoveryResult = {
      features: [{
        id: "feat-auth-session",
        name: "User session",
        category: "auth",
        screen: "Inventory",
        confidence: 0.9,
        verified: true,
        provenance: "observed",
        elementIds: ["logout"],
        description: "Existing authenticated session with sign-out control",
      }],
      objectives: [],
      coverage: {
        totalFeatures: 1,
        featuresByCategory: { auth: 1, crud: 0, search_filter: 0, pagination: 0, forms: 0, tables: 0, dialogs: 0, settings: 0, file_transfer: 0, navigation: 0 },
        objectivesByCategory: { positive: 0, negative: 0, boundary: 0, state_transition: 0, recovery: 0 },
      },
    }
    const root: UiNode = {
      id: "root", role: "document", enabled: true, children: [
        { id: "logout", role: "button", name: "Sign out", enabled: true, children: [] },
      ],
    }
    const suite = generateBusinessWorkflows(authOnlyDiscovery, { platform: "web", rootNode: root })
    expect(suite.authCases).toHaveLength(0)
  })

  it("generates login workflows only when identity, password, and submit evidence coexist", () => {
    const discovery: FeatureDiscoveryResult = {
      features: [{ id: "auth", name: "Authentication", category: "auth", screen: "Login", confidence: 1, verified: true, provenance: "observed", elementIds: [], description: "Login" }],
      objectives: [],
      coverage: {
        totalFeatures: 1,
        featuresByCategory: { auth: 1, crud: 0, search_filter: 0, pagination: 0, forms: 0, tables: 0, dialogs: 0, settings: 0, file_transfer: 0, navigation: 0 },
        objectivesByCategory: { positive: 0, negative: 0, boundary: 0, state_transition: 0, recovery: 0 },
      },
    }
    const root: UiNode = {
      id: "root", role: "document", enabled: true, children: [
        { id: "email", role: "textbox", name: "Email", enabled: true, children: [] },
        { id: "password", role: "textbox", name: "Password", nativeClass: "password", enabled: true, children: [] },
        { id: "submit", role: "button", name: "Sign in", enabled: true, children: [] },
      ],
    }
    const suite = generateBusinessWorkflows(discovery, { platform: "web", rootNode: root })
    // Only the rejected sign-in: nothing supplied can log in, so nothing may claim to.
    expect(suite.authCases.map(c => c.key)).toEqual(["AUTH-02-INVALID-PASSWORD"])

    const supplied = generateBusinessWorkflows(discovery, {
      platform: "web",
      rootNode: root,
      credentials: { username: "qa@example.test", password: "qa-only-password", successText: "Signed in" },
    })
    expect(supplied.authCases.map(c => c.key)).toEqual(["AUTH-01-VALID-LOGIN", "AUTH-02-INVALID-PASSWORD"])
    const valid = supplied.authCases[0]!
    expect(valid.steps.map(step => (step.do as { text?: string }).text)).toEqual(["qa@example.test", "qa-only-password", undefined])
    expect(valid.steps[2]!.expect).toEqual(expect.arrayContaining([expect.objectContaining({ kind: "textContains", text: "Signed in" })]))
  })

  it("manages test data lifecycle and tracks pending cleanup", () => {
    const tracker = new DataLifecycleTracker()

    const rec1 = tracker.recordCreated("product", "SKU-100", { name: "Test Keyboard", price: "45.00" }, true)
    expect(rec1.status).toBe("created")
    expect(rec1.cleanable).toBe(true)

    const rec2 = tracker.recordCreated("user", "USR-200", { email: "temp@example.com" }, false)
    expect(tracker.getRecords().length).toBe(2)

    // Update
    tracker.recordUpdated(rec1.id, { price: "49.99" })
    expect(tracker.getRecords("product")[0]?.values.price).toBe("49.99")
    expect(tracker.getRecords("product")[0]?.status).toBe("updated")

    // Pending cleanup
    expect(tracker.getPendingCleanup().length).toBe(1)
    expect(tracker.getPendingCleanup()[0]?.id).toBe(rec1.id)

    // Delete
    tracker.recordDeleted(rec1.id)
    expect(tracker.getPendingCleanup().length).toBe(0)
  })
})
