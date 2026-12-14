/**
 * Phase 14 acceptance: investigation must run through public orchestration entry
 * (runQaToolWorkflow with investigate objective), not only the helper directly.
 */
import { execFileSync } from "node:child_process"
import { mkdtempSync, readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { beforeAll, describe, expect, it } from "vitest"
import { runQaToolWorkflow } from "../src/autonomy/toolOrchestration"

const ROOT = join(process.cwd(), "fixtures/phase14")

describe("Phase 14 public orchestration entry", () => {
  beforeAll(() => {
    execFileSync("bash", [join(ROOT, "scripts/setup-git-fixtures.sh")], { stdio: "pipe" })
  })

  it("runQaToolWorkflow delegates investigate objectives to failure investigation", async () => {
    const workspace = join(ROOT, "c-git-regression")
    const baseline = readFileSync(join(workspace, ".baseline-sha"), "utf8").trim()
    const stateDir = mkdtempSync(join(tmpdir(), "uta-p14-orch-"))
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
