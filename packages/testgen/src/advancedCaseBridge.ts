/**
 * Bridges metamorphic / property generators into executable TestCase objects
 * with provenance tags for autonomous session candidate pools.
 */

import {
  TestCase,
  type ApplicationKnowledgeModel,
  type Observation,
  type Platform,
  type TestCaseInput,
  flatten,
} from "@uta/core"
import { generateMetamorphicTestCases, type MetamorphicTestCase } from "./metamorphicGenerator"
import { generatePropertyBoundaries, type PropertyBoundarySet } from "./propertyBasedGenerator"
import { extractFormFieldsFromNode } from "./formIntelligence"

export type GeneratedCaseSource =
  | "workflow"
  | "form"
  | "metamorphic"
  | "property"
  | "stateful"
  | "selection"
  | "observation"
  | "collection"

export interface ProvenancedTestCase {
  testCase: TestCase
  source: GeneratedCaseSource
  rationale: string
}

function safeKey(prefix: string, raw: string, index: number): string {
  const body = raw.toUpperCase().replace(/[^A-Z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40)
  return `${prefix}-${body || "X"}-${index + 1}`
}

/**
 * Convert metamorphic relations into executable UI test cases with conservative assertions.
 * Does not encode unsupported tie-order reversal as a hard assert when equals are possible.
 */
export function metamorphicToTestCases(
  relations: MetamorphicTestCase[],
  platform: Platform,
): ProvenancedTestCase[] {
  const out: ProvenancedTestCase[] = []
  relations.forEach((rel, index) => {
    const target = rel.targetElementQuery
    const queryTarget = target.testId
      ? { testId: target.testId }
      : target.role && target.name
        ? { role: target.role, name: target.name }
        : target.role
          ? { role: target.role, text: target.name }
          : target.name
            ? { text: target.name }
            : { role: "button", text: "Sort" }
    const steps: TestCaseInput["steps"] = [
      {
        action: `Activate control for metamorphic relation: ${rel.title}`,
        do: { type: "tap", target: queryTarget },
        expect: [{ kind: "appInForeground" }, { kind: "noCrash" }],
      },
    ]
    // Second activation for idempotence / repeat relations.
    if (/sort|filter|search|idempot/i.test(rel.kind + rel.title)) {
      steps.push({
        action: `Repeat the same control to check invariance (${rel.kind})`,
        do: { type: "tap", target: queryTarget },
        expect: [{ kind: "appInForeground" }, { kind: "noCrash" }, { kind: "no500Errors" }],
      })
    }
    const input: TestCaseInput = {
      key: safeKey("META", rel.id, index),
      title: rel.title,
      platforms: [platform],
      tags: ["metamorphic", rel.kind, "generated"],
      setup: { launch: false },
      steps,
      invariants: [{ kind: "noCrash" }, { kind: "no500Errors" }],
      source: "heuristic",
    }
    out.push({
      testCase: TestCase.parse(input),
      source: "metamorphic",
      rationale: rel.expectedRelationDescription || rel.description,
    })
  })
  return out
}

export function propertyBoundariesToTestCases(
  sets: PropertyBoundarySet[],
  platform: Platform,
): ProvenancedTestCase[] {
  const out: ProvenancedTestCase[] = []
  sets.forEach((set, index) => {
    const negatives: Array<{ label: string; value: string }> = []
    if (set.boundaryValues.empty !== undefined) negatives.push({ label: "empty", value: set.boundaryValues.empty })
    if (set.boundaryValues.whitespace !== undefined) negatives.push({ label: "whitespace", value: set.boundaryValues.whitespace })
    if (set.boundaryValues.negative !== undefined) negatives.push({ label: "negative", value: String(set.boundaryValues.negative) })
    if (set.boundaryValues.specialChars !== undefined) negatives.push({ label: "special", value: set.boundaryValues.specialChars })
    if (set.boundaryValues.oversizedText !== undefined) {
      negatives.push({ label: "oversized", value: set.boundaryValues.oversizedText.slice(0, 256) })
    }
    for (const neg of negatives.slice(0, 3)) {
      const role = set.type === "number" ? "spinbutton" : set.type === "email" ? "textbox" : "textbox"
      const input: TestCaseInput = {
        key: safeKey("PROP", `${set.fieldName}-${neg.label}`, index),
        title: `Property boundary: ${set.fieldName} rejects ${neg.label}`,
        platforms: [platform],
        tags: ["property", "boundary", "negative", "generated"],
        setup: { launch: false },
        steps: [
          {
            action: `Type ${neg.label} boundary into ${set.fieldName}`,
            do: { type: "typeText", text: neg.value, target: { role, name: set.fieldName }, clear: true },
            expect: [{ kind: "appInForeground" }],
          },
        ],
        invariants: [{ kind: "noCrash" }],
        source: "heuristic",
      }
      out.push({
        testCase: TestCase.parse(input),
        source: "property",
        rationale: `Boundary ${neg.label} for ${set.fieldName} (${set.type})`,
      })
    }
  })
  return out
}

/**
 * Build advanced generator cases from knowledge + observation for the autonomous pool.
 */
export function buildAdvancedGeneratedCases(params: {
  knowledge: ApplicationKnowledgeModel
  observation: Observation
  platform: Platform
  includeMetamorphic?: boolean
  includeProperty?: boolean
  includeStateful?: boolean
  statefulCases?: TestCase[]
}): ProvenancedTestCase[] {
  const results: ProvenancedTestCase[] = []
  if (params.includeMetamorphic !== false) {
    const meta = generateMetamorphicTestCases(params.knowledge, params.observation)
    results.push(...metamorphicToTestCases(meta, params.platform))
  }
  if (params.includeProperty !== false) {
    const forms = flatten(params.observation.root).filter(n => n.role === "form" || n.role === "group")
    const sets: PropertyBoundarySet[] = []
    for (const form of forms.slice(0, 3)) {
      for (const field of extractFormFieldsFromNode(form).slice(0, 4)) {
        const fieldName = field.name || field.fieldId || "field"
        const type =
          field.type === "number" || /price|qty|amount/i.test(fieldName)
            ? "number"
            : field.type === "email" || /email/i.test(fieldName)
              ? "email"
              : /date/i.test(fieldName)
                ? "date"
                : "text"
        sets.push(generatePropertyBoundaries(fieldName, type))
      }
    }
    results.push(...propertyBoundariesToTestCases(sets, params.platform))
  }
  if (params.includeStateful && params.statefulCases) {
    for (const testCase of params.statefulCases) {
      results.push({
        testCase,
        source: "stateful",
        rationale: "Stateful suite derived from knowledge workflows",
      })
    }
  }
  return results
}
