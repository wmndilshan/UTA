/**
 * Quality gates for generated test cases before autonomous execution.
 */

import {
  flatten,
  resolveQuery,
  type ApplicationKnowledgeModel,
  type Observation,
  type TestCase,
} from "@uta/core"

export type GateDecision = "admit" | "skip"

export interface CaseQualityGateResult {
  decision: GateDecision
  reasons: string[]
  checks: {
    applicability: boolean
    reachability: boolean
    requiredData: boolean
    elementResolution: boolean
    assertionsPresent: boolean
    safeExecution: boolean
  }
}

export interface CaseQualityGateOptions {
  observation?: Observation
  knowledge?: ApplicationKnowledgeModel
  allowDestructive?: boolean
  disposableEnv?: boolean
  /**
   * The screen(s) a case's targets were read from, when they are not `observation`. A record in
   * a table two navigations away is grounded there, not on the start screen; a case that
   * navigates to it is grounded on the screens it passes through and on the listing itself.
   */
  grounding?: Observation | Observation[]
}

export interface AdmitOptions extends CaseQualityGateOptions {
  /** Grounding screen(s) per case; cases it does not name use `observation`. */
  groundingFor?: (tc: TestCase) => Observation | Observation[] | undefined
}

function caseNeedsAuth(tc: TestCase): boolean {
  return tc.tags.some(t => /auth|login|signin/i.test(t)) || /log ?in|sign ?in/i.test(tc.title)
}

function caseIsDestructive(tc: TestCase): boolean {
  return tc.tags.some(t => /delete|destructive|purge/i.test(t)) || /delete|remove permanently/i.test(tc.title)
}

function caseNeedsPersistenceRecord(tc: TestCase): boolean {
  return tc.tags.some(t => /persistence|crud|create/i.test(t))
}

function loginAvailable(obs?: Observation, knowledge?: ApplicationKnowledgeModel): boolean {
  // Observation-first: invented knowledge.auth.loginRoute must never alone admit auth cases.
  if (obs) {
    const text = flatten(obs.root)
      .map(n => `${n.name ?? ""} ${n.text ?? ""} ${n.placeholder ?? ""} ${n.testId ?? ""} ${n.resourceId ?? ""}`)
      .join(" ")
    if (/sign[ -]?in|log[ -]?in|password|passcode|username|user name/i.test(text)) return true
  }
  if (knowledge?.forms?.some(f => f.rules.some(r => /password/i.test(`${r.name ?? ""} ${r.fieldId ?? ""}`)))) {
    return true
  }
  if (knowledge?.elements?.some(e => /password|sign[ -]?in|log[ -]?in/i.test(`${e.name ?? ""} ${e.testId ?? ""}`))) {
    return true
  }
  const route = knowledge?.auth?.loginRoute?.trim() ?? ""
  // Reject the historical invented default "/login" with no other evidence.
  if (route && !/^\/?login$/i.test(route) && /(login|signin|sign-in|auth)/i.test(route)) {
    return true
  }
  return false
}

function hasSortableData(obs?: Observation): boolean {
  if (!obs) return true
  const cells = flatten(obs.root).filter(n => n.role === "cell" || n.role === "gridcell" || /^\d+(\.\d+)?$/.test((n.text ?? n.name ?? "").trim()))
  return cells.length >= 2
}

function hasEditableForms(obs?: Observation, knowledge?: ApplicationKnowledgeModel): boolean {
  if (knowledge?.forms?.some(f => f.rules.some(r => !r.required || r.required))) return true
  if (!obs) return true
  return flatten(obs.root).some(n => n.role === "textbox" || n.role === "searchbox" || n.role === "spinbutton")
}

function resolveStepTargets(tc: TestCase, grounding?: Observation | Observation[]): { ok: boolean; missing: string[] } {
  const observations = grounding ? (Array.isArray(grounding) ? grounding : [grounding]) : []
  if (observations.length === 0) return { ok: true, missing: [] }
  const missing: string[] = []
  let targeted = 0
  for (const step of tc.steps) {
    const action = step.do as { type?: string; target?: Record<string, unknown> }
    if (!action?.target || typeof action.target !== "object") continue
    if ("elementId" in action.target || "snapshotId" in action.target) continue
    const q = action.target as { testId?: string; resourceId?: string; role?: string; name?: string; text?: string; hasText?: unknown }
    if (!q.testId && !q.resourceId && !q.role && !q.name && !q.text && !q.hasText) continue
    targeted++
    // Each target must be grounded on one of the screens the case was built from.
    const resolved = observations.some(obs => resolveQuery(obs.root, q as never).ok)
    if (!resolved) {
      missing.push(step.action || JSON.stringify(q))
    }
  }
  // Soft: when most targets resolve the case is admitted with a warning. Only steps that name an
  // element count — a wait or a read has no target and says nothing about grounding.
  return { ok: missing.length === 0 || missing.length < Math.max(1, Math.ceil(targeted / 2)), missing }
}

/**
 * Validate a generated case before execution. Skips cases that violate their own
 * prerequisites (auth when unavailable, CRUD on read-only, sort without data, etc.).
 */
export function evaluateCaseQualityGate(
  tc: TestCase,
  options: CaseQualityGateOptions = {},
): CaseQualityGateResult {
  const reasons: string[] = []
  const checks = {
    applicability: true,
    reachability: true,
    requiredData: true,
    elementResolution: true,
    assertionsPresent: true,
    safeExecution: true,
  }

  // Auth without login UI
  if (caseNeedsAuth(tc) && !loginAvailable(options.observation, options.knowledge)) {
    checks.applicability = false
    reasons.push("Authentication test skipped: login controls unavailable")
  }

  // Destructive without authorization
  if (caseIsDestructive(tc) && !options.allowDestructive) {
    checks.safeExecution = false
    reasons.push("Destructive case blocked: allowDestructive=false")
  }

  // Persistence / CRUD without forms
  if (caseNeedsPersistenceRecord(tc) && !hasEditableForms(options.observation, options.knowledge)) {
    checks.requiredData = false
    reasons.push("CRUD/persistence case skipped: no identifiable editable form")
  }

  // Sorting without sortable data
  if (tc.tags.some(t => /sort|metamorphic/i.test(t)) && /sort/i.test(tc.title + tc.tags.join(","))) {
    if (!hasSortableData(options.observation)) {
      checks.requiredData = false
      reasons.push("Sort/metamorphic case skipped: insufficient sortable data")
    }
  }

  // Assertions present
  const hasExpect = tc.steps.some(s => (s.expect?.length ?? 0) > 0) || (tc.invariants?.length ?? 0) > 0
  if (!hasExpect) {
    checks.assertionsPresent = false
    reasons.push("Case skipped: no assertions or invariants")
  }

  // Element resolution soft check, on the screen the case was built from.
  const resolved = resolveStepTargets(tc, options.grounding ?? options.observation)
  if (!resolved.ok) {
    checks.elementResolution = false
    reasons.push(`Element resolution weak: ${resolved.missing.slice(0, 3).join("; ")}`)
  }

  // Hard-skip speculative role/text cases that cannot resolve on the live UI.
  // Grounded cases (testId/resourceId) are allowed through even if the hub
  // observation is a different screen — launch+nav steps will reach them.
  if ((options.grounding || options.observation) && !resolved.ok) {
    const hasStableId = tc.steps.some(s => {
      const t = (s.do as { target?: Record<string, unknown> } | undefined)?.target
      return Boolean(t && (t.testId || t.resourceId || t.elementId || t.snapshotId))
    })
    if (!hasStableId) {
      checks.applicability = false
      reasons.push("Case skipped: ungrounded targets do not resolve on current observation")
    }
  }

  // Reachability: location-specific cases when observation location mismatches badly
  if (options.observation?.app.location && tc.tags.includes("needs-login-route")) {
    checks.reachability = false
    reasons.push("Reachability gate: login route required")
  }

  const failed = Object.values(checks).some(v => v === false)
  // Soft elementResolution alone does not skip if other checks pass
  const hardFail =
    !checks.applicability ||
    !checks.requiredData ||
    !checks.assertionsPresent ||
    !checks.safeExecution ||
    !checks.reachability

  return {
    decision: hardFail ? "skip" : "admit",
    reasons: failed ? reasons : ["All quality gates passed"],
    checks,
  }
}

export function admitGeneratedCases(
  cases: TestCase[],
  options: AdmitOptions = {},
): { admitted: TestCase[]; skipped: Array<{ key: string; reasons: string[] }>; reports: CaseQualityGateResult[] } {
  const admitted: TestCase[] = []
  const skipped: Array<{ key: string; reasons: string[] }> = []
  const reports: CaseQualityGateResult[] = []
  const { groundingFor, ...rest } = options
  for (const tc of cases) {
    const grounding = groundingFor?.(tc)
    const report = evaluateCaseQualityGate(tc, grounding ? { ...rest, grounding } : rest)
    reports.push(report)
    if (report.decision === "admit") admitted.push(tc)
    else skipped.push({ key: tc.key, reasons: report.reasons })
  }
  return { admitted, skipped, reports }
}
