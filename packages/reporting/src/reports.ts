import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync, existsSync } from "node:fs"
import { join, relative } from "node:path"
import { RunReport, type StepReport } from "@uta/core"

const xml = (value: string) => value.replace(/[<>&"']/g, ch => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;", "'": "&apos;" })[ch]!)
const html = xml

export function toJUnit(reports: RunReport[], suiteName = "universal-testing-agent"): string {
  const cases = reports.map(report => {
    const seconds = (Date.parse(report.endedAt) - Date.parse(report.startedAt)) / 1000
    const name = `${report.caseKey}: ${report.title}`
    const failedStep = report.steps.find(step => step.status !== "passed")
    const detail = failedStep ? stepFailureText(failedStep) : report.summary
    let body = ""
    if (report.status === "failed" || report.status === "error") body = `<failure message="${xml(report.summary)}">${xml(detail)}</failure>`
    else if (report.status !== "passed") body = `<skipped message="${xml(`${report.status.toUpperCase()}: ${report.summary}`)}"/>`
    return `  <testcase classname="${xml(report.platform)}" name="${xml(name)}" time="${seconds.toFixed(2)}">${body}</testcase>`
  })
  const failures = reports.filter(report => report.status === "failed" || report.status === "error").length
  const skipped = reports.filter(report => !["passed", "failed", "error"].includes(report.status)).length
  return `<?xml version="1.0" encoding="UTF-8"?>\n<testsuite name="${xml(suiteName)}" tests="${reports.length}" failures="${failures}" skipped="${skipped}">\n${cases.join("\n")}\n</testsuite>\n`
}

function stepFailureText(step: StepReport): string {
  const failed = step.assertions.filter(result => result.status !== "pass").map(result => `${result.assertion.kind}: ${result.detail}`)
  return [`step ${step.index + 1} ${step.status}: ${step.description}`, step.error, step.result?.failure?.message, ...failed].filter(Boolean).join("\n")
}

const STATUS_COLORS: Record<string, string> = {
  passed: "#1a7f37", failed: "#cf222e", incomplete: "#9a6700", blocked: "#8250df", error: "#cf222e", skipped: "#6e7781",
}

const badge = (status: string) => `<span class="badge" style="background:${STATUS_COLORS[status] ?? "#6e7781"}">${status.toUpperCase()}</span>`

export function toHtml(report: RunReport, runDir: string): string {
  const rows = report.steps.map(step => {
    const assertions = step.assertions.map(result => `<li>${badge(result.status === "pass" ? "passed" : result.status === "fail" ? "failed" : "incomplete")} <code>${html(result.assertion.kind)}</code> ${html(result.detail)} <small>(${result.by})</small></li>`).join("")
    const approvals = step.approvals.map(record => `<li>${html(record.decision)} by ${html(record.source)} (${html(record.risk)})${record.note ? `: ${html(record.note)}` : ""}</li>`).join("")
    const recoveries = step.recoveries.map(entry => `<li><i>recovery:</i> ${html(entry)}</li>`).join("")
    const evidence = step.evidence ? `<details><summary>evidence (${html(step.evidence.scope)})</summary><pre>${html(step.evidence.text)}</pre></details>` : ""
    const shot = step.screenshot ? `<img loading="lazy" src="${html(relative(runDir, step.screenshot.path))}" alt="step ${step.index + 1}">` : ""
    return `<tr><td>${step.index + 1}</td><td>${badge(step.status)}</td><td><b>${html(step.description)}</b><br><code>${html(step.actionSummary ?? "")}</code> <small>${html(step.plannedBy ?? "")} ${html(step.risk ?? "")}</small>${step.error ? `<pre>${html(step.error)}</pre>` : ""}<ul>${assertions}${approvals}${recoveries}</ul>${evidence}</td><td>${shot}</td></tr>`
  }).join("\n")
  return `<!doctype html><html><head><meta charset="utf-8"><title>${html(report.caseKey)} ${report.status}</title>
<style>body{font:14px system-ui,sans-serif;margin:24px;color:#1f2328}table{border-collapse:collapse;width:100%}td{border-top:1px solid #d0d7de;padding:8px;vertical-align:top}
.badge{color:#fff;border-radius:4px;padding:1px 6px;font-size:11px;font-weight:600}img{max-width:260px;border:1px solid #d0d7de}pre{white-space:pre-wrap;background:#f6f8fa;padding:6px}ul{margin:4px 0;padding-left:18px}</style></head>
<body><h1>${html(report.caseKey)}: ${html(report.title)} ${badge(report.status)}</h1>
<p>${html(report.platform)} · ${html(report.appId)} · mode ${html(report.mode)} · ${html(report.startedAt)} → ${html(report.endedAt)} · LLM calls ${report.metrics.llmCalls} · skill replays ${report.metrics.skillReplays}${report.metrics.inputTokens != null ? ` · tokens in/out ${report.metrics.inputTokens}/${report.metrics.outputTokens ?? 0}` : ""}${report.metrics.estimatedCostUsd != null ? ` · ~$${report.metrics.estimatedCostUsd.toFixed(4)}` : ""}${report.metrics.durationMs != null ? ` · ${report.metrics.durationMs} ms` : ""}</p>
<p>${html(report.summary)}</p><table>${rows}</table></body></html>`
}

export function writeRunReport(report: RunReport, runDir: string): { json: string; junit: string; html: string } {
  mkdirSync(runDir, { recursive: true })
  const json = join(runDir, "report.json")
  const junit = join(runDir, "junit.xml")
  const page = join(runDir, "report.html")
  writeFileSync(json, JSON.stringify(report, null, 2))
  writeFileSync(junit, toJUnit([report]))
  writeFileSync(page, toHtml(report, runDir))
  return { json, junit, html: page }
}

/**
 * Writes aggregate suite artifacts for a session (e.g. an autonomous run) into `dir`:
 * a single JUnit XML covering every case (CI ingestion) and an index.html linking the
 * per-case pages. Call `writeRunReport` per case first so the links resolve.
 */
export function writeSessionReports(
  reports: RunReport[],
  dir: string,
  suiteName = "universal-testing-agent-session",
): { junit: string; index: string } {
  mkdirSync(dir, { recursive: true })
  const junit = join(dir, "junit.xml")
  writeFileSync(junit, toJUnit(reports, suiteName))
  const index = join(dir, "index.html")
  writeFileSync(index, toSessionIndexHtml(reports, suiteName))
  return { junit, index }
}

const STATUS_ORDER = ["failed", "error", "environment_error", "incomplete", "blocked", "skipped", "passed"] as const

function toSessionIndexHtml(reports: RunReport[], suiteName: string): string {
  const passed = reports.filter(r => r.status === "passed").length
  const failed = reports.filter(r => r.status === "failed" || r.status === "error").length
  const other = reports.length - passed - failed
  const rows = [...reports]
    .sort((a, b) => STATUS_ORDER.indexOf(a.status as (typeof STATUS_ORDER)[number]) - STATUS_ORDER.indexOf(b.status as (typeof STATUS_ORDER)[number]))
    .map(report => {
      const seconds = (Date.parse(report.endedAt) - Date.parse(report.startedAt)) / 1000
      const slug = report.caseKey.replace(/[^A-Za-z0-9_.-]/g, "_")
      return `<tr><td>${badge(report.status)}</td><td><a href="cases/${html(slug)}/report.html"><b>${html(report.caseKey)}</b></a> ${html(report.title)}</td><td>${html(report.platform)}</td><td>${seconds.toFixed(1)}s</td><td>${html(report.summary)}</td></tr>`
    })
    .join("\n")
  return `<!doctype html><html><head><meta charset="utf-8"><title>${html(suiteName)}</title>
<style>body{font:14px system-ui,sans-serif;margin:24px;color:#1f2328}table{border-collapse:collapse;width:100%}td,th{border-top:1px solid #d0d7de;padding:8px;text-align:left;vertical-align:top}
.badge{color:#fff;border-radius:4px;padding:1px 6px;font-size:11px;font-weight:600}a{color:#0969da;text-decoration:none}</style></head>
<body><h1>${html(suiteName)}</h1>
<p>${reports.length} cases · <span style="color:#1a7f37">${passed} passed</span> · <span style="color:#cf222e">${failed} failed</span> · <span style="color:#6e7781">${other} other</span></p>
<table><tr><th>status</th><th>case</th><th>platform</th><th>time</th><th>summary</th></tr>${rows}</table></body></html>`
}

export function listRuns(runsRoot: string): { runId: string; dir: string; report?: RunReport }[] {
  if (!existsSync(runsRoot)) return []
  return readdirSync(runsRoot)
    .map(name => join(runsRoot, name))
    .filter(dir => statSync(dir).isDirectory())
    .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)
    .map(dir => {
      const file = join(dir, "report.json")
      const report = existsSync(file) ? RunReport.safeParse(JSON.parse(readFileSync(file, "utf8"))) : undefined
      return { runId: dir.split("/").pop()!, dir, report: report?.success ? report.data : undefined }
    })
}

export function newRunDir(runsRoot: string, caseKey: string): { runId: string; dir: string } {
  const stamp = new Date().toISOString().replace(/[:.]/g, "-")
  const runId = `${stamp}_${caseKey}`.replace(/[^A-Za-z0-9_.-]/g, "_")
  const dir = join(runsRoot, runId)
  mkdirSync(dir, { recursive: true })
  return { runId, dir }
}
