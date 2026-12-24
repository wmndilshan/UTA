import { suite } from "./vitest.config"

// Paid OpenAI calls. Collected only by `pnpm test:live` (and check:all); never by pnpm check.
export default suite(["**/*.live.test.ts"])
