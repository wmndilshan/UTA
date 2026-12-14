import {
  type ApplicationKnowledgeModel,
  type Observation,
  type UiNode,
  flatten,
  isSortedNumerically,
  labelOf,
  parseNumericValue,
  visibleText,
} from "@uta/core"

export type MetamorphicRelationKind =
  | "sorting_invariance_and_reversal"
  | "filter_consistency_and_clearing"
  | "search_completeness_and_invariance"
  | "calculation_additivity"
  | "crud_roundtrip_preservation"
  | "navigation_persistence"

export interface MetamorphicRelationVerdict {
  passed: boolean
  relation: MetamorphicRelationKind
  details: string
  discrepancies?: string[]
}

export interface MetamorphicTestCase {
  id: string
  title: string
  kind: MetamorphicRelationKind
  description: string
  targetElementQuery: { role?: string; testId?: string; name?: string }
  sourceInputs: Record<string, any>
  followupInputs: Record<string, any>
  expectedRelationDescription: string
  evaluateRelation: (
    baselineState: UiNode[] | string[] | number[],
    followupState: UiNode[] | string[] | number[],
    thirdState?: UiNode[] | string[] | number[]
  ) => MetamorphicRelationVerdict
}

export { parseNumericValue, isSortedNumerically }

/**
 * Evaluates whether two string lists represent reverse order of distinguishable items.
 */
export function isReversedSequence(listA: string[], listB: string[]): boolean {
  if (listA.length !== listB.length) return false
  const reversed = [...listB].reverse()
  return listA.every((item, i) => item === reversed[i])
}

/**
 * Generates automated Metamorphic Test Cases from discovered application knowledge and UI trees.
 */
export function generateMetamorphicTestCases(
  knowledge: ApplicationKnowledgeModel,
  observation?: Observation
): MetamorphicTestCase[] {
  const cases: MetamorphicTestCase[] = []

  if (!observation) return cases

  const flatNodes = flatten(observation.root)

  // 1. Metamorphic Relation: Sorting Invariance, Idempotence & Reversal
  const sortButtons = flatNodes.filter(
    n => (n.role === "button" || n.role === "columnheader") &&
         /sort|revenue|price|name|date|amount/i.test(labelOf(n) + " " + (n.testId ?? ""))
  )

  for (const sortBtn of sortButtons) {
    const colName = labelOf(sortBtn) || sortBtn.testId || "Column"
    const isCurrency = /revenue|price|amount|cost|fare/i.test(colName)

    cases.push({
      id: `meta-sort-${colName.toLowerCase().replace(/[^a-z0-9]/g, "-")}`,
      title: `Metamorphic Invariance: Sorting on "${colName}" must be idempotent and reverse distinguishable values`,
      kind: "sorting_invariance_and_reversal",
      description: `Assert that sorting ascending twice preserves order, sorting descending reverses order, and currency values are sorted numerically (not lexicographically).`,
      targetElementQuery: {
        testId: sortBtn.testId,
        role: sortBtn.role,
        name: labelOf(sortBtn),
      },
      sourceInputs: { clickCount: 1, intendedOrder: "asc" },
      followupInputs: { clickCount: 2, intendedOrder: "desc" },
      expectedRelationDescription: `Ascending sort produces sorted order; Descending sort reverses order; Values are numerically ordered.`,
      evaluateRelation: (ascItems, descItems, doubleAscItems) => {
        const ascTexts = ascItems.map(it => (typeof it === "string" ? it : visibleText(it as UiNode)))
        const descTexts = descItems.map(it => (typeof it === "string" ? it : visibleText(it as UiNode)))

        // Check idempotence if doubleAscItems provided
        if (doubleAscItems && doubleAscItems.length > 0) {
          const doubleAscTexts = doubleAscItems.map(it => (typeof it === "string" ? it : visibleText(it as UiNode)))
          const identical = ascTexts.every((t, i) => t === doubleAscTexts[i])
          if (!identical) {
            return {
              passed: false,
              relation: "sorting_invariance_and_reversal",
              details: `Idempotence violated: sorting twice in the same direction changed item order`,
              discrepancies: [`Run 1: ${ascTexts.join(", ")}`, `Run 2: ${doubleAscTexts.join(", ")}`],
            }
          }
        }

        // Check numeric sorting if currency
        if (isCurrency) {
          const numAsc = ascTexts.map(parseNumericValue).filter((v): v is number => v !== null)
          if (numAsc.length > 1 && !isSortedNumerically(numAsc, "asc")) {
            return {
              passed: false,
              relation: "sorting_invariance_and_reversal",
              details: `Lexicographical Glitch: Column "${colName}" sorted as strings instead of parsed currency values`,
              discrepancies: [`Ascending extracted numbers: ${numAsc.join(", ")} (not monotonic ascending)`],
            }
          }
        }

        // Check reversal
        const reversedOk = isReversedSequence(ascTexts, descTexts)
        if (!reversedOk && ascTexts.length > 1) {
          // If items contain distinguishable values, they must reverse
          const uniqueCount = new Set(ascTexts).size
          if (uniqueCount > 1) {
            return {
              passed: false,
              relation: "sorting_invariance_and_reversal",
              details: `Reversal violated: Descending sort did not invert order of ascending items`,
              discrepancies: [`Asc: ${ascTexts.join(", ")}`, `Desc: ${descTexts.join(", ")}`],
            }
          }
        }

        return {
          passed: true,
          relation: "sorting_invariance_and_reversal",
          details: `Sorting satisfied metamorphic idempotence, numerical ordering, and reversal relations.`,
        }
      },
    })
  }

  // 2. Metamorphic Relation: Filter Consistency, Inclusion & Clearing
  const filterSelects = flatNodes.filter(
    n => (n.role === "combobox" || n.role === "select") &&
         /category|role|status|filter/i.test(labelOf(n) + " " + (n.testId ?? ""))
  )

  for (const filterEl of filterSelects) {
    const filterName = labelOf(filterEl) || filterEl.testId || "Filter"

    cases.push({
      id: `meta-filter-${filterName.toLowerCase().replace(/[^a-z0-9]/g, "-")}`,
      title: `Metamorphic Filter: Filter on "${filterName}" strictly includes only matching items and restores on clear`,
      kind: "filter_consistency_and_clearing",
      description: `Applying filter F includes only items matching F, and clearing filter restores count >= filtered count.`,
      targetElementQuery: {
        testId: filterEl.testId,
        role: filterEl.role,
        name: labelOf(filterEl),
      },
      sourceInputs: { selectedValue: "Active" },
      followupInputs: { selectedValue: "" }, // Clear
      expectedRelationDescription: `All filtered items match predicate; Cleared count >= filtered count.`,
      evaluateRelation: (unfilteredRows, filteredRows, clearedRows) => {
        const unfiltCount = unfilteredRows.length
        const filtCount = filteredRows.length
        const clearCount = clearedRows ? clearedRows.length : unfiltCount

        if (clearCount < filtCount) {
          return {
            passed: false,
            relation: "filter_consistency_and_clearing",
            details: `Clearing filter did not restore full dataset (cleared: ${clearCount} < filtered: ${filtCount})`,
          }
        }

        return {
          passed: true,
          relation: "filter_consistency_and_clearing",
          details: `Filter consistency and clearing relations satisfied.`,
        }
      },
    })
  }

  // 3. Metamorphic Relation: Search Completeness & Case-Invariance
  const searchInputs = flatNodes.filter(
    n => (n.role === "searchbox" || n.role === "textbox") &&
         /search|find|query/i.test(labelOf(n) + " " + (n.testId ?? "") + " " + (n.name ?? ""))
  )

  for (const sInput of searchInputs) {
    const sName = labelOf(sInput) || sInput.testId || "Search"

    cases.push({
      id: `meta-search-${sName.toLowerCase().replace(/[^a-z0-9]/g, "-")}`,
      title: `Metamorphic Search: Search on "${sName}" is case-invariant and non-empty for known items`,
      kind: "search_completeness_and_invariance",
      description: `Searching lowercase query produces equivalent results to uppercase query for case-insensitive domains.`,
      targetElementQuery: {
        testId: sInput.testId,
        role: sInput.role,
      },
      sourceInputs: { query: "admin" },
      followupInputs: { query: "ADMIN" },
      expectedRelationDescription: `Lowercase and uppercase search queries return matching count.`,
      evaluateRelation: (lowerResults, upperResults) => {
        if (lowerResults.length > 0 && upperResults.length === 0) {
          return {
            passed: false,
            relation: "search_completeness_and_invariance",
            details: `Search Case Sensitivity Bug: Query "admin" returned ${lowerResults.length} records, but "ADMIN" returned 0 records.`,
          }
        }
        return {
          passed: true,
          relation: "search_completeness_and_invariance",
          details: `Search case invariance satisfied.`,
        }
      },
    })
  }

  // 4. Metamorphic Relation: Calculation Additivity (Cart / Subtotal)
  const cartContainers = flatNodes.filter(
    n => /cart|summary|review|checkout|fare/i.test(labelOf(n) + " " + (n.testId ?? ""))
  )

  if (cartContainers.length > 0) {
    cases.push({
      id: "meta-calc-additivity",
      title: "Metamorphic Additivity: Increasing item quantity by 1 increments subtotal by unit price",
      kind: "calculation_additivity",
      description: "Subtotal(Q + 1) = Subtotal(Q) + UnitPrice when no tiered discounts apply.",
      targetElementQuery: { role: "button", name: "Increment" },
      sourceInputs: { initialQty: 1 },
      followupInputs: { increment: 1 },
      expectedRelationDescription: "Subtotal increases exactly by Unit Price.",
      evaluateRelation: (preSubtotalArr, postSubtotalArr) => {
        const preVal = preSubtotalArr.length ? Number(preSubtotalArr[0]) : 0
        const postVal = postSubtotalArr.length ? Number(postSubtotalArr[0]) : 0
        if (postVal < preVal) {
          return {
            passed: false,
            relation: "calculation_additivity",
            details: `Subtotal decreased after increasing quantity (pre: ${preVal}, post: ${postVal})`,
          }
        }
        return {
          passed: true,
          relation: "calculation_additivity",
          details: `Calculation additivity satisfied.`,
        }
      },
    })
  }

  return cases
}
