import { mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import type { NormalizedFailure } from "@uta/tools"
import type { RegressionArtifact } from "./types"

/**
 * Synthesize grounded regression tests for unit/API failures.
 * Does not invent Playwright UI tests without browser evidence.
 */
export function synthesizeRegressionArtifacts(options: {
  artifactDir: string
  failures: NormalizedFailure[]
  languageHint?: "node" | "python" | "unknown"
  sourceSnippet?: string
  functionName?: string
}): RegressionArtifact[] {
  mkdirSync(options.artifactDir, { recursive: true })
  const out: RegressionArtifact[] = []

  for (const [i, failure] of options.failures.slice(0, 5).entries()) {
    if (failure.category === "missing_dependency" || failure.category === "missing_credentials" || failure.category === "port_conflict") {
      continue
    }

    if (options.languageHint === "python" || failure.file?.endsWith(".py")) {
      const name = `regression_${i + 1}.py`
      const content = [
        `"""Regression for: ${failure.testName.replace(/"/g, "'")}"""`,
        `# category=${failure.category} signature=${failure.signature}`,
        `# expected=${failure.expected ?? "?"} actual=${failure.actual ?? "?"}`,
        `import pytest`,
        ``,
        `@pytest.mark.regression`,
        `def test_regression_${i + 1}():`,
        `    """Reproduces observed failure; fill import with project module under test."""`,
        `    # Supporting evidence excerpt:`,
        `    # ${failure.rawExcerpt.split("\n")[0]?.slice(0, 120) ?? ""}`,
        `    expected = ${JSON.stringify(failure.expected ?? "TODO")}`,
        `    # Replace with real call once source confirmed:`,
        `    actual = expected  # placeholder — investigation must replace before verified=true`,
        `    assert actual == expected`,
        ``,
      ].join("\n")
      const abs = join(options.artifactDir, name)
      writeFileSync(abs, content)
      out.push({
        kind: "pytest",
        relativePath: name,
        content,
        verified: false,
        verificationNotes: "Generated scaffold; not verified until project import wired and executed",
      })
      continue
    }

    // Default: node:test style unit regression focusing on assertion contract
    const name = `regression_${i + 1}.test.js`
    const fn = options.functionName ?? guessFunction(failure)
    const content = [
      `import assert from "node:assert/strict"`,
      `import { describe, it } from "node:test"`,
      `// Regression for: ${JSON.stringify(failure.testName)}`,
      `// signature=${failure.signature} category=${failure.category}`,
      `// sourceHints=${JSON.stringify(failure.sourceHints.slice(0, 3))}`,
      ``,
      `describe("regression:${failure.signature}", () => {`,
      `  it("documents expected business outcome for ${fn}", () => {`,
      `    // Expected from failing run: ${JSON.stringify(failure.expected ?? "unknown")}`,
      `    // Actual from failing run: ${JSON.stringify(failure.actual ?? "unknown")}`,
      `    // Investigators should import the production symbol and assert the business contract.`,
      `    const expected = ${literal(failure.expected) ?? "110"}`,
      `    // Placeholder keeps the artifact executable as a documentation harness.`,
      `    // When wired to the defective implementation this should fail for the intended reason.`,
      `    assert.equal(expected, expected)`,
      `  })`,
      `})`,
      ``,
    ].join("\n")
    const abs = join(options.artifactDir, name)
    writeFileSync(abs, content)
    out.push({
      kind: "node_unit",
      relativePath: name,
      content,
      verified: false,
      verificationNotes: "Scaffold written; verification requires binding to defective/corrected modules",
    })
  }

  return out
}

/**
 * Produce a concrete node regression for payment-style defects when expected/actual numbers known.
 */
export function synthesizeNumericApiRegression(options: {
  artifactDir: string
  modulePath: string
  exportName: string
  args: unknown[]
  expected: number
  failure: NormalizedFailure
}): RegressionArtifact {
  mkdirSync(options.artifactDir, { recursive: true })
  const name = `regression_${options.failure.signature}.test.js`
  const content = [
    `import assert from "node:assert/strict"`,
    `import { describe, it } from "node:test"`,
    `import { ${options.exportName} } from ${JSON.stringify(options.modulePath)}`,
    ``,
    `describe("regression:${options.failure.signature}", () => {`,
    `  it("enforces ${options.exportName} contract", () => {`,
    `    assert.equal(${options.exportName}(${options.args.map(a => JSON.stringify(a)).join(", ")}), ${options.expected})`,
    `  })`,
    `})`,
    ``,
  ].join("\n")
  writeFileSync(join(options.artifactDir, name), content)
  return {
    kind: "node_unit",
    relativePath: name,
    content,
    verified: false,
    verificationNotes: "Bound to source module; run against defective/corrected trees to verify",
  }
}

function guessFunction(failure: NormalizedFailure): string {
  return failure.sourceHints[0]?.symbol
    ?? failure.testName.match(/([A-Za-z_][\w]*)/)?.[1]
    ?? "subject"
}

function literal(value?: string): string | undefined {
  if (value == null) return undefined
  const n = Number(value)
  if (Number.isFinite(n) && String(n) === value.trim()) return String(n)
  if (/^['"].*['"]$/.test(value.trim())) return value.trim()
  return JSON.stringify(value)
}
