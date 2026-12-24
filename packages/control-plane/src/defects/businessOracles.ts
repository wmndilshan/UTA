/**
 * Evidence-backed business oracles for arithmetic, validation, sorting,
 * persistence evidence levels, and temporal correctness.
 */

import { declaredSortOrder, flatten, isTextSorted, labelOf, tableColumns, visibleText, type Observation } from "@uta/core"
import type { DiscoveredDefect } from "./defectDiscovery"

export type OracleCertainty = "confirmed" | "suspected" | "insufficient_evidence" | "not_applicable"

export type PersistenceEvidenceLevel =
  | "UI_CHANGE_OBSERVED"
  | "CLIENT_STORAGE_OBSERVED"
  | "RELOAD_VERIFIED"
  | "API_RESPONSE_VERIFIED"
  | "CROSS_VIEW_VERIFIED"
  | "INDEPENDENT_BACKEND_VERIFIED"

export interface BusinessOracleResult {
  id: string
  kind:
    | "arithmetic_invariant"
    | "required_field_validation"
    | "sort_order"
    | "filter_inclusion"
    | "persistence_evidence"
    | "temporal_correctness"
    | "oracle_disagreement"
  certainty: OracleCertainty
  passed: boolean | null
  title: string
  detail: string
  evidence: string[]
  persistenceLevel?: PersistenceEvidenceLevel
  defect?: DiscoveredDefect
}

function parseMoney(text: string): number | null {
  const m = text.replace(/,/g, "").match(/-?\d+(?:\.\d+)?/)
  if (!m) return null
  const n = Number(m[0])
  return Number.isFinite(n) ? n : null
}

/**
 * Check qty × unitPrice ≈ subtotal within tolerance.
 * Returns not_applicable when values cannot be extracted.
 */
export function evaluateArithmeticInvariant(params: {
  quantity: number
  unitPrice: number
  observedTotal: number
  tolerance?: number
  context?: string
}): BusinessOracleResult {
  const tol = params.tolerance ?? 0.01
  const expected = params.quantity * params.unitPrice
  const delta = Math.abs(expected - params.observedTotal)
  const passed = delta <= tol
  const result: BusinessOracleResult = {
    id: `oracle-arith-${Date.now()}`,
    kind: "arithmetic_invariant",
    certainty: "confirmed",
    passed,
    title: passed
      ? "Quantity × unit price matches observed total"
      : "Quantity × unit price does not match observed total",
    detail: `expected=${expected.toFixed(2)} observed=${params.observedTotal.toFixed(2)} delta=${delta.toFixed(4)} (${params.context ?? ""})`,
    evidence: [
      `qty=${params.quantity}`,
      `unitPrice=${params.unitPrice}`,
      `observedTotal=${params.observedTotal}`,
    ],
  }
  if (!passed) {
    result.defect = {
      id: result.id,
      kind: "incorrect_calculation",
      status: "confirmed",
      title: result.title,
      severity: "high",
      confidence: 0.95,
      description: result.detail,
      evidence: {
        action: "arithmetic_oracle",
        location: params.context ?? "",
        context: result.evidence.join("; "),
      },
    }
  }
  return result
}

/**
 * Extract qty/price/total from observation text heuristics for order UIs.
 */
export function evaluateArithmeticFromObservation(obs: Observation): BusinessOracleResult {
  const text = visibleText(obs.root)
  const qtyMatch = text.match(/(?:qty|quantity)[^\d]{0,12}(\d+)/i)
  const priceMatch = text.match(/(?:price|unit)[^\d]{0,12}(\d+(?:\.\d+)?)/i)
  const totalMatch = text.match(/(?:subtotal|total)[^\d]{0,12}(\d+(?:\.\d+)?)/i)
  if (!qtyMatch || !priceMatch || !totalMatch) {
    return {
      id: `oracle-arith-na-${Date.now()}`,
      kind: "arithmetic_invariant",
      certainty: "not_applicable",
      passed: null,
      title: "Arithmetic invariant not applicable",
      detail: "Could not extract quantity, unit price, and total from observation",
      evidence: [],
    }
  }
  return evaluateArithmeticInvariant({
    quantity: Number(qtyMatch[1]),
    unitPrice: Number(priceMatch[1]),
    observedTotal: Number(totalMatch[1]),
    context: obs.app.location,
  })
}

/**
 * Required-field validation: after empty submit, expect invalid state or error message.
 */
export function evaluateRequiredFieldValidation(params: {
  postObs: Observation
  requiredFieldNames: string[]
  successMessagePattern?: RegExp
}): BusinessOracleResult {
  const text = visibleText(params.postObs.root).toLowerCase()
  const successRe = params.successMessagePattern ?? /saved successfully|product saved|customer saved|created successfully/i
  const showedSuccess = successRe.test(text)
  const showedError = /required|missing|invalid|cannot be empty|fill out this field/i.test(text)
  const invalidFields = flatten(params.postObs.root).filter(n =>
    n.nativeClass?.includes("invalid") ||
    n.name?.toLowerCase().includes("invalid") ||
    (n as { invalid?: boolean }).invalid === true,
  )

  if (params.requiredFieldNames.length === 0) {
    return {
      id: `oracle-req-na-${Date.now()}`,
      kind: "required_field_validation",
      certainty: "not_applicable",
      passed: null,
      title: "No required fields declared",
      detail: "Skip required-field oracle",
      evidence: [],
    }
  }

  // Defect: empty required submit accepted with success
  if (showedSuccess && invalidFields.length === 0 && !showedError) {
    const result: BusinessOracleResult = {
      id: `oracle-req-fail-${Date.now()}`,
      kind: "required_field_validation",
      certainty: "confirmed",
      passed: false,
      title: "Required-field validation bypassed",
      detail: "UI reported success after submit without required values and without invalid markers",
      evidence: [`successText=true`, `invalidFields=0`, `fields=${params.requiredFieldNames.join(",")}`],
    }
    result.defect = {
      id: result.id,
      kind: "validation_bypass",
      status: "confirmed",
      title: result.title,
      severity: "high",
      confidence: 0.9,
      description: result.detail,
      evidence: {
        action: "required_field_oracle",
        location: params.postObs.app.location ?? "",
        context: result.evidence.join("; "),
      },
    }
    return result
  }

  if (showedError || invalidFields.length > 0) {
    return {
      id: `oracle-req-pass-${Date.now()}`,
      kind: "required_field_validation",
      certainty: "confirmed",
      passed: true,
      title: "Required-field validation enforced",
      detail: showedError ? "Error messaging present" : `${invalidFields.length} invalid field(s)`,
      evidence: [`invalidFields=${invalidFields.length}`, `errorText=${showedError}`],
    }
  }

  return {
    id: `oracle-req-insuf-${Date.now()}`,
    kind: "required_field_validation",
    certainty: "insufficient_evidence",
    passed: null,
    title: "Insufficient evidence for required-field validation",
    detail: "No clear success or validation failure markers",
    evidence: [],
  }
}

/**
 * Numeric sort order over extracted cell values.
 * Equal keys are allowed in either order (tie-tolerant).
 */
export function evaluateSortOrder(params: {
  values: number[]
  order: "asc" | "desc"
  /** Name of the column the values were read from, when known. */
  column?: string
  context?: string
}): BusinessOracleResult {
  const direction = params.order === "asc" ? "ascending" : "descending"
  const { column } = params
  if (params.values.length < 2) {
    return {
      id: `oracle-sort-na-${Date.now()}`,
      kind: "sort_order",
      certainty: "not_applicable",
      passed: null,
      title: "Sort oracle not applicable",
      detail: "Fewer than 2 numeric values",
      evidence: [],
    }
  }
  let ok = true
  for (let i = 1; i < params.values.length; i++) {
    const a = params.values[i - 1]!
    const b = params.values[i]!
    if (params.order === "asc" && a > b) ok = false
    if (params.order === "desc" && a < b) ok = false
  }
  const result: BusinessOracleResult = {
    id: `oracle-sort-${Date.now()}`,
    kind: "sort_order",
    certainty: "confirmed",
    passed: ok,
    title: column
      ? ok
        ? `Column "${column}" is sorted ${direction}`
        : `Column "${column}" says ${direction} but is not sorted`
      : ok
        ? `Values sorted ${params.order}`
        : `Values not sorted ${params.order}`,
    detail: `values=[${params.values.join(", ")}]${column ? ` column="${column}"` : ""} (${params.context ?? ""})`,
    evidence: params.values.map(String),
  }
  if (!ok) {
    result.defect = {
      id: result.id,
      kind: "sorting_inaccuracy",
      status: "confirmed",
      title: result.title,
      severity: "medium",
      confidence: 0.92,
      description: result.detail,
      evidence: {
        action: "sort_oracle",
        location: params.context ?? "",
        ...(column ? { targetLabel: column } : {}),
        context: result.detail,
      },
    }
  }
  return result
}

/**
 * Text sort order over extracted cell values.
 *
 * Which text comes first depends on the application's collation (case, accents, digits), so a
 * column is reported only when no common ordering explains it — and as suspected, not confirmed.
 */
export function evaluateTextSortOrder(params: {
  texts: string[]
  order: "asc" | "desc"
  column?: string
  context?: string
}): BusinessOracleResult {
  const { column, texts } = params
  if (texts.length < 2) {
    return {
      id: `oracle-sort-text-na-${Date.now()}`,
      kind: "sort_order",
      certainty: "not_applicable",
      passed: null,
      title: "Sort oracle not applicable",
      detail: "Fewer than 2 text values",
      evidence: [],
    }
  }
  const ok = isTextSorted(texts, params.order)
  const direction = params.order === "asc" ? "ascending" : "descending"
  const result: BusinessOracleResult = {
    id: `oracle-sort-text-${Date.now()}`,
    kind: "sort_order",
    certainty: "suspected",
    passed: ok,
    title: column
      ? ok
        ? `Column "${column}" is in ${direction} order`
        : `Column "${column}" says ${direction} but its rows are not in that order`
      : ok
        ? `Text values sorted ${params.order}`
        : `Text values not sorted ${params.order}`,
    detail: `values=[${texts.join(", ")}]${column ? ` column="${column}"` : ""} (${params.context ?? ""}); text order depends on the application's collation`,
    evidence: texts,
  }
  if (!ok) {
    result.defect = {
      id: result.id,
      kind: "sorting_inaccuracy",
      status: "suspected",
      title: result.title,
      severity: "medium",
      confidence: 0.6,
      description: result.detail,
      evidence: {
        action: "sort_oracle",
        location: params.context ?? "",
        ...(column ? { targetLabel: column } : {}),
        context: result.detail,
      },
    }
  }
  return result
}

/**
 * The columns whose header states a sort order, with what is shown under each.
 * `values` is filled when every cell reads as a number, otherwise `texts` is.
 */
export function declaredSortedColumns(observation: Observation): Array<{
  header: string
  order: "asc" | "desc"
  values: number[]
  texts: string[]
}> {
  const out: Array<{ header: string; order: "asc" | "desc"; values: number[]; texts: string[] }> = []
  for (const { header, cells } of tableColumns(observation.root)) {
    const order = declaredSortOrder(header)
    if (!order) continue
    const labels = cells.map(cell => labelOf(cell).trim()).filter(Boolean)
    const parsed = labels.map(label => parseMoney(label))
    out.push({
      header: labelOf(header).trim(),
      order,
      values: parsed.length > 0 && parsed.every((value): value is number => value !== null) ? (parsed as number[]) : [],
      texts: labels,
    })
  }
  return out
}

/**
 * Numeric values of the column whose header matches `hint` (a pattern, or the header's exact text).
 * Values scattered outside a table — summary tiles, badges, free text — are never a column.
 */
export function extractNumericColumn(obs: Observation, hint: RegExp | string = /price|total|amount|stock/i): number[] {
  return tableColumns(obs.root)
    .filter(({ header }) => {
      const label = labelOf(header).trim()
      return typeof hint === "string" ? label === hint : hint.test(label)
    })
    .flatMap(({ cells }) => cells.map(cell => parseMoney(labelOf(cell))))
    .filter((value): value is number => value !== null)
}

export function classifyPersistenceEvidence(params: {
  uiChanged: boolean
  clientStorageObserved?: boolean
  reloadVerified?: boolean
  apiStatus?: number
  crossViewVerified?: boolean
  independentBackendVerified?: boolean
}): { level: PersistenceEvidenceLevel; durable: boolean; certainty: OracleCertainty } {
  if (params.independentBackendVerified) {
    return { level: "INDEPENDENT_BACKEND_VERIFIED", durable: true, certainty: "confirmed" }
  }
  if (params.crossViewVerified) {
    return { level: "CROSS_VIEW_VERIFIED", durable: true, certainty: "confirmed" }
  }
  if (params.apiStatus !== undefined && params.apiStatus >= 200 && params.apiStatus < 300) {
    return { level: "API_RESPONSE_VERIFIED", durable: false, certainty: "suspected" }
  }
  if (params.reloadVerified) {
    return { level: "RELOAD_VERIFIED", durable: true, certainty: "confirmed" }
  }
  if (params.clientStorageObserved) {
    return { level: "CLIENT_STORAGE_OBSERVED", durable: false, certainty: "suspected" }
  }
  if (params.uiChanged) {
    return { level: "UI_CHANGE_OBSERVED", durable: false, certainty: "insufficient_evidence" }
  }
  return { level: "UI_CHANGE_OBSERVED", durable: false, certainty: "not_applicable" }
}

/**
 * Temporal correctness: compare early vs late observations within a deadline window.
 * Avoid flagging defects solely because async work has not finished yet.
 */
export function evaluateTemporalCorrectness(params: {
  earlyObs: Observation
  lateObs: Observation
  expectedStableText?: string
  expectedFinalText?: string
  mustNotRegressFrom?: string
}): BusinessOracleResult {
  const early = visibleText(params.earlyObs.root)
  const late = visibleText(params.lateObs.root)

  if (params.mustNotRegressFrom) {
    const had = early.toLowerCase().includes(params.mustNotRegressFrom.toLowerCase())
    const still = late.toLowerCase().includes(params.mustNotRegressFrom.toLowerCase())
    if (had && !still) {
      const result: BusinessOracleResult = {
        id: `oracle-temp-regress-${Date.now()}`,
        kind: "temporal_correctness",
        certainty: "confirmed",
        passed: false,
        title: "Async state regression detected",
        detail: `Text "${params.mustNotRegressFrom}" present early but missing after settle window`,
        evidence: [`earlyHas=true`, `lateHas=false`],
      }
      result.defect = {
        id: result.id,
        kind: "async_state_regression",
        status: "confirmed",
        title: result.title,
        severity: "high",
        confidence: 0.88,
        description: result.detail,
        evidence: {
          action: "temporal_oracle",
          location: params.lateObs.app.location ?? "",
          context: result.detail,
        },
      }
      return result
    }
  }

  if (params.expectedFinalText) {
    const ok = late.toLowerCase().includes(params.expectedFinalText.toLowerCase())
    if (!ok) {
      // Not yet — insufficient if early also lacks it (still loading)
      if (!early.toLowerCase().includes(params.expectedFinalText.toLowerCase())) {
        return {
          id: `oracle-temp-wait-${Date.now()}`,
          kind: "temporal_correctness",
          certainty: "insufficient_evidence",
          passed: null,
          title: "Async condition not yet observed",
          detail: `Expected "${params.expectedFinalText}" not present; may still be in flight`,
          evidence: ["deadline_not_met_or_missing"],
        }
      }
    }
    return {
      id: `oracle-temp-ok-${Date.now()}`,
      kind: "temporal_correctness",
      certainty: "confirmed",
      passed: ok,
      title: ok ? "Temporal condition satisfied" : "Temporal condition failed after settle",
      detail: `expectedFinal=${params.expectedFinalText}`,
      evidence: [`lateContains=${ok}`],
    }
  }

  if (params.expectedStableText) {
    const e = early.toLowerCase().includes(params.expectedStableText.toLowerCase())
    const l = late.toLowerCase().includes(params.expectedStableText.toLowerCase())
    return {
      id: `oracle-temp-stable-${Date.now()}`,
      kind: "temporal_correctness",
      certainty: e && l ? "confirmed" : "insufficient_evidence",
      passed: e && l ? true : null,
      title: e && l ? "State remained stable" : "Stability not established",
      detail: `stableText=${params.expectedStableText}`,
      evidence: [`early=${e}`, `late=${l}`],
    }
  }

  return {
    id: `oracle-temp-na-${Date.now()}`,
    kind: "temporal_correctness",
    certainty: "not_applicable",
    passed: null,
    title: "No temporal expectation provided",
    detail: "",
    evidence: [],
  }
}

/**
 * Aggregate oracle runners used by autonomous sessions.
 */
export function runBusinessOracles(params: {
  observation: Observation
  priorObservation?: Observation
  arithmetic?: { quantity: number; unitPrice: number; observedTotal: number }
  requiredFields?: string[]
  sort?: { values: number[]; order: "asc" | "desc" }
  persistence?: Parameters<typeof classifyPersistenceEvidence>[0]
  temporal?: {
    earlyObs: Observation
    lateObs: Observation
    mustNotRegressFrom?: string
    expectedFinalText?: string
  }
}): BusinessOracleResult[] {
  const out: BusinessOracleResult[] = []
  if (params.arithmetic) {
    out.push(evaluateArithmeticInvariant({ ...params.arithmetic, context: params.observation.app.location }))
  } else {
    const auto = evaluateArithmeticFromObservation(params.observation)
    if (auto.certainty !== "not_applicable") out.push(auto)
  }
  if (params.requiredFields) {
    out.push(evaluateRequiredFieldValidation({
      postObs: params.observation,
      requiredFieldNames: params.requiredFields,
    }))
  }
  if (params.sort) {
    out.push(evaluateSortOrder({ ...params.sort, context: params.observation.app.location }))
  } else {
    // Only a column that says it is sorted is held to an order. Anything else on the screen —
    // summary tiles, status badges, a table with no sorted header — is not evidence of sorting.
    const { location } = params.observation.app
    for (const column of declaredSortedColumns(params.observation)) {
      if (column.values.length >= 2) {
        out.push(evaluateSortOrder({ values: column.values, order: column.order, column: column.header, context: location }))
      } else if (column.texts.length >= 2) {
        out.push(evaluateTextSortOrder({ texts: column.texts, order: column.order, column: column.header, context: location }))
      }
    }
  }
  if (params.persistence) {
    const p = classifyPersistenceEvidence(params.persistence)
    out.push({
      id: `oracle-persist-${Date.now()}`,
      kind: "persistence_evidence",
      certainty: p.certainty,
      passed: p.durable ? true : p.certainty === "insufficient_evidence" ? null : false,
      title: `Persistence evidence: ${p.level}`,
      detail: `durable=${p.durable}`,
      evidence: [p.level],
      persistenceLevel: p.level,
    })
  }
  if (params.temporal) {
    out.push(evaluateTemporalCorrectness(params.temporal))
  }
  return out
}
