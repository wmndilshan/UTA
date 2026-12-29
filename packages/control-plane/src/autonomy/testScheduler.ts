/**
 * Evidence-aware test scheduler for autonomous sessions.
 * Prioritizes high-value grounded cases and stops before budget waste.
 */

import type { TestCase } from "@uta/core"
import type { ParsedObjective } from "./goals"

export type ScheduledCaseStatus =
  | "generated"
  | "admitted"
  | "scheduled"
  | "executing"
  | "passed"
  | "failed"
  | "incomplete"
  | "blocked"
  | "skipped"

export interface ScheduledCase {
  testCase: TestCase
  status: ScheduledCaseStatus
  score: number
  estimatedDurationMs: number
  estimatedActions: number
  objectiveRelevance: number
  skipReason?: string
}

export interface ScheduleBudgets {
  maxRuntimeMs: number
  maxActions: number
  maxTestCases: number
  /** Reserve this fraction of remaining time for reporting/investigation (0..0.5). */
  reserveFraction?: number
  /** Hard floor reserved for wrap-up (ms). */
  reserveMs?: number
  elapsedMs?: number
  actionsUsed?: number
}

export interface SchedulePlan {
  queue: ScheduledCase[]
  deferred: ScheduledCase[]
  estimatedTotalMs: number
  estimatedTotalActions: number
  reserveMs: number
}

const DEFAULT_CASE_MS = 18_000
const DEFAULT_CASE_ACTIONS = 12

/** Heuristic cost from case shape — keeps scheduling independent of model calls. */
export function estimateCaseCost(tc: TestCase): { durationMs: number; actions: number } {
  const steps = Math.max(1, tc.steps.length)
  let durationMs = 4_000 + steps * 2_500
  let actions = steps + 2
  if (tc.tags.some(t => /auth|login/i.test(t))) {
    durationMs += 8_000
    actions += 4
  }
  if (tc.tags.some(t => /crud|create|persistence|stateful/i.test(t))) {
    durationMs += 6_000
    actions += 3
  }
  if (tc.tags.some(t => /grounded|observation|arithmetic/i.test(t))) {
    // Grounded cases tend to resolve faster (stable IDs).
    durationMs = Math.round(durationMs * 0.85)
  }
  if (tc.setup?.restart || tc.setup?.reset) {
    durationMs += 5_000
    actions += 2
  }
  return {
    durationMs: Math.min(90_000, Math.max(6_000, durationMs || DEFAULT_CASE_MS)),
    actions: Math.min(80, Math.max(3, actions || DEFAULT_CASE_ACTIONS)),
  }
}

export function scoreCaseForObjective(tc: TestCase, parsed: ParsedObjective): number {
  let score = 50
  if (tc.tags.includes("grounded") || tc.tags.includes("observation")) score += 55
  if (tc.tags.includes("arithmetic") || tc.tags.includes("defect-sensitive")) score += 45
  if (tc.tags.includes("forms") || tc.tags.includes("navigation")) score += 35
  if (tc.tags.includes("auth")) score += 5
  if (tc.tags.includes("create") || tc.tags.includes("crud")) score += 30
  if (tc.tags.includes("search")) score += 25
  if (tc.tags.includes("sorting") || tc.tags.includes("metamorphic")) score += 20
  if (tc.tags.includes("property") || tc.tags.includes("boundary")) score += 15
  if (tc.tags.includes("stateful")) score += 15
  if (tc.tags.includes("negative")) score += 10
  if (parsed.kinds.includes("find_defects") && (tc.tags.includes("negative") || tc.tags.includes("metamorphic") || tc.tags.includes("arithmetic"))) {
    score += 20
  }
  if (parsed.kinds.includes("verify_business_rule") && (tc.tags.includes("persistence") || tc.tags.includes("arithmetic"))) {
    score += 20
  }
  // Opening records and verifying their details is what an objective that names records is about.
  if (parsed.kinds.includes("inspect_collection") && tc.tags.includes("collection")) score += 40
  // Chains check the way back after the records themselves have been verified.
  if (tc.tags.includes("multi-record")) score -= 20
  const weakRoleOnly = tc.steps.every(s => {
    const t = (s.do as { target?: Record<string, unknown> } | undefined)?.target
    if (!t || typeof t !== "object") return false
    // A record named by values it shows (hasText) is as grounded as one named by its label.
    return Boolean(t.role) && !t.testId && !t.resourceId && !t.name && !t.text && !t.hasText
  })
  if (weakRoleOnly) score -= 40
  // Prefer shorter cases slightly when scores tie — more verified work per minute.
  score += Math.max(0, 10 - tc.steps.length)
  return score
}

/**
 * Build an execution queue that fits remaining budget after a reporting reserve.
 * High-score cases first; cases that cannot fit are deferred with reasons.
 */
export function buildSchedule(
  admitted: TestCase[],
  parsed: ParsedObjective,
  budgets: ScheduleBudgets,
): SchedulePlan {
  const elapsed = budgets.elapsedMs ?? 0
  const actionsUsed = budgets.actionsUsed ?? 0
  const remainingMs = Math.max(0, budgets.maxRuntimeMs - elapsed)
  const remainingActions = Math.max(0, budgets.maxActions - actionsUsed)
  const fraction = Math.min(0.4, Math.max(0.05, budgets.reserveFraction ?? 0.12))
  const reserveMs = Math.max(budgets.reserveMs ?? 8_000, Math.round(remainingMs * fraction))
  const spendableMs = Math.max(0, remainingMs - reserveMs)

  const ranked: ScheduledCase[] = admitted.map(testCase => {
    const cost = estimateCaseCost(testCase)
    const score = scoreCaseForObjective(testCase, parsed)
    return {
      testCase,
      status: "admitted" as const,
      score,
      estimatedDurationMs: cost.durationMs,
      estimatedActions: cost.actions,
      objectiveRelevance: score,
    }
  }).sort((a, b) => b.score - a.score || a.estimatedDurationMs - b.estimatedDurationMs)

  const queue: ScheduledCase[] = []
  const deferred: ScheduledCase[] = []
  let usedMs = 0
  let usedActions = 0

  for (const item of ranked) {
    if (queue.length >= budgets.maxTestCases) {
      deferred.push({
        ...item,
        status: "skipped",
        skipReason: `Beyond maxTestCases=${budgets.maxTestCases}`,
      })
      continue
    }
    const nextMs = usedMs + item.estimatedDurationMs
    const nextActions = usedActions + item.estimatedActions
    if (nextMs > spendableMs) {
      deferred.push({
        ...item,
        status: "skipped",
        skipReason: `Insufficient remaining time (need ~${item.estimatedDurationMs}ms, spendable ${spendableMs - usedMs}ms after reserve)`,
      })
      continue
    }
    if (nextActions > remainingActions) {
      deferred.push({
        ...item,
        status: "skipped",
        skipReason: `Insufficient remaining actions (need ~${item.estimatedActions}, left ${remainingActions - usedActions})`,
      })
      continue
    }
    queue.push({ ...item, status: "scheduled" })
    usedMs = nextMs
    usedActions = nextActions
  }

  return {
    queue,
    deferred,
    estimatedTotalMs: usedMs,
    estimatedTotalActions: usedActions,
    reserveMs,
  }
}

/** Whether another case should start given live budget — conservative stop. */
export function canStartNextCase(options: {
  elapsedMs: number
  actionsUsed: number
  maxRuntimeMs: number
  maxActions: number
  nextEstimatedMs: number
  reserveMs?: number
}): { ok: boolean; reason?: string } {
  const reserve = options.reserveMs ?? 8_000
  const remaining = options.maxRuntimeMs - options.elapsedMs
  if (remaining <= reserve) {
    return { ok: false, reason: `Reserve for wrap-up (${reserve}ms); remaining ${remaining}ms` }
  }
  if (remaining < Math.min(options.nextEstimatedMs, 10_000)) {
    return { ok: false, reason: `Not enough time for meaningful next case (remaining ${remaining}ms)` }
  }
  if (options.actionsUsed >= options.maxActions) {
    return { ok: false, reason: "Action budget exhausted" }
  }
  return { ok: true }
}
