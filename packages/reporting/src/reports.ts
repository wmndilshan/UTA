import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync, existsSync } from "node:fs"
import { basename, join, relative } from "node:path"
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

const badge = (status: string) => `<span class="badge ${html(status)}">${html(status.replaceAll("_", " "))}</span>`

/** One look for every UTA page: readable in light and dark, on a phone, and when printed. */
const STYLE = `<meta name="viewport" content="width=device-width"><style>
:root{color-scheme:light dark;--bg:light-dark(#eef1f3,#14171a);--panel:light-dark(#fff,#1e2226);--ink:light-dark(#101214,#eceff1);--soft:light-dark(#525b63,#a3adb5);--line:light-dark(#cfd6db,#363d43)}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:15px/1.5 Inter,"Segoe UI",system-ui,sans-serif}
header{background:#101214;color:#fff;padding:24px max(20px,calc(50vw - 580px))}header p{margin:6px 0 0;color:#c3cbd1}h1{font-size:24px;line-height:1.25;margin:0;overflow-wrap:anywhere}
main{max-width:1200px;margin:0 auto;padding:20px}.facts{display:flex;flex-wrap:wrap;gap:12px 32px;margin:0 0 20px}.facts div{min-width:90px}.facts b{display:block;font-size:22px;line-height:1.2}.facts span,small{color:var(--soft);font-size:13px}
.scroll{overflow-x:auto;background:var(--panel);border-radius:8px}table{border-collapse:collapse;width:100%}td,th{border-bottom:1px solid var(--line);padding:12px;text-align:left;vertical-align:top;overflow-wrap:anywhere}th{color:var(--soft);font-size:13px;font-weight:500}
.badge{display:inline-block;color:#fff;background:#5a646c;border-radius:4px;padding:1px 8px;font-size:13px;font-weight:600;white-space:nowrap}.badge.passed{background:#176b3a}.badge.failed,.badge.error,.badge.environment_error{background:#b3261e}.badge.incomplete{background:#8a5300}.badge.blocked{background:#6b3fb5}
img{max-width:240px;border:1px solid var(--line);border-radius:6px}pre{white-space:pre-wrap;overflow-wrap:anywhere;background:var(--bg);padding:10px;border-radius:6px}ul{margin:6px 0;padding-left:18px}a{color:inherit}
</style>`

const factsHtml = (facts: [string, string | number][]) => facts.map(([label, value]) => `<div><b>${html(String(value))}</b><span>${html(label)}</span></div>`).join("")

export function toHtml(report: RunReport, runDir: string): string {
  const rows = report.steps.map(step => {
    const assertions = step.assertions.map(result => `<li>${badge(result.status === "pass" ? "passed" : result.status === "fail" ? "failed" : "incomplete")} <code>${html(result.assertion.kind)}</code> ${html(result.detail)} <small>(${result.by})</small></li>`).join("")
    const approvals = step.approvals.map(record => `<li>${html(record.decision)} by ${html(record.source)} (${html(record.risk)})${record.note ? `: ${html(record.note)}` : ""}</li>`).join("")
    const recoveries = step.recoveries.map(entry => `<li><i>recovery:</i> ${html(entry)}</li>`).join("")
    const evidence = step.evidence ? `<details><summary>evidence (${html(step.evidence.scope)})</summary><pre>${html(step.evidence.text)}</pre></details>` : ""
    const shot = step.screenshot ? `<img loading="lazy" src="${html(relative(runDir, step.screenshot.path).replaceAll("\\", "/"))}" alt="step ${step.index + 1}">` : ""
    return `<tr><td>${step.index + 1}</td><td>${badge(step.status)}</td><td><b>${html(step.description)}</b><br><code>${html(step.actionSummary ?? "")}</code> <small>${html(step.plannedBy ?? "")} ${html(step.risk ?? "")}</small>${step.error ? `<pre>${html(step.error)}</pre>` : ""}<ul>${assertions}${approvals}${recoveries}</ul>${evidence}</td><td>${shot}</td></tr>`
  }).join("\n")
  const facts: [string, string | number][] = [
    ["steps passed", `${report.steps.filter(step => step.status === "passed").length}/${report.steps.length}`],
    ["duration", `${((Date.parse(report.endedAt) - Date.parse(report.startedAt)) / 1000).toFixed(1)}s`],
    ["model calls", report.metrics.llmCalls],
    ["skill replays", report.metrics.skillReplays],
    ...(report.metrics.inputTokens != null ? [["tokens in/out", `${report.metrics.inputTokens}/${report.metrics.outputTokens ?? 0}`] as [string, string]] : []),
    ...(report.metrics.estimatedCostUsd != null ? [["estimated cost", `$${report.metrics.estimatedCostUsd.toFixed(4)}`] as [string, string]] : []),
  ]
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${html(report.caseKey)} ${html(report.status)}</title>${STYLE}</head>
<body><header><h1>${html(report.title)} ${badge(report.status)}</h1><p>${html(report.caseKey)} · ${html(report.platform)} · ${html(report.appId)} · mode ${html(report.mode)} · ${html(report.startedAt)}</p></header>
<main><p>${html(report.summary)}</p><div class="facts">${factsHtml(facts)}</div>
<div class="scroll"><table><tr><th>#</th><th>Status</th><th>Step</th><th>Screen</th></tr>${rows}</table></div></main></body></html>`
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
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${html(suiteName)}</title>${STYLE}</head>
<body><header><h1>${html(suiteName)}</h1><p>${reports.length} cases</p></header>
<main><div class="facts">${factsHtml([["passed", passed], ["failed", failed], ["other", other]])}</div>
<div class="scroll"><table><tr><th>Status</th><th>Case</th><th>Platform</th><th>Time</th><th>Summary</th></tr>${rows}</table></div></main></body></html>`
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
      return { runId: basename(dir), dir, report: report?.success ? report.data : undefined }
    })
}

export function newRunDir(runsRoot: string, caseKey: string): { runId: string; dir: string } {
  const stamp = new Date().toISOString().replace(/[:.]/g, "-")
  const runId = `${stamp}_${caseKey}`.replace(/[^A-Za-z0-9_.-]/g, "_")
  const dir = join(runsRoot, runId)
  mkdirSync(dir, { recursive: true })
  return { runId, dir }
}
