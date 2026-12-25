import { mkdirSync, writeFileSync, readFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { pathToFileURL } from "node:url"
import { resolveInWorkspace, type NormalizedFailure } from "@uta/tools"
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
        `# expected=${JSON.stringify(failure.expected)} actual=${JSON.stringify(failure.actual)}`,
        `import pytest`,
        ``,
        `@pytest.mark.regression`,
        `def test_regression_${i + 1}():`,
        `    """Reproduces observed failure; fill import with project module under test."""`,
        `    # Supporting evidence excerpt:`,
        `    # ${failure.rawExcerpt.split("\n")[0]?.slice(0, 120) ?? ""}`,
        `    pytest.skip("Regression requires a verified source binding")`,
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
      `import { describe, it } from "node:test"`,
      `// Regression for: ${JSON.stringify(failure.testName)}`,
      `// signature=${failure.signature} category=${failure.category}`,
      `// sourceHints=${JSON.stringify(failure.sourceHints.slice(0, 3))}`,
      ``,
      `describe("regression:${failure.signature}", () => {`,
      `  it.skip(${JSON.stringify("Source binding required for " + fn)}, () => {`,
      `    // Expected from failing run: ${JSON.stringify(failure.expected ?? "unknown")}`,
      `    // Actual from failing run: ${JSON.stringify(failure.actual ?? "unknown")}`,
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

/** Bind only direct, literal numeric assertions from the failing stack frame. */
export function bindNumericAssertion(workspace: string, dir: string, failure: NormalizedFailure): RegressionArtifact | undefined {
  for (const frame of failure.sourceHints) {
    if (!frame.line || !/\.(test|spec)\.js$/.test(frame.file)) continue
    const file = resolveInWorkspace(workspace, frame.file)
    if (!file.ok) continue
    let source: string
    try { source = readFileSync(file.path, "utf8") } catch { continue }
    const line = source.split(/\r?\n/)[frame.line - 1]?.trim()
    const call = line?.match(/^assert\.(?:equal|strictEqual)\(([a-zA-Z_]\w*)\(([^()]*)\),\s*(-?\d+(?:\.\d+)?)\);?$/)
    if (!call) continue
    const args = call[2]!.split(",").map(value => value.trim())
    if (!args.every(value => /^-?\d+(?:\.\d+)?$/.test(value) && Number.isFinite(Number(value)))) continue
    const expected = Number(call[3])
    if (!Number.isFinite(expected) || (failure.expected !== undefined && Number(failure.expected) !== expected)) continue
    const imports = source.matchAll(/^import\s*\{\s*(\w+)\s*\}\s*from\s*["'](\.\.?\/[\w./-]+\.js)["'];?\s*$/gm)
    const binding = Array.from(imports).find(match => match[1] === call[1])
    if (!binding) continue
    const module = resolveInWorkspace(workspace, resolve(dirname(file.path), binding[2]!))
    if (!module.ok) continue
    return synthesizeNumericApiRegression({
      artifactDir: dir, modulePath: pathToFileURL(module.path).href,
      exportName: call[1]!, args: args.map(Number), expected, failure,
    })
  }
  return undefined
}
