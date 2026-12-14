/**
 * Phase 15: synthesize executable Playwright regressions from API/UI evidence.
 */
import { mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { exportDefectRegressionScript } from "@uta/testgen"
import type { TestStep } from "@uta/core"
import type { CrossLayerFinding } from "./crossLayer"

export function synthesizePlaywrightFromFindings(options: {
  artifactDir: string
  baseUrl: string
  findings: CrossLayerFinding[]
  steps?: TestStep[]
}): Array<{ relativePath: string; content: string; kind: string }> {
  mkdirSync(options.artifactDir, { recursive: true })
  const out: Array<{ relativePath: string; content: string; kind: string }> = []

  for (const [i, finding] of options.findings.slice(0, 5).entries()) {
    const defect = {
      id: `p15-${i + 1}`,
      kind: finding.kind,
      title: finding.summary.slice(0, 120),
      severity: finding.confidence === "CONFIRMED" ? "high" : "medium",
      status: finding.confidence === "CONFIRMED" ? "confirmed" : "suspected",
      description: [...finding.evidence, finding.relatedEndpoint ?? ""].filter(Boolean).join("; "),
    }

    const steps: TestStep[] = options.steps?.length
      ? options.steps
      : [
          {
            action: "Open application under test",
            do: { type: "navigate", url: options.baseUrl },
          },
        ]

    // Prefer role/testId oriented exporter when steps provided
    const content = exportDefectRegressionScript({
      defect,
      reproductionSteps: steps,
      targetUrl: options.baseUrl,
    })
    const name = `playwright_regression_${i + 1}.spec.ts`
    writeFileSync(join(options.artifactDir, name), content)
    out.push({ relativePath: name, content, kind: "playwright" })
  }

  // Also emit a pure API smoke regression (node:test + fetch) for contract findings
  for (const [i, finding] of options.findings.filter(f => f.kind === "api_contract").slice(0, 3).entries()) {
    const endpoint = finding.relatedEndpoint ?? "/"
    const name = `api_regression_${i + 1}.test.js`
    const content = [
      `import assert from "node:assert/strict"`,
      `import { describe, it } from "node:test"`,
      ``,
      `const BASE = process.env.AUT_BASE_URL ?? ${JSON.stringify(options.baseUrl)}`,
      ``,
      `describe(${JSON.stringify(`api regression: ${finding.summary.slice(0, 60)}`)}, () => {`,
      `  it("documents failing contract observation", async () => {`,
      `    const res = await fetch(new URL(${JSON.stringify(endpoint)}, BASE))`,
      `    // Evidence: ${finding.evidence.join(" | ").replace(/\n/g, " ").slice(0, 200)}`,
      `    assert.ok(res.status < 500, "server should not 5xx for this probe")`,
      `  })`,
      `})`,
      ``,
    ].join("\n")
    writeFileSync(join(options.artifactDir, name), content)
    out.push({ relativePath: name, content, kind: "api_http" })
  }

  return out
}
