import { z } from "zod"
import type { HumanChannel, Risk } from "@uta/core"
import type { AgentEvent } from "api-testing-agent"

export const CommandRiskClass = z.enum([
  "READ_ONLY_INSPECTION",
  "TEST_EXECUTION",
  "LOCAL_PROCESS_LIFECYCLE",
  "WORKSPACE_MODIFICATION",
  "DESTRUCTIVE_OPERATION",
  "NETWORK_OPERATION",
  "CREDENTIAL_SENSITIVE",
])
export type CommandRiskClass = z.infer<typeof CommandRiskClass>

export const QAToolStatus = z.enum(["success", "failed", "blocked", "timeout", "cancelled"])
export type QAToolStatus = z.infer<typeof QAToolStatus>

export interface QAToolError {
  code: string
  message: string
}

export interface QAToolResult<T = unknown> {
  status: QAToolStatus
  data?: T
  error?: QAToolError
  evidence?: string[]
  durationMs: number
  truncated?: boolean
}

export interface ToolExecutionContext {
  workspaceRoot: string
  stateDir: string
  runsDir?: string
  onApiEvent?: (event: AgentEvent) => void
  human?: HumanChannel
  /** When false, risky actions return blocked instead of prompting. */
  allowInteractiveApproval?: boolean
  /** Explicit allow-list of extra env keys (never dumps full process.env). */
  allowedEnvKeys?: string[]
  now?: () => Date
}

export interface QAToolDefinition<I extends z.ZodTypeAny = z.ZodTypeAny, O = unknown> {
  name: string
  description: string
  inputSchema: I
  risk: Risk
  /** Optional finer-grained command risk for policy. */
  commandRisk?: CommandRiskClass
  run(input: z.infer<I>, ctx: ToolExecutionContext): Promise<QAToolResult<O>>
}

export function okResult<T>(data: T, started: number, evidence?: string[], truncated?: boolean): QAToolResult<T> {
  return { status: "success", data, evidence, durationMs: Date.now() - started, truncated }
}

export function failResult(code: string, message: string, started: number, evidence?: string[]): QAToolResult<never> {
  return { status: "failed", error: { code, message }, evidence, durationMs: Date.now() - started }
}

export function blockedResult(code: string, message: string, started: number): QAToolResult<never> {
  return { status: "blocked", error: { code, message }, durationMs: Date.now() - started }
}

export function timeoutResult(message: string, started: number, evidence?: string[]): QAToolResult<never> {
  return { status: "timeout", error: { code: "timeout", message }, evidence, durationMs: Date.now() - started }
}

export function cancelledResult(message: string, started: number): QAToolResult<never> {
  return { status: "cancelled", error: { code: "cancelled", message }, durationMs: Date.now() - started }
}
