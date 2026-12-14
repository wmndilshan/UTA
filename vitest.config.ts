import { defineConfig } from "vitest/config"

export default defineConfig({
  test: {
    include: ["packages/*/test/**/*.test.ts", "apps/*/test/**/*.test.ts"],
    testTimeout: 60_000,
    pool: "forks",
    // The prebuilt Swift grammar needs V8's baseline wasm compiler on Node 24.
    poolOptions: { forks: { execArgv: ["--liftoff-only"] } },
  },
})
