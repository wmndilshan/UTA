import { z } from "zod"
import { Action, ActionResult } from "./action"
import { AssertionResult } from "./assertion"
import { Platform } from "./platform"
import { Risk, RunMode } from "./policy"
import { ArtifactRef, Observation } from "./ui"

export const StepStatus = z.enum(["passed", "failed", "incomplete", "blocked", "skipped", "environment_error"])
export type StepStatus = z.infer<typeof StepStatus>

/**
 * Run verdicts follow the iOS honesty rule: a step that could not be expressed or
 * verified makes the run INCOMPLETE, never PASSED. Environment/driver crashes yield ERROR.
 */
export const RunStatus = z.enum(["passed", "failed", "incomplete", "blocked", "error", "environment_error"])
export type RunStatus = z.infer<typeof RunStatus>

export const ApprovalRecord = z.object({
  decision: z.enum(["approved", "rejected", "edited"]),
  /** "human" counts as evidence; "policy" is an automatic allow and is disclosed as such. */
  source: z.enum(["human", "policy"]),
  risk: Risk,
  at: z.string(),
  note: z.string().optional(),
})
export type ApprovalRecord = z.infer<typeof ApprovalRecord>

export const StepReport = z.object({
  index: z.number().int(),
  description: z.string(),
  status: StepStatus,
  action: Action.optional(),
  actionSummary: z.string().optional(),
  plannedBy: z.enum(["case", "heuristic", "skill", "model", "human"]).optional(),
  risk: Risk.optional(),
  result: ActionResult.optional(),
  assertions: z.array(AssertionResult).default([]),
  approvals: z.array(ApprovalRecord).default([]),
  attempts: z.number().int().default(0),
  error: z.string().optional(),
  screenshot: ArtifactRef.optional(),
  /** What the agent did on its own to get the step through (e.g. closed a covering pop-up). */
  recoveries: z.array(z.string()).default([]),
  /** Evidence attached by the step (`evidence: dialog | screen`). */
  evidence: z.object({ scope: z.enum(["dialog", "screen", "item"]), text: z.string() }).optional(),
  /** The list item this step worked on. */
  item: z.object({ ordinal: z.number().int(), label: z.string() }).optional(),
  /**
   * Observation captured immediately before the step action (planning snapshot).
   * Used for accurate per-step defect attribution. Optional for backward compatibility.
   */
  preObservation: Observation.optional(),
  /** Observation after the step action settled (verify snapshot). */
  postObservation: Observation.optional(),
  startedAt: z.string(),
  endedAt: z.string().optional(),
})
export type StepReport = z.infer<typeof StepReport>

export const RunReport = z.object({
  runId: z.string(),
  caseKey: z.string(),
  title: z.string(),
  platform: Platform,
  appId: z.string(),
  mode: RunMode,
  status: RunStatus,
  summary: z.string(),
  steps: z.array(StepReport),
  artifacts: z.array(ArtifactRef).default([]),
  startedAt: z.string(),
  endedAt: z.string(),
  metrics: z.object({
    llmCalls: z.number().int(),
    skillReplays: z.number().int(),
    inputTokens: z.number().int().optional(),
    outputTokens: z.number().int().optional(),
    estimatedCostUsd: z.number().optional(),
    durationMs: z.number().int().optional(),
    byPhase: z.record(z.object({
      llmCalls: z.number().int(),
      inputTokens: z.number().int(),
      outputTokens: z.number().int(),
      durationMs: z.number().int(),
    })).optional(),
  }).default({ llmCalls: 0, skillReplays: 0 }),
})
export type RunReport = z.infer<typeof RunReport>

export function overallStatus(steps: StepReport[], fallback: RunStatus = "passed"): RunStatus {
  if (steps.some(step => step.status === "failed")) return "failed"
  if (steps.some(step => step.status === "environment_error")) return "environment_error"
  if (steps.some(step => step.status === "blocked")) return "blocked"
  if (steps.some(step => step.status === "incomplete" || step.status === "skipped")) return "incomplete"
  return steps.length === 0 ? "incomplete" : fallback
}
