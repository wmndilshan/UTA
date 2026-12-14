import { describe, expect, it } from "vitest"
import {
  type ApplicationKnowledgeModel,
  type Observation,
  type UiNode,
  emptySignals,
} from "@uta/core"
import {
  generateMetamorphicTestCases,
  generatePropertyBoundaries,
  isReversedSequence,
  isSortedNumerically,
  parseNumericValue,
  shrinkFailingInput,
} from "../src"

describe("Milestone D: Metamorphic and Property-Based Testing Engine", () => {
  it("generates boundary partitions for numeric, date, email, and text inputs", () => {
    const numBounds = generatePropertyBoundaries("price", "number")
    expect(numBounds.type).toBe("number")
    expect(numBounds.boundaryValues.negative).toBeLessThan(0)
    expect(numBounds.boundaryValues.zero).toBe(0)

    const dateBounds = generatePropertyBoundaries("departureDate", "date")
    expect(dateBounds.type).toBe("date")
    expect(dateBounds.boundaryValues.invertedDate).toBeDefined()
    expect(dateBounds.boundaryValues.invertedDate?.start).toBe("2026-12-20")
    expect(dateBounds.boundaryValues.invertedDate?.end).toBe("2026-12-10")

    const textBounds = generatePropertyBoundaries("productName", "text")
    expect(textBounds.boundaryValues.empty).toBe("")
    expect(textBounds.boundaryValues.oversizedText?.length).toBeGreaterThan(1000)
    expect(textBounds.boundaryValues.specialChars).toContain("<script>")
  })

  it("shrinks failing inputs to minimal reproducible values", () => {
    // Failing predicate: string length must be >= 5
    const predicate = (s: any) => typeof s === "string" && s.length >= 5
    const largeFailing = "A".repeat(500)
    const shrunk = shrinkFailingInput(largeFailing, predicate)
    expect(shrunk.length).toBe(5)
    expect(predicate(shrunk)).toBe(true)

    // Negative number predicate
    const negPredicate = (n: any) => typeof n === "number" && n < 0
    const shrunkNeg = shrinkFailingInput(-99999.5, negPredicate)
    expect(shrunkNeg).toBe(-1)
  })

  it("detects lexicographical sorting glitches on currency values", () => {
    // Lexicographical sorting bug: "$1,000" < "$150" < "$2,500" < "$50"
    const buggedCurrencyOrder = ["$1,000.00", "$150.00", "$2,500.00", "$50.00"]
    const numericValues = buggedCurrencyOrder.map(parseNumericValue).filter((v): v is number => v !== null)

    // 1000, 150, 2500, 50 is NOT monotonically sorted
    expect(isSortedNumerically(numericValues, "asc")).toBe(false)

    // True numeric order
    const correctCurrencyOrder = ["$50.00", "$150.00", "$1,000.00", "$2,500.00"]
    const correctNums = correctCurrencyOrder.map(parseNumericValue).filter((v): v is number => v !== null)
    expect(isSortedNumerically(correctNums, "asc")).toBe(true)
  })

  it("evaluates metamorphic relations from observation tree", () => {
    const mockObs: Observation = {
      snapshotId: "snap-1",
      platform: "web",
      capturedAt: new Date().toISOString(),
      app: { appId: "inventory-app", foreground: true, title: "Catalog", location: "/catalog" },
      nodeCount: 10,
      signature: "sig-1",
      root: {
        id: "root",
        role: "document",
        enabled: true,
        children: [
          {
            id: "toolbar",
            role: "toolbar",
            enabled: true,
            children: [
              { id: "search-box", role: "searchbox", name: "Search items", testId: "search-input", enabled: true, children: [] },
              { id: "filter-cat", role: "combobox", name: "Category Filter", testId: "cat-filter", enabled: true, children: [] },
            ],
          },
          {
            id: "tbl",
            role: "table",
            enabled: true,
            children: [
              {
                id: "hdr-row",
                role: "row",
                enabled: true,
                children: [
                  { id: "th-price", role: "columnheader", name: "Sort by Price", testId: "sort-price", enabled: true, children: [] },
                ],
              },
            ],
          },
        ],
      },
      signals: emptySignals(),
      truncated: false,
    }

    const mockKnowledge: ApplicationKnowledgeModel = {
      appId: "inventory-app",
      platform: "web",
      screens: [{ name: "Catalog", provenance: "observed" }],
      elements: [],
      forms: [],
      transitions: [],
      workflows: [],
      entities: [],
      relationships: [],
      preconditions: [],
      stateModels: [],
      roles: [],
      invariants: [],
      version: "1.0.0",
    }

    const testCases = generateMetamorphicTestCases(mockKnowledge, mockObs)
    expect(testCases.length).toBeGreaterThanOrEqual(3)

    // 1. Sorting case
    const sortCase = testCases.find(c => c.kind === "sorting_invariance_and_reversal")
    expect(sortCase).toBeDefined()

    // Test passing sorting case
    const passVerdict = sortCase!.evaluateRelation(
      ["$10.00", "$20.00", "$30.00"],
      ["$30.00", "$20.00", "$10.00"],
      ["$10.00", "$20.00", "$30.00"] // double sort asc
    )
    expect(passVerdict.passed).toBe(true)

    // Test failing sorting case (lexicographical glitch)
    const failVerdict = sortCase!.evaluateRelation(
      ["$1,000.00", "$150.00", "$50.00"],
      ["$50.00", "$150.00", "$1,000.00"]
    )
    expect(failVerdict.passed).toBe(false)
    expect(failVerdict.details).toContain("Lexicographical Glitch")

    // 2. Search case
    const searchCase = testCases.find(c => c.kind === "search_completeness_and_invariance")
    expect(searchCase).toBeDefined()
    const searchVerdict = searchCase!.evaluateRelation(["Alice"], []) // "admin" returned 1, "ADMIN" returned 0
    expect(searchVerdict.passed).toBe(false)
    expect(searchVerdict.details).toContain("Case Sensitivity")
  })
})
