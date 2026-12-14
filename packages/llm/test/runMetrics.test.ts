import { describe, expect, it } from "vitest"
import { RunMetrics, estimateCostUsd, metricsFromUsage } from "../src/runMetrics"

describe("RunMetrics", () => {
  it("estimates cost from token counts", () => {
    expect(estimateCostUsd(1_000_000, 0)).toBeCloseTo(0.28, 5)
    expect(estimateCostUsd(0, 1_000_000)).toBeCloseTo(0.42, 5)
  })

  it("summarizes usage and phase buckets", () => {
    const metrics = new RunMetrics({ calls: 0 })
    metrics.setPhase("plan")
    metrics.usage.calls += 2
    metrics.usage.inputTokens = 100
    metrics.usage.outputTokens = 50
    metrics.noteTokens(60, 30)
    metrics.noteTokens(40, 20)
    metrics.setPhase("verify")
    const summary = metrics.summary(3)
    expect(summary.llmCalls).toBe(2)
    expect(summary.skillReplays).toBe(3)
    expect(summary.inputTokens).toBe(100)
    expect(summary.outputTokens).toBe(50)
    expect(summary.byPhase?.plan?.llmCalls).toBe(2)
    expect(summary.estimatedCostUsd).toBeGreaterThan(0)
    expect(summary.durationMs).toBeGreaterThanOrEqual(0)
  })

  it("builds report metrics from LlmUsage", () => {
    const summary = metricsFromUsage({ calls: 4, inputTokens: 10, outputTokens: 5 }, 1, Date.now() - 100)
    expect(summary).toMatchObject({ llmCalls: 4, skillReplays: 1, inputTokens: 10, outputTokens: 5 })
    expect(summary.durationMs).toBeGreaterThanOrEqual(100)
  })
})
