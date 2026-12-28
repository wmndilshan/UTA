import { execFileSync } from "node:child_process"
import { join } from "node:path"
import { disposeWithTestFile } from "./tempDir"

/** Workspace fixture suites that carry their own git setup script. */
export type WorkspaceFixtureSuite = "tool-orchestration" | "failure-investigation"

/**
 * A disposable copy of a workspace fixture suite with its setup already run, made by
 * `fixtures/scripts/materialize.sh` and removed when the test file ends. The setup scripts
 * rewrite sources and re-init nested git repos, so they must never run against the
 * checked-in fixtures.
 *
 * Call it inside a test or a hook, for the same reason as `tempDir`.
 */
export function materializeFixture(suite: WorkspaceFixtureSuite): string {
  const script = join(process.cwd(), "fixtures/scripts/materialize.sh")
  return disposeWithTestFile(execFileSync("bash", [script, suite], { encoding: "utf8" }).trim())
}
