import { execFileSync } from "node:child_process"
import { join } from "node:path"
import { disposeWithTestFile } from "./tempDir"

/**
 * A disposable copy of a fixture phase (phase13 | phase14) with its setup already run, made
 * by `fixtures/scripts/materialize.sh` and removed when the test file ends. The setup scripts
 * rewrite sources and re-init nested git repos, so they must never run against the
 * checked-in fixtures.
 *
 * Call it inside a test or a hook, for the same reason as `tempDir`.
 */
export function materializeFixture(phase: "phase13" | "phase14"): string {
  const script = join(process.cwd(), "fixtures/scripts/materialize.sh")
  return disposeWithTestFile(execFileSync("bash", [script, phase], { encoding: "utf8" }).trim())
}
