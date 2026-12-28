/**
 * Acceptance: investigation must run through the public orchestration entry
 * (runQaToolWorkflow with investigate objective), not only the helper directly.
 */
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { beforeAll, describe, expect, it } from "vitest"
import { tempDir } from "../../tools/test/tempDir"
import { materializeFixture } from "../../tools/test/materializeFixture"
import { runQaToolWorkflow } from "../src/autonomy/toolOrchestration"

// Disposable copy, made in beforeAll rather than here: a throw during collection skips teardown.
let root = ""

describe("public orchestration entry", () => {
  beforeAll(() => {
    root = materializeFixture("failure-investigation")
  }, 120_000)

  it("runQaToolWorkflow delegates investigate objectives to failure investigation", async () => {
    const workspace = join(root, "c-git-regression")
    const baseline = readFileSync(join(workspace, ".baseline-sha"), "utf8").trim()
    const stateDir = tempDir("uta-p14-orch-")
    const report = await runQaToolWorkflow({
      workspaceRoot: workspace,
      stateDir,
      repositoryId: workspace,
      objective: "Investigate why the tests are failing and identify relevant code changes",
      executeTests: true,
      baselineRevision: baseline,
      compareBaseline: true,
    })
    expect(report.investigation).toBeTruthy()
    expect(report.investigation!.failures.length).toBeGreaterThan(0)
    expect(report.investigation!.steps.length).toBeGreaterThan(3)
    expect(report.testExecution).toBeTruthy()
  }, 180_000)
})
