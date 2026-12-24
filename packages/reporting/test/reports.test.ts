import { existsSync, mkdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import type { RunReport, StepReport } from "@uta/core"
import { toJUnit, writeRunReport, writeSessionReports } from "../src/reports"
import { tempDir } from "../../tools/test/tempDir"

function step(partial: Partial<StepReport> = {}): StepReport {
  return {
    index: 0,
    description: "open the app",
    status: "passed",
    assertions: [],
    approvals: [],
    attempts: 0,
    recoveries: [],
    startedAt: "2026-01-01T00:00:00.000Z",
    ...partial,
  } as StepReport
}

function report(partial: Partial<RunReport> = {}): RunReport {
  return {
    runId: "run-1",
    caseKey: "CASE-1",
    title: "Search finds a product",
    platform: "web",
    appId: "shop",
    mode: "auto",
    status: "passed",
    summary: "all steps passed",
    steps: [step()],
    artifacts: [],
    startedAt: "2026-01-01T00:00:00.000Z",
    endedAt: "2026-01-01T00:00:02.000Z",
    metrics: { llmCalls: 0, skillReplays: 0, estimatedCostUsd: 0.25 },
    ...partial,
  } as RunReport
}

describe("toJUnit", () => {
  it("counts failures and skips and escapes XML characters", () => {
    const xml = toJUnit([
      report({ caseKey: "A<B>", title: `breaks "xml" & 'xml'`, status: "passed" }),
      report({ caseKey: "F", status: "failed", summary: "boom", steps: [step({ status: "failed", error: "no <exit>" })] }),
      report({ caseKey: "S", status: "blocked", summary: "needs approval" }),
    ])
    expect(xml).toContain('tests="3"')
    expect(xml).toContain('failures="1"')
    expect(xml).toContain('skipped="1"')
    expect(xml).toContain("A&lt;B&gt;")
    expect(xml).toContain("&quot;xml&quot; &amp; &apos;xml&apos;")
    expect(xml).toContain("<failure")
    expect(xml).toContain("<skipped")
    expect(xml).not.toContain("no <exit>")
  })
})

describe("writeRunReport", () => {
  it("writes json, junit and html for one case", () => {
    const dir = tempDir("uta-reporting-test-")
    const files = writeRunReport(report(), dir)
    expect(existsSync(files.json)).toBe(true)
    expect(existsSync(files.junit)).toBe(true)
    expect(existsSync(files.html)).toBe(true)
    const parsed = JSON.parse(readFileSync(files.json, "utf8")) as RunReport
    expect(parsed.caseKey).toBe("CASE-1")
    expect(readFileSync(files.html, "utf8")).toContain("Search finds a product")
  })
})

describe("writeSessionReports", () => {
  it("writes aggregate junit + index html referencing per-case pages", () => {
    const root = tempDir("uta-reporting-test-")
    const reports = [
      report({ caseKey: "CASE-2", status: "failed", summary: "assert failed" }),
      report({ caseKey: "CASE-1", status: "passed" }),
    ]
    for (const item of reports) writeRunReport(item, join(root, "cases", item.caseKey.replace(/[^A-Za-z0-9_.-]/g, "_")))
    const files = writeSessionReports(reports, root)

    expect(readFileSync(files.junit, "utf8")).toContain('tests="2"')
    expect(readFileSync(files.junit, "utf8")).toContain('failures="1"')

    const index = readFileSync(files.index, "utf8")
    expect(index).toContain("cases/CASE-1/report.html")
    expect(index).toContain("cases/CASE-2/report.html")
    // failed cases are listed before passed ones
    expect(index.indexOf("CASE-2")).toBeLessThan(index.indexOf("CASE-1"))
    expect(index).toContain("2 cases")
    expect(existsSync(join(root, "cases", "CASE-1", "report.html"))).toBe(true)
  })
})
