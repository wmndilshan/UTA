import { execFileSync } from "node:child_process"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { beforeAll, describe, expect, it } from "vitest"
import { runQaToolWorkflow } from "../src/autonomy/toolOrchestration"

const FIXTURE = join(process.cwd(), "fixtures/phase13/a-node-api")

describe("Phase 13 tool orchestration", () => {
  beforeAll(() => {
    execFileSync("bash", [join(process.cwd(), "fixtures/phase13/scripts/setup-git-fixtures.sh")], { stdio: "pipe" })
  })

  it("runs discover → git → test → memory without crashing on failing tests", async () => {
    const stateDir = mkdtempSync(join(tmpdir(), "uta-orch-cp-"))
    const report = await runQaToolWorkflow({
      workspaceRoot: FIXTURE,
      stateDir,
      repositoryId: FIXTURE,
      objective: "investigate payment tests",
      executeTests: true,
      allowInteractiveApproval: false,
    })
    expect(report.steps.length).toBeGreaterThan(3)
    expect(report.discovery).toBeTruthy()
    expect(report.testExecution).toBeTruthy()
    const execute = report.steps.find(s => s.tool === "test_execute")
    expect(execute?.status).toBe("success")
  }, 90_000)
})
