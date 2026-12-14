import {
  Assertion,
  flatten,
  isInteractive,
  labelOf,
  TestCase,
  type FormRule,
  type KnowledgeForm,
  type TestCaseInput,
  type UiNode,
} from "@uta/core"
import { TestDataGenerator } from "./testDataGenerator"

export interface TestCaseQualityScore {
  caseKey: string
  totalScore: number // 0 to 100
  total?: number
  assertionStrength: number // 0 to 40
  relevanceScore: number // 0 to 30
  distinctCoverage: number // 0 to 20
  executionCostPenalty: number // 0 to -10
  verdict: "high_value" | "acceptable" | "low_value"
  summary: string
}

/**
 * Extracts form field definitions from a live UiNode container.
 */
export function extractFormFieldsFromNode(formContainer: UiNode): FormRule[] {
  const nodes = flatten(formContainer)
  const fields: FormRule[] = []

  for (const n of nodes) {
    if (
      n.role === "textbox" ||
      n.role === "combobox" ||
      n.role === "spinbutton" ||
      n.role === "checkbox" ||
      n.role === "radio"
    ) {
      const name = n.name || n.testId || n.id
      const lowerName = name.toLowerCase()
      const isRequired = n.required === true ||
        n.nativeClass?.includes("required") ||
        lowerName.includes("required") ||
        lowerName.includes("*")

      let fieldType = "text"
      if (n.nativeClass?.includes("email") || /email/i.test(lowerName)) fieldType = "email"
      else if (n.nativeClass?.includes("password") || /password/i.test(lowerName)) fieldType = "password"
      else if (n.role === "spinbutton" || n.nativeClass?.includes("number") || /price|amount|quantity/i.test(lowerName)) fieldType = "number"
      else if (n.role === "checkbox") fieldType = "checkbox"
      else if (n.role === "combobox") fieldType = "select"

      fields.push({
        fieldId: n.testId || n.id,
        name: n.name || n.testId || n.id,
        type: fieldType,
        required: isRequired,
        provenance: "observed",
      })
    }
  }

  return fields
}

export type FormInput =
  | KnowledgeForm
  | UiNode
  | {
      id?: string
      title?: string
      fields?: FormRule[]
      rules?: FormRule[]
      submitLabel?: string
      submitElementId?: string
      screen?: string
    }

/**
 * Generates an intelligent, constraint-aware test suite for a discovered form:
 * Positive valid, Negative missing required, Negative malformed, and Boundary tests.
 */
export function generateIntelligentFormSuite(
  form: FormInput,
  options: { screenName?: string; seed?: number } = {}
): TestCase[] {
  const seed = options.seed ?? 101
  const gen = new TestDataGenerator(seed)

  const screenName: string = options.screenName ?? (("screen" in form && typeof form.screen === "string") ? form.screen : "FormView")
  const fields: FormRule[] = "rules" in form
    ? form.rules
    : ("fields" in form
      ? (form as any).fields
      : extractFormFieldsFromNode(form as UiNode))
  const submitTarget = "submitElementId" in form && form.submitElementId
    ? { testId: form.submitElementId }
    : ("submitLabel" in form && (form as any).submitLabel
      ? { role: "button", name: (form as any).submitLabel }
      : { role: "button", text: "Submit" })

  const cases: TestCase[] = []
  const formKeyBase = `form-${screenName.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`

  // 1. Positive Test Case: All valid inputs
  const validSteps: TestCaseInput["steps"] = []
  for (const field of fields) {
    const val = gen.valueForField(field.name ?? field.fieldId, field.type, "valid")
    validSteps.push({
      action: `Type "${val}" into ${field.name ?? field.fieldId}`,
      do: { type: "typeText", target: { testId: field.fieldId }, text: val, clear: true, submit: false },
    })
  }
  validSteps.push({
    action: "Submit the valid form",
    do: { type: "tap", target: submitTarget },
    expect: [
      { kind: "noCrash" },
      { kind: "no500Errors" },
    ],
  })

  cases.push(
    TestCase.parse({
      key: `${formKeyBase}-valid-submission`,
      title: `${screenName}: Valid form submission with correct constraints`,
      tags: ["form", "positive", "smoke"],
      steps: validSteps,
    })
  )

  // 2. Negative Test Case: Missing required fields
  const requiredFields = fields.filter(f => f.required)
  if (requiredFields.length > 0) {
    const missingSteps: TestCaseInput["steps"] = []
    const targetOmitted = requiredFields[0]!

    for (const field of fields) {
      if (field.fieldId === targetOmitted.fieldId) continue // intentionally omit
      const val = gen.valueForField(field.name ?? field.fieldId, field.type, "valid")
      missingSteps.push({
        action: `Type "${val}" into ${field.name ?? field.fieldId}`,
        do: { type: "typeText", target: { testId: field.fieldId }, text: val, clear: true, submit: false },
      })
    }
    missingSteps.push({
      action: "Submit form with missing required field",
      do: { type: "tap", target: submitTarget },
      expect: [
        { kind: "fieldInvalid", query: { testId: targetOmitted.fieldId } },
      ],
    })

    cases.push(
      TestCase.parse({
        key: `${formKeyBase}-negative-missing-required`,
        title: `${screenName}: Rejects submission when required field "${targetOmitted.name ?? targetOmitted.fieldId}" is empty`,
        tags: ["form", "negative", "validation"],
        steps: missingSteps,
      })
    )
  }

  // 3. Negative Test Case: Malformed syntax (e.g. invalid email or negative number)
  const typedFields = fields.filter(f => f.type === "email" || f.type === "number")
  if (typedFields.length > 0) {
    const malformedSteps: TestCaseInput["steps"] = []
    const targetMalformed = typedFields[0]!

    for (const field of fields) {
      const isTarget = field.fieldId === targetMalformed.fieldId
      const val = gen.valueForField(field.name ?? field.fieldId, field.type, isTarget ? "invalid" : "valid")
      malformedSteps.push({
        action: `Type "${val}" into ${field.name ?? field.fieldId}`,
        do: { type: "typeText", target: { testId: field.fieldId }, text: val, clear: true, submit: false },
      })
    }
    malformedSteps.push({
      action: "Submit form with malformed field value",
      do: { type: "tap", target: submitTarget },
      expect: [
        { kind: "fieldInvalid", query: { testId: targetMalformed.fieldId } },
      ],
    })

    cases.push(
      TestCase.parse({
        key: `${formKeyBase}-negative-malformed-input`,
        title: `${screenName}: Rejects submission with malformed input in "${targetMalformed.name ?? targetMalformed.fieldId}"`,
        tags: ["form", "negative", "validation"],
        steps: malformedSteps,
      })
    )
  }

  // 4. Boundary Test Case: Max-length strings and unicode characters
  const boundarySteps: TestCaseInput["steps"] = []
  for (const field of fields) {
    const val = gen.valueForField(field.name ?? field.fieldId, field.type, "boundary")
    boundarySteps.push({
      action: `Type boundary value into ${field.name ?? field.fieldId}`,
      do: { type: "typeText", target: { testId: field.fieldId }, text: val, clear: true, submit: false },
    })
  }
  boundarySteps.push({
    action: "Submit form with boundary input values",
    do: { type: "tap", target: submitTarget },
    expect: [
      { kind: "noCrash" },
      { kind: "no500Errors" },
    ],
  })

  cases.push(
    TestCase.parse({
      key: `${formKeyBase}-boundary-inputs`,
      title: `${screenName}: Handles boundary values and special characters safely`,
      tags: ["form", "boundary"],
      steps: boundarySteps,
    })
  )

  return cases
}

/**
 * Evaluates the quality and defect-detection value of a TestCase.
 */
export function scoreTestCase(testCase: TestCase): TestCaseQualityScore {
  let assertionStrength = 0
  let relevanceScore = 0
  let distinctCoverage = 0
  let executionCostPenalty = 0

  // 1. Evaluate Assertion Strength (max 40)
  let assertionCount = 0
  let strongAssertionCount = 0
  for (const step of testCase.steps) {
    if (step.expect && step.expect.length > 0) {
      assertionCount += step.expect.length
      for (const a of step.expect) {
        if (["textEquals", "valueEquals", "fieldInvalid", "tableSorted", "tableFiltered", "elementCount"].includes(a.kind)) {
          strongAssertionCount++
        }
      }
    }
  }
  if (testCase.invariants.length > 0) {
    assertionCount += testCase.invariants.length
  }
  assertionStrength = Math.min(40, strongAssertionCount * 10 + assertionCount * 4)

  // 2. Evaluate Relevance Score (max 30)
  if (testCase.steps.length >= 2) relevanceScore += 10
  if (testCase.preconditions.length > 0 || testCase.steps.some(s => s.do !== undefined)) relevanceScore += 10
  if (testCase.tags.some(t => ["smoke", "critical", "validation", "negative", "crud", "form", "boundary"].includes(t))) relevanceScore += 10

  // 3. Distinct Coverage (max 20)
  const actionTexts = new Set(testCase.steps.map(s => s.action.toLowerCase()))
  distinctCoverage = Math.min(20, Math.round((actionTexts.size / testCase.steps.length) * 20))

  // 4. Execution Cost Penalty (0 to -10 if overly long)
  if (testCase.steps.length > 15) {
    executionCostPenalty = -10
  } else if (testCase.steps.length > 8) {
    executionCostPenalty = -5
  }

  const totalScore = Math.max(0, Math.min(100, assertionStrength + relevanceScore + distinctCoverage + executionCostPenalty))
  const verdict = totalScore >= 70 ? "high_value" : totalScore >= 45 ? "acceptable" : "low_value"

  return {
    caseKey: testCase.key,
    total: totalScore,
    totalScore,
    assertionStrength,
    relevanceScore,
    distinctCoverage,
    executionCostPenalty,
    verdict,
    summary: `Quality score: ${totalScore}/100 (${verdict}) — assertions: ${assertionStrength}/40, relevance: ${relevanceScore}/30, coverage: ${distinctCoverage}/20`,
  }
}
