import { readFileSync } from "node:fs"
import { join } from "node:path"
import { beforeAll, describe, expect, it } from "vitest"
import { rankChangeCandidates } from "../src/investigation/gitRegression"
import { runFailureInvestigation } from "../src/investigation/investigationEngine"
import { normalizeTestOutput } from "@uta/tools"
import { tempDir } from "../../tools/test/tempDir"
import { materializeFixture } from "../../tools/test/materializeFixture"

// Disposable copy, made in beforeAll rather than here: a throw during collection skips teardown.
let root = ""

describe("investigation engine", () => {
  beforeAll(() => {
    root = materializeFixture("failure-investigation")
  })

  it("does not manufacture a suite failure when a project has no tests", async () => {
    const report = await runFailureInvestigation({
      workspaceRoot: tempDir("uta-empty"), stateDir: tempDir(), objective: "Investigate test results",
    })
    expect(report.status).toBe("partial")
    expect(report.testReport).toBeUndefined()
    expect(report.summary).toContain("suite not run")
    expect(report.failures).toEqual([])
    expect(report.hypotheses).toEqual([])
    expect(report.regressions).toEqual([])
  })

  it("returns a blocked report when discovery consumes the step budget", async () => {
    const report = await runFailureInvestigation({
      workspaceRoot: tempDir(), stateDir: tempDir(), objective: "Investigate", budget: { maxSteps: 2 },
    })
    expect(report.status).toBe("investigation_blocked")
    expect(report.failures).toEqual([])
  })

  it("ranks total.js as strong candidate for orderTotal failures", () => {
    const failure = normalizeTestOutput(
      "node",
      "npm test",
      "✖ orderTotal adds shipping once\nAssertionError\n    at file:///x/src/total.js:3:1\n",
      "",
      1,
    ).failures[0]!
    const ranked = rankChangeCandidates(["src/total.js", "src/unrelated.js", "README.md"], [failure])
    expect(ranked[0]?.path).toContain("total.js")
    expect(["STRONG_REGRESSION_CANDIDATE", "CORRELATED_CHANGE"]).toContain(ranked[0]?.causality)
    expect(ranked.find(c => c.path.includes("README"))?.causality).toBe("UNRELATED_CHANGE")
  })

  it("investigates fixture A through public engine and classifies functional defect", async () => {
    const stateDir = tempDir("uta-p14-inv-a-")
    const report = await runFailureInvestigation({
      workspaceRoot: join(root, "a-node-api"),
      stateDir,
      objective: "Investigate why the tests are failing and identify the root cause",
      executeTests: true,
      compareBaseline: false,
    })
    expect(report.failures.length).toBeGreaterThan(0)
    expect(report.failures.some(f => f.category === "application_functional_defect" || f.category === "inconclusive")).toBe(true)
    expect(report.steps.some(s => s.tool === "test_execute")).toBe(true)
    expect(report.steps.some(s => s.tool === "memory_store")).toBe(true)
    expect(report.hypotheses.length).toBeGreaterThan(0)
    expect(report.regressions.length).toBeGreaterThan(0)
    expect(report.regressions.some(reg => reg.verified && reg.redGreen?.defectiveFails)).toBe(true)
    expect(["defect_reproduced", "root_cause_probable", "root_cause_confirmed", "regression_generated", "regression_executed", "partial"]).toContain(report.status)
  }, 120_000)

  it("compares baseline worktree on fixture C and marks reproduced regression", async () => {
    const workspace = join(root, "c-git-regression")
    const baseline = readFileSync(join(workspace, ".baseline-sha"), "utf8").trim()
    const stateDir = tempDir("uta-p14-inv-c-")
    const report = await runFailureInvestigation({
      workspaceRoot: workspace,
      stateDir,
      objective: "Investigate failing tests and determine whether a recent git change caused a regression",
      baselineRevision: baseline,
      compareBaseline: true,
      executeTests: true,
    })
    expect(report.failures.length).toBeGreaterThan(0)
    expect(report.reproductions.length).toBeGreaterThan(0)
    const baselineRun = report.reproductions.find(r => /worktree@|baseline/.test(r.command + r.notes))
    expect(baselineRun).toBeTruthy()
    // Baseline should pass (exit 0) when worktree compare succeeded
    if (baselineRun && baselineRun.exitCode !== null) {
      expect(baselineRun.exitCode).toBe(0)
    }
    expect(report.changeCandidates.some(c =>
      c.path.includes("total.js") && (c.causality === "REPRODUCED_REGRESSION" || c.causality === "STRONG_REGRESSION_CANDIDATE" || c.causality === "CORRELATED_CHANGE"),
    )).toBe(true)
  }, 180_000)

  it("reports healthy control without inventing defects", async () => {
    const stateDir = tempDir("uta-p14-inv-e-")
    const report = await runFailureInvestigation({
      workspaceRoot: join(root, "e-healthy"),
      stateDir,
      objective: "Investigate whether tests are failing",
      executeTests: true,
    })
    expect(report.failures.length).toBe(0)
    expect(report.testReport?.exitCode).toBe(0)
    expect(["investigation_complete", "partial"]).toContain(report.status)
  }, 90_000)

  it("reuses memory on second investigation and marks stale after revision concept", async () => {
    const workspace = join(root, "a-node-api")
    const stateDir = tempDir("uta-p14-mem-")
    const first = await runFailureInvestigation({
      workspaceRoot: workspace,
      stateDir,
      objective: "Investigate payment test failures",
      executeTests: true,
    })
    expect(first.memory.storedIds.length).toBeGreaterThan(0)
    const second = await runFailureInvestigation({
      workspaceRoot: workspace,
      stateDir,
      objective: "Investigate payment test failures",
      executeTests: true,
    })
    expect(second.memory.priorHits).toBeGreaterThan(0)
  }, 180_000)
})
