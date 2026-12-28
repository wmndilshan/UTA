import { join } from "node:path"
import { beforeAll, describe, expect, it } from "vitest"
import { tempDir } from "../../tools/test/tempDir"
import { materializeFixture } from "../../tools/test/materializeFixture"
import { runQaToolWorkflow } from "../src/autonomy/toolOrchestration"

// Disposable copy, made in beforeAll rather than here: a throw during collection skips teardown.
let root = ""
let fixture = ""

describe("Workspace tool orchestration", () => {
  beforeAll(() => {
    root = materializeFixture("tool-orchestration")
    fixture = join(root, "a-node-api")
  })

  it("runs discover → git → test → memory without crashing on failing tests", async () => {
    const stateDir = tempDir("uta-orch-cp-")
    const report = await runQaToolWorkflow({
      workspaceRoot: fixture,
      stateDir,
      repositoryId: fixture,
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
