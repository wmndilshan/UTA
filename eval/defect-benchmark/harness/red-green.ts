/**
 * Executes the regression artifacts a trial produced, independently of UTA, against both variants
 * of the application: the same script and the same expectations, with only the application
 * different. A script from the defective trial must fail on the defective variant (RED) and pass
 * on the healthy one (GREEN). A run that fails for any other reason is recorded as
 * INFRASTRUCTURE and never counted as RED.
 *
 *   node --liftoff-only --import tsx eval/defect-benchmark/harness/red-green.ts <caseId> <trialIndex> [--label <name>]
 *
 * Web scripts (exported Playwright specs) are run by the Playwright test runner; API scripts
 * (recorded probe replays) by Node's test runner.
 */
import { execFile } from "node:child_process"
import { createHash } from "node:crypto"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, relative, resolve } from "node:path"
import { promisify } from "node:util"
import { applicationIdOf } from "./types"
import { buildVariant, REPO_ROOT } from "./variants"
import { startAutServer } from "./servers"

const run = promisify(execFile)
const OUT_ROOT = resolve(REPO_ROOT, ".runs/defect-benchmark/red-green")

/** A failure that says nothing about the application: the server was not there, a module or browser was missing. */
const INFRASTRUCTURE = /ECONNREFUSED|ERR_CONNECTION_REFUSED|net::ERR_(?!FAILED\b)|Cannot find module|browserType\.launch|Executable doesn't exist|fetch failed/i

export interface RegressionRun {
  script: string
  sha256: string
  variant: string
  baseUrl: string
  command: string[]
  exitCode: number | null
  passed: number
  failed: number
  verdict: "RED" | "GREEN" | "INFRASTRUCTURE" | "INCONCLUSIVE"
  durationMs: number
  output: string
}

const sha256 = (text: string): string => createHash("sha256").update(text).digest("hex")
const count = (output: string, word: "pass" | "fail"): number => Number(output.match(new RegExp(`^# ${word} (\\d+)$`, "m"))?.[1] ?? NaN)

/** What a run's outcome means. Only an assertion failure against a reachable application is RED. */
export function classify(exitCode: number | null, output: string, passed: number, failed: number): RegressionRun["verdict"] {
  if (INFRASTRUCTURE.test(output)) return "INFRASTRUCTURE"
  if (exitCode === 0 && passed > 0 && failed === 0) return "GREEN"
  if (exitCode !== 0 && failed > 0) return "RED"
  return "INCONCLUSIVE"
}

/** Every failure message anywhere in a Playwright JSON report (they sit under each test's results). */
function errorMessages(node: unknown, found: string[] = []): string {
  if (Array.isArray(node)) {
    for (const item of node) errorMessages(item, found)
  } else if (node && typeof node === "object") {
    for (const [key, value] of Object.entries(node)) {
      if (key === "errors" && Array.isArray(value)) {
        for (const error of value) if (error && typeof error === "object" && typeof (error as { message?: unknown }).message === "string") found.push((error as { message: string }).message)
      } else errorMessages(value, found)
    }
  }
  return found.join("\n")
}

/** The regression scripts a trial left behind, as the trial left them. */
export function regressionArtifactsOf(caseId: string, trialIndex: number): Array<{ name: string; content: string; kind: "web" | "api"; title: string }> {
  const dir = resolve(REPO_ROOT, ".runs/defect-benchmark/trials", `${caseId}--t${trialIndex}--cli`)
  const out: Array<{ name: string; content: string; kind: "web" | "api"; title: string }> = []
  const webReport = join(dir, "autonomous-report.json")
  if (existsSync(webReport)) {
    const report = JSON.parse(readFileSync(webReport, "utf8")) as { exportedPlaywrightTests?: Array<{ testKey: string; script: string }> }
    for (const exported of report.exportedPlaywrightTests ?? []) {
      if (!exported.testKey.startsWith("REG-")) continue
      out.push({ name: `${exported.testKey}.spec.ts`, content: exported.script, kind: "web", title: exported.testKey })
    }
  }
  const apiReport = join(dir, "investigation-report.json")
  if (existsSync(apiReport)) {
    const report = JSON.parse(readFileSync(apiReport, "utf8")) as { artifacts?: string[]; apiTesting?: { findings?: Array<{ summary: string }> } }
    const findings = report.apiTesting?.findings ?? []
    const scripts = (report.artifacts ?? []).filter(path => /api_regression_\d+\.test\.js$/.test(path))
    scripts.forEach((path, index) => out.push({ name: path.split("/").pop()!, content: readFileSync(path, "utf8"), kind: "api", title: findings[index]?.summary ?? path }))
  }
  return out
}

/** A Playwright spec needs `playwright/test` resolvable from where it sits; the adapter's install provides it. */
function playwrightRunner(): { cli: string; modules: string } {
  const playrightPackage = join(REPO_ROOT, "packages/adapter-web/node_modules/playwright")
  if (!existsSync(join(playrightPackage, "cli.js"))) throw new Error("playwright is not installed for packages/adapter-web")
  return { cli: join(playrightPackage, "cli.js"), modules: resolve(playrightPackage, "..") }
}

async function execute(script: { name: string; content: string; kind: "web" | "api" }, variant: string, baseUrl: string): Promise<Omit<RegressionRun, "script" | "sha256" | "variant">> {
  const scratch = mkdtempSync(join(tmpdir(), "uta-benchmark-regression-"))
  const started = Date.now()
  try {
    const file = join(scratch, script.kind === "web" ? "regression.spec.ts" : script.name)
    writeFileSync(file, script.content)
    let command: string[]
    if (script.kind === "web") {
      const { cli, modules } = playwrightRunner()
      symlinkSync(modules, join(scratch, "node_modules"), "dir")
      // Playwright's JSON reporter: its TAP reporter needs a module this install does not have.
      command = [process.execPath, cli, "test", "regression.spec.ts", "--reporter=json", "--workers=1"]
    } else {
      command = [process.execPath, "--test", "--test-reporter=tap", file]
    }
    const env = { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "", AUT_BASE_URL: baseUrl }
    let exitCode = 0
    let output = ""
    try {
      ;({ stdout: output } = await run(command[0]!, command.slice(1), { cwd: scratch, env, maxBuffer: 16 * 1024 * 1024 }))
    } catch (error) {
      const failure = error as { code?: number | string; stdout?: string; stderr?: string }
      exitCode = typeof failure.code === "number" ? failure.code : 1
      output = `${failure.stdout ?? ""}\n${failure.stderr ?? ""}`
    }
    // Playwright's JSON reporter prints one JSON document holding `stats`; Node's TAP has `# pass` lines.
    // The document's opening brace is a line of its own at column 0 (the first line when nothing precedes it).
    const starts = [...output.matchAll(/^\{$/gm)].map(match => match.index ?? -1)
    const jsonStart = script.kind === "web" ? (starts.at(-1) ?? -1) : -1
    const summary = jsonStart >= 0 ? (JSON.parse(output.slice(jsonStart)) as { stats?: { expected?: number; unexpected?: number } }) : undefined
    const passed = summary ? Number(summary.stats?.expected ?? NaN) : count(output, "pass")
    const failed = summary ? Number(summary.stats?.unexpected ?? NaN) : count(output, "fail")
    const errors = summary ? errorMessages(summary) : output
    return { baseUrl, command, exitCode, passed, failed, verdict: classify(exitCode, errors, passed, failed), durationMs: Date.now() - started, output }
  } finally {
    // Only the directory this run created, removed whatever happened.
    rmSync(scratch, { recursive: true, force: true })
  }
}

export async function runRedGreen(caseId: string, trialIndex: number, label: string): Promise<{ caseId: string; runs: RegressionRun[] }> {
  const dataset = JSON.parse(readFileSync(resolve(REPO_ROOT, "eval/defect-benchmark/dataset.json"), "utf8")) as { cases: Array<{ caseId: string; applicationId: string; variant: string }> }
  const evaluationCase = dataset.cases.find(candidate => candidate.caseId === caseId)
  if (!evaluationCase) throw new Error(`unknown case ${caseId}`)
  const appId = evaluationCase.applicationId
  const scripts = regressionArtifactsOf(caseId, trialIndex)
  if (scripts.length === 0) throw new Error(`trial ${caseId}--t${trialIndex}--cli left no regression artifact`)
  const runs: RegressionRun[] = []
  const outDir = join(OUT_ROOT, label, caseId)
  mkdirSync(outDir, { recursive: true })
  for (const script of scripts) {
    const preserved = join(outDir, script.name)
    writeFileSync(preserved, script.content)
    // A fresh application for every run, so one script's writes cannot colour another's outcome.
    for (const variant of ["defective", "healthy"] as const) {
      const built = buildVariant(appId, variant, join(REPO_ROOT, ".runs/defect-benchmark/variants-tmp"))
      const server = await startAutServer(applicationIdOf(appId), built.dir, { latencyMs: 250 })
      try {
        const outcome = await execute(script, variant, server.baseUrl)
        runs.push({ script: script.name, sha256: sha256(script.content), variant, ...outcome })
      } finally {
        await server.stop()
      }
    }
  }
  const record = { caseId, sourceTrial: `${caseId}--t${trialIndex}--cli`, generatedAt: new Date().toISOString(), runs: runs.map(({ output, ...rest }) => ({ ...rest, output: relative(REPO_ROOT, join(outDir, `${rest.script}.${rest.variant}.output.txt`)) })) }
  for (const runRecord of runs) writeFileSync(join(outDir, `${runRecord.script}.${runRecord.variant}.output.txt`), runRecord.output)
  writeFileSync(join(outDir, "red-green.json"), `${JSON.stringify(record, null, 2)}\n`)
  return { caseId, runs }
}

function markdown(caseId: string, runs: RegressionRun[]): string {
  const lines = [`# RED/GREEN — ${caseId}`, "", "The same script, unchanged, against both variants. RED is counted only for an assertion failure against a reachable application.", "", "| script | sha256 | on defective | on healthy |", "|---|---|---|---|"]
  for (const name of [...new Set(runs.map(runRecord => runRecord.script))]) {
    const mine = runs.filter(runRecord => runRecord.script === name)
    const cell = (variant: string): string => {
      const runRecord = mine.find(candidate => candidate.variant === variant)
      return runRecord ? `${runRecord.verdict} (${runRecord.passed} passed, ${runRecord.failed} failed, exit ${runRecord.exitCode})` : "—"
    }
    lines.push(`| ${name} | ${mine[0]!.sha256.slice(0, 12)} | ${cell("defective")} | ${cell("healthy")} |`)
  }
  return lines.join("\n") + "\n"
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(REPO_ROOT, "eval/defect-benchmark/harness/red-green.ts")) {
  const [caseId, trialArg, ...rest] = process.argv.slice(2)
  const labelAt = rest.indexOf("--label")
  if (!caseId || !trialArg) {
    console.error("usage: red-green.ts <caseId> <trialIndex> [--label <name>]")
    process.exit(2)
  }
  const { caseId: id, runs } = await runRedGreen(caseId, Number(trialArg), labelAt >= 0 ? (rest[labelAt + 1] ?? "unlabelled") : "unlabelled")
  const text = markdown(id, runs)
  writeFileSync(join(OUT_ROOT, labelAt >= 0 ? (rest[labelAt + 1] ?? "unlabelled") : "unlabelled", id, "red-green.md"), text)
  console.log(text)
}
