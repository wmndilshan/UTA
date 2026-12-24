import { suite } from "./vitest.config"

// Ground-truth benchmarks. Collected only by `pnpm test:benchmark` (and check:all); each one
// fails with [BLOCKED] when its authored ground-truth file is missing.
export default suite(["**/*.benchmark.test.ts"], { offline: true })
