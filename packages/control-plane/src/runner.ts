import { randomUUID } from "node:crypto"
import { mkdirSync } from "node:fs"
import { dirname } from "node:path"
import { Command, MemorySaver, type BaseCheckpointSaver } from "@langchain/langgraph"
import { SqliteSaver } from "@langchain/langgraph-checkpoint-sqlite"
import {
  overallStatus,
  type ArtifactRef,
  type DeviceDriver,
  type HumanChannel,
  type HumanRequest,
  type HumanResponse,
  type RunMode,
  type RunReport,
  type StepReport,
  type TestIR,
} from "@uta/core"
import { metricsFromUsage, type LlmUsage, type ModelTiers } from "@uta/llm"
import { buildRunGraph, type RunEvent, type RunStateValue } from "./graph"
import { withReadOnlyGuard } from "./readOnlyGuard"
import { safeDefaultAnswer } from "./humanTimeout"
import type { SkillStore } from "./planning/skills"

export interface RunOptions {
  ir: TestIR
  driver: DeviceDriver
  appId: string
  runId?: string
  mode?: RunMode
  allowDestructive?: boolean
  /** When true, every action is checked against the read-only execution policy. */
  readOnly?: boolean
  human?: HumanChannel
  tiers?: ModelTiers
  skills?: SkillStore
  screenshots?: boolean
  maxAttempts?: number
  /** Verification re-check window, default 8000 ms. */
  verifyTimeoutMs?: number
  /** Let recovery close covering pop-ups (default true; each one is recorded). */
  dismissOverlays?: boolean
  /** SQLite file for checkpoints; omitted = in-memory. */
  checkpointPath?: string
  /** Continue an interrupted run (same runId + checkpointPath) instead of starting fresh. */
  resume?: boolean
  /** Leave the driver running (the caller started it and will stop it). */
  externalDriver?: boolean
  onEvent?: (event: RunEvent) => void
}

/** Without a person, interrupts resolve to the safe answer. */
function unattendedAnswer(request: HumanRequest): HumanResponse {
  return safeDefaultAnswer(request, "no reviewer available")
}

export async function runCase(options: RunOptions): Promise<RunReport> {
  const runId = options.runId ?? randomUUID()
  const mode = options.mode ?? "review-destructive"
  const usage: LlmUsage = { calls: 0 }
  const startedAtMs = Date.now()
  const startedAt = new Date(startedAtMs).toISOString()
  // SQLite creates the file but not its folder, which is missing on a first run.
  if (options.checkpointPath) mkdirSync(dirname(options.checkpointPath), { recursive: true })
  const checkpointer: BaseCheckpointSaver = options.checkpointPath ? SqliteSaver.fromConnString(options.checkpointPath) : new MemorySaver()
  const stepTransitions = new Map<number, { preObs?: import("@uta/core").Observation; postObs?: import("@uta/core").Observation }>()
  const driver = options.readOnly ? withReadOnlyGuard(options.driver) : options.driver
  const graph = buildRunGraph({
    ir: options.ir,
    driver,
    mode,
    allowDestructive: options.allowDestructive ?? false,
    readOnly: options.readOnly,
    interactive: Boolean(options.human),
    appId: options.appId,
    tiers: options.tiers,
    skills: options.skills,
    screenshots: options.screenshots ?? true,
    maxAttempts: options.maxAttempts ?? 3,
    verifyTimeoutMs: options.verifyTimeoutMs ?? 8_000,
    dismissOverlays: options.dismissOverlays ?? true,
    usage,
    log: event => options.onEvent?.(event),
    stepTransitions,
  }).compile({ checkpointer })
  const config = { configurable: { thread_id: runId }, recursionLimit: 1000 }

  let artifacts: ArtifactRef[] = []
  let values: RunStateValue | undefined
  let error: string | undefined
  try {
    if (!options.externalDriver) await options.driver.start()
    let input: unknown = options.resume ? null : {}
    for (;;) {
      await graph.invoke(input as never, config)
      const snapshot = await graph.getState(config)
      values = snapshot.values as RunStateValue
      const pending = snapshot.tasks.flatMap(task => task.interrupts ?? [])
      if (pending.length === 0) break
      const request = pending[0]!.value as HumanRequest
      const answer = options.human ? await options.human.ask(request) : unattendedAnswer(request)
      input = new Command({ resume: answer })
    }
  } catch (caught) {
    error = String(caught instanceof Error ? caught.stack ?? caught.message : caught)
    const snapshot = await graph.getState(config).catch(() => undefined)
    values = (snapshot?.values as RunStateValue | undefined) ?? values
  } finally {
    if (!options.externalDriver) artifacts = await options.driver.stop().catch(() => [])
  }

  const steps: StepReport[] = [...(values?.steps ?? [])]
  if (values?.current && !steps.some(step => step.index === values!.current!.index)) {
    steps.push({ ...values.current, status: error ? "failed" : values.current.status, error: error ?? values.current.error, endedAt: new Date().toISOString() })
  }
  for (const step of options.ir.steps) {
    if (!steps.some(report => report.index === step.index)) {
      steps.push({ index: step.index, description: step.description, status: "skipped", assertions: [], approvals: [], attempts: 0, recoveries: [], startedAt: new Date().toISOString() })
    }
  }
  steps.sort((a, b) => a.index - b.index)
  for (const step of steps) {
    const transition = stepTransitions.get(step.index)
    if (!transition) continue
    if (!step.preObservation && transition.preObs) step.preObservation = transition.preObs
    if (!step.postObservation && transition.postObs) step.postObservation = transition.postObs
  }
  // Stopped before any step ran (e.g. setup refused) → blocked, not merely incomplete.
  const status = error ? "error" : values?.stopReason && values.steps.length === 0 ? "blocked" : overallStatus(steps)
  const passed = steps.filter(step => step.status === "passed").length
  const summary = error
    ? `run error: ${error.split("\n")[0]}`
    : `${passed}/${steps.length} steps passed${values?.stopReason ? ` — ${values.stopReason}` : ""}`
  return {
    runId,
    caseKey: options.ir.caseKey,
    title: options.ir.title,
    platform: options.driver.platform,
    appId: options.appId,
    mode,
    status,
    summary,
    steps,
    artifacts,
    startedAt,
    endedAt: new Date().toISOString(),
    metrics: metricsFromUsage(usage, values?.skillReplays ?? 0, startedAtMs),
  }
}
