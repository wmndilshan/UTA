import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll } from "vitest"

/**
 * Disposable directories for tests. Every directory made through `tempDir` is removed
 * when the test file that made it ends, whether its tests passed, failed, or never ran
 * because a `beforeAll` threw. vitest isolates test files, so this module (and its
 * `afterAll`) is evaluated once per file that imports it.
 *
 * Create directories inside a test or a hook, never at a module's top level or directly
 * in a `describe` body: a file that throws while it is still being collected never
 * reaches its teardown, and that directory would be left behind.
 */
const created: string[] = []

afterAll(() => {
  for (const dir of created.splice(0)) {
    try {
      // Windows releases handles (git children, file watchers, AV scans) shortly after a test ends,
      // so a single rmSync can fail with EPERM. Retry briefly; cleanup must not fail the suite.
      rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
    } catch (error) {
      console.warn(`[tempDir] could not remove ${dir}: ${String(error)}`)
    }
  }
})

/** A new empty directory under the OS temp dir, named `<prefix>` + random suffix. */
export function tempDir(prefix = "uta-"): string {
  const dir = mkdtempSync(join(tmpdir(), prefix.endsWith("-") ? prefix : `${prefix}-`))
  created.push(dir)
  return dir
}

/** Puts a directory made elsewhere (see `materializeFixture`) under this same teardown. */
export function disposeWithTestFile(dir: string): string {
  created.push(dir)
  return dir
}
