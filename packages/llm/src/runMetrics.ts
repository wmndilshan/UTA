import type { LlmUsage } from "./json"

/** USD per 1M tokens. Override with UTA_METRICS_PRICE_IN / UTA_METRICS_PRICE_OUT. */
const PRICE_IN = Number(process.env.UTA_METRICS_PRICE_IN ?? process.env.METRICS_PRICE_IN ?? 0.28)
const PRICE_OUT = Number(process.env.UTA_METRICS_PRICE_OUT ?? process.env.METRICS_PRICE_OUT ?? 0.42)

export interface PhaseMetrics {
  llmCalls: number
  inputTokens: number
  outputTokens: number
  durationMs: number
}

export interface RunMetricsSummary {
  llmCalls: number
  skillReplays: number
  inputTokens: number
  outputTokens: number
  estimatedCostUsd: number
  durationMs: number
  byPhase?: Record<string, PhaseMetrics>
}

/**
 * Thin run cost/timing collector (ported from browser-agent RunMetrics ideas).
 * Wraps LlmUsage and optional phase buckets; no LangChain callback required.
 */
export class RunMetrics {
  readonly usage: LlmUsage
  private readonly startedAt = Date.now()
  private phase = "setup"
  private phaseStarted = Date.now()
  private readonly phases = new Map<string, PhaseMetrics>()

  constructor(usage?: LlmUsage) {
    this.usage = usage ?? { calls: 0 }
  }

  setPhase(phase: string): void {
    this.flushPhase()
    this.phase = phase
    this.phaseStarted = Date.now()
  }

  /** Record tokens for the current phase after an LLM call already counted on usage. */
  noteTokens(inputTokens = 0, outputTokens = 0): void {
    const row = this.phaseRow(this.phase)
    row.llmCalls += 1
    row.inputTokens += inputTokens
    row.outputTokens += outputTokens
  }

  /** Sync phase counters from a shared LlmUsage that was incremented elsewhere. */
  syncFromUsage(previousCalls = 0): void {
    const added = Math.max(0, this.usage.calls - previousCalls)
    if (added === 0) return
    const row = this.phaseRow(this.phase)
    row.llmCalls += added
  }

  summary(skillReplays = 0): RunMetricsSummary {
    this.flushPhase()
    const inputTokens = this.usage.inputTokens ?? 0
    const outputTokens = this.usage.outputTokens ?? 0
    const byPhase = Object.fromEntries(this.phases.entries())
    return {
      llmCalls: this.usage.calls,
      skillReplays,
      inputTokens,
      outputTokens,
      estimatedCostUsd: estimateCostUsd(inputTokens, outputTokens),
      durationMs: Date.now() - this.startedAt,
      byPhase: Object.keys(byPhase).length ? byPhase : undefined,
    }
  }

  private phaseRow(phase: string): PhaseMetrics {
    const existing = this.phases.get(phase)
    if (existing) return existing
    const created: PhaseMetrics = { llmCalls: 0, inputTokens: 0, outputTokens: 0, durationMs: 0 }
    this.phases.set(phase, created)
    return created
  }

  private flushPhase(): void {
    const row = this.phaseRow(this.phase)
    row.durationMs += Date.now() - this.phaseStarted
    this.phaseStarted = Date.now()
  }
}

export function estimateCostUsd(inputTokens: number, outputTokens: number): number {
  return (inputTokens * PRICE_IN + outputTokens * PRICE_OUT) / 1_000_000
}

/** Build report metrics from LlmUsage without requiring phase tracking. */
export function metricsFromUsage(usage: LlmUsage, skillReplays: number, startedAtMs: number): RunMetricsSummary {
  const inputTokens = usage.inputTokens ?? 0
  const outputTokens = usage.outputTokens ?? 0
  return {
    llmCalls: usage.calls,
    skillReplays,
    inputTokens,
    outputTokens,
    estimatedCostUsd: estimateCostUsd(inputTokens, outputTokens),
    durationMs: Math.max(0, Date.now() - startedAtMs),
  }
}
