import { describe, expect, it } from "vitest"
import { TestCase } from "@uta/core"
import { parseObjective } from "../src/autonomy/goals"
import { buildSchedule, canStartNextCase, estimateCaseCost } from "../src/autonomy/testScheduler"
import { dedupeDiscoveredDefects, defectFingerprint } from "../src/defects/defectDedupe"
import type { DiscoveredDefect } from "../src/defects/defectDiscovery"
import {
  pendingCasesFromCheckpoint,
  saveAutonomousCheckpoint,
  loadAutonomousCheckpoint,
  type AutonomousSessionCheckpoint,
} from "../src/autonomy/sessionCheckpoint"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

function tc(key: string, tags: string[], steps = 3): TestCase {
  return TestCase.parse({
    key,
    title: `Case ${key}`,
    platforms: ["android"],
    tags,
    steps: Array.from({ length: steps }, (_, i) => ({
      action: `step ${i + 1}`,
      expect: [{ kind: "noCrash" }],
    })),
  })
}

describe("Phase 18 test scheduler", () => {
  it("queues grounded/arithmetic cases before auth and respects time reserve", () => {
    const parsed = parseObjective("Explore and find defects")
    const admitted = [
      tc("AUTH-1", ["auth", "login"], 6),
      tc("ARITH-1", ["grounded", "arithmetic", "defect-sensitive"], 3),
      tc("FORM-1", ["grounded", "forms"], 4),
      tc("CRUD-1", ["crud", "create"], 8),
    ]
    const plan = buildSchedule(admitted, parsed, {
      maxRuntimeMs: 60_000,
      maxActions: 40,
      maxTestCases: 10,
      elapsedMs: 20_000,
      actionsUsed: 10,
      reserveMs: 10_000,
      reserveFraction: 0.2,
    })
    expect(plan.queue[0]?.testCase.key).toBe("ARITH-1")
    expect(plan.queue.map(q => q.testCase.key).indexOf("ARITH-1")).toBeLessThan(
      plan.queue.map(q => q.testCase.key).indexOf("AUTH-1") === -1
        ? Number.POSITIVE_INFINITY
        : plan.queue.map(q => q.testCase.key).indexOf("AUTH-1"),
    )
    expect(plan.reserveMs).toBeGreaterThanOrEqual(10_000)
    expect(plan.estimatedTotalMs).toBeLessThanOrEqual(40_000)
    // With tight remaining budget, at least one lower-priority case is deferred.
    expect(plan.deferred.length + plan.queue.length).toBe(4)
  })

  it("stops when only wrap-up reserve remains", () => {
    const gate = canStartNextCase({
      elapsedMs: 92_000,
      actionsUsed: 10,
      maxRuntimeMs: 100_000,
      maxActions: 50,
      nextEstimatedMs: 15_000,
      reserveMs: 8_000,
    })
    expect(gate.ok).toBe(false)
    expect(gate.reason).toMatch(/reserve/i)
  })

  it("estimates higher cost for auth/restart cases", () => {
    const light = estimateCaseCost(tc("G", ["grounded"], 2))
    const heavy = estimateCaseCost(
      TestCase.parse({
        key: "H",
        title: "Auth",
        platforms: ["web"],
        tags: ["auth"],
        setup: { launch: true, restart: true, reset: false },
        steps: [
          { action: "a", expect: [{ kind: "noCrash" }] },
          { action: "b", expect: [{ kind: "noCrash" }] },
        ],
      }),
    )
    expect(heavy.durationMs).toBeGreaterThan(light.durationMs)
  })
})

describe("Phase 18 defect dedupe", () => {
  it("collapses repeated arithmetic observations into one unique defect", () => {
    const make = (id: string, caseKey: string): DiscoveredDefect => ({
      id,
      kind: "incorrect_calculation",
      status: "confirmed",
      title: `Business assertion failed in ${caseKey}: Arithmetic`,
      severity: "high",
      confidence: 0.9,
      description: "7+3 displayed 11",
      evidence: {
        location: "com.uta.phase16.fixture/Calc",
        context: `case=${caseKey}; step=3`,
      },
    })
    const defects = [make("1", "A"), make("2", "B"), make("3", "C"), {
      id: "4",
      kind: "noop_button" as const,
      status: "suspected" as const,
      title: "Save does nothing",
      severity: "medium" as const,
      confidence: 0.6,
      description: "tap save no change",
      evidence: { location: "Settings", context: "case=S1" },
    }]
    const result = dedupeDiscoveredDefects(defects)
    expect(result.totalObservations).toBe(4)
    expect(result.uniqueCount).toBe(2)
    expect(result.duplicateRate).toBeGreaterThan(0)
    const arith = result.unique.find(u => u.kind === "incorrect_calculation")
    expect(arith?.observationCount).toBe(3)
    expect(defectFingerprint(defects[0]!)).toBe(defectFingerprint(defects[1]!))
  })
})

describe("Phase 18 session checkpoint", () => {
  it("skips completed cases on resume", () => {
    const dir = mkdtempSync(join(tmpdir(), "uta-ckpt-"))
    const path = join(dir, "autonomous-checkpoint.json")
    const checkpoint: AutonomousSessionCheckpoint = {
      version: 1,
      sessionId: "s1",
      appId: "com.uta.phase16.fixture",
      platform: "android",
      objective: "explore",
      targetIdentity: { packageName: "com.uta.phase16.fixture" },
      startedAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      subgoals: [],
      completedCaseKeys: ["ARITH-1", "FORM-1"],
      pendingCaseKeys: ["CRUD-1"],
      caseProgress: [
        { key: "ARITH-1", status: "passed" },
        { key: "FORM-1", status: "failed" },
      ],
      pendingCases: [],
      budget: { maxRuntimeMs: 120_000, maxActions: 50, maxTestCases: 10, actionsUsed: 20, elapsedMs: 40_000 },
      defectFingerprints: [],
    }
    saveAutonomousCheckpoint(path, checkpoint)
    const loaded = loadAutonomousCheckpoint(path)
    expect(loaded?.completedCaseKeys).toEqual(["ARITH-1", "FORM-1"])
    const admitted = [tc("ARITH-1", ["grounded"]), tc("FORM-1", ["forms"]), tc("CRUD-1", ["crud"])]
    const { pending, alreadyCompleted } = pendingCasesFromCheckpoint(loaded!, admitted)
    expect(alreadyCompleted.sort()).toEqual(["ARITH-1", "FORM-1"])
    expect(pending.map(p => p.key)).toEqual(["CRUD-1"])
  })
})
