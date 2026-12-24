#!/usr/bin/env node
// pnpm check:all. Runs every gate in turn and reports each one, instead of stopping at the
// first failure, so a blocked benchmark does not hide the result of the live suite.
// The gate list mirrors the scripts in package.json: check = typecheck + lint:arch + test.
import { spawnSync } from "node:child_process"

const gates = [
  ["typecheck", ["run", "typecheck"], ""],
  ["lint:arch", ["run", "lint:arch"], ""],
  ["test", ["run", "test"], "deterministic and offline"],
  ["test:benchmark", ["run", "test:benchmark"], "needs authored ground truth"],
  ["test:live", ["run", "test:live"], "calls the paid OpenAI API"],
]

console.log("check:all runs test:live, which calls the paid OpenAI API whenever OPENAI_API_KEY is set.\n")

const results = []
for (const [name, args, note] of gates) {
  console.log(`\n▶ pnpm ${args.join(" ")}${note ? `  (${note})` : ""}`)
  const startedAt = Date.now()
  const { status } = spawnSync("pnpm", args, { stdio: "inherit", shell: process.platform === "win32" })
  results.push({ name, passed: status === 0, seconds: Math.round((Date.now() - startedAt) / 1000) })
}

console.log("\n=== check:all summary ===")
for (const { name, passed, seconds } of results) {
  console.log(`${passed ? "PASS" : "FAIL"}  ${name.padEnd(16)} ${seconds}s`)
}
process.exit(results.every(result => result.passed) ? 0 : 1)
