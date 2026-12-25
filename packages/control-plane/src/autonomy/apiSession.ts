import { writeFile } from "node:fs/promises"
import { join } from "node:path"
import { ApiSpecRunSchema, runApiSpecificationTests, type ApiSpecRunInput, type ToolExecutionContext } from "@uta/tools"

/** A contract target uses the engine's discovery and planning pass, without starting a UI driver. */
export async function runAutonomousApiSession(ctx: ToolExecutionContext, options: ApiSpecRunInput) {
  const input = ApiSpecRunSchema.parse({ ...options, persist: true })
  const result = await runApiSpecificationTests(ctx, input)
  if (!result.data || result.status !== "success") {
    throw new Error(result.error?.message ?? "API session could not start")
  }
  const api = result.data
  const counts = api.counters
  const verified = api.status === "completed" && counts.assertions > 0 &&
    counts.assertionsPassed === counts.assertions && counts.testsExecuted > 0 &&
    counts.testsSkipped + counts.testsBlocked + counts.testsErrored + counts.testsFailed === 0 &&
    api.coverage.every(operation => operation.tested) && api.confirmed === 0
  const report = {
    sessionId: api.runId,
    platform: "api",
    objective: api.objective,
    objectiveCompleted: verified,
    status: api.confirmed || counts.testsFailed ? "FAILED" : verified ? "PASSED" : "INCOMPLETE",
    summary: api.summary,
    api,
  }
  await writeFile(join(api.artifacts.dir, "autonomous-report.json"), JSON.stringify(report, null, 2) + "\n")
  return report
}
