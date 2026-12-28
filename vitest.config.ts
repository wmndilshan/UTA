import { defineConfig } from "vitest/config"

/**
 * One suite is one set of files, and which files a suite collects is decided here, not by
 * whoever runs it:
 *
 *   *.test.ts             deterministic, offline         pnpm test / pnpm check
 *   *.smoke.test.ts       deterministic, needs Chromium  pnpm test / pnpm check
 *   *.live.test.ts        calls the paid OpenAI API      pnpm test:live only
 *   *.benchmark.test.ts   needs authored ground truth    pnpm test:benchmark only
 *
 * The default export is the deterministic gate. It never collects the live or benchmark
 * files, and it loads vitest.offline.ts so a test cannot reach a non-loopback host.
 *
 * It also collects the evaluation harness under eval/, whose tests only guard the evaluation
 * dataset itself (frozen inputs, evaluator isolation, differential oracles against loopback
 * servers). Running UTA against that dataset is not a test and is done by the harness scripts.
 */
export function suite(include: string[], options: { exclude?: string[]; offline?: boolean } = {}) {
  return defineConfig({
    test: {
      include,
      // Always explicit: pnpm symlinks every workspace package into node_modules, and a `**/`
      // pattern would otherwise collect each test once per copy of its package.
      exclude: ["**/node_modules/**", "**/dist/**", ...(options.exclude ?? [])],
      testTimeout: 60_000,
      // beforeAll hooks materialize fixture copies with a script that shells out to git; that is
      // well under a second on Linux/macOS but can exceed 10s on Windows with a slow disk.
      hookTimeout: 60_000,
      pool: "forks",
      // The prebuilt Swift grammar needs V8's baseline wasm compiler on Node 24.
      poolOptions: { forks: { execArgv: ["--liftoff-only"] } },
      ...(options.offline ? { setupFiles: ["vitest.offline.ts"] } : {}),
    },
  })
}

export default suite(["packages/*/test/**/*.test.ts", "apps/*/test/**/*.test.ts", "eval/defect-benchmark/harness/**/*.test.ts"], {
  exclude: [
    // Opt-in suites only: paid LLM calls and ground-truth benchmarks.
    "**/*.live.test.ts",
    "**/*.benchmark.test.ts",
  ],
  offline: true,
})
