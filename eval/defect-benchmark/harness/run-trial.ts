/**
 * Runs one evaluation trial: starts a built variant of a controlled application, invokes UTA's
 * real public CLI against it with the dataset's objective, and preserves the raw evidence.
 *
 * The agent never sees the evaluator: it gets a URL, the application's source directory (API
 * cases) and an objective. Labels are applied afterwards, by score.ts, from the preserved
 * prediction list. A web case is an autonomous session (`autonomous-test`); an API case is the
 * public API-testing entry point (`investigate --url --api-mutations`) over the built source.
 *
 *   node --liftoff-only --import tsx eval/defect-benchmark/harness/run-trial.ts <caseId> <trialIndex> [--entry mcp]
 *
 * `--entry mcp` runs the same case through the public MCP server over real stdio instead of the
 * CLI, so the two public entry points can be compared on equal terms.
 */
import { spawn, type ChildProcess } from "node:child_process"
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { datasetDigest, loadDataset, verifyDataset } from "./dataset"
import { isolationViolations } from "./isolation"
import { utaSourceTreeDigest } from "./utaSource"
import { startAutServer } from "./servers"
import { applicationIdOf, withAutServer } from "./types"
import { buildVariant, REPO_ROOT, treeDigest } from "./variants"
import { callToolOverStdio, mcpServerCommand } from "./mcpClient"

const EVIDENCE_ROOT = resolve(REPO_ROOT, ".runs/defect-benchmark/trials")

export interface TrialRecord {
  trialId: string
  caseId: string
  trialIndex: number
  entry: "cli" | "mcp"
  startedAt: string
  endedAt: string
  durationMs: number
  datasetDigest: string
  frozenAt: string
  variant: { applicationId: string; name: string; defectIds: string[]; digest: string }
  /** Digest over every production source file of UTA, so before/after fixes can be told apart. */
  utaSourceDigest: string
  objective: string
  command: string[]
  exitCode: number | null
  timedOut: boolean
  baseUrl: string
  evidenceDir: string
  /** The CLI's report, named as the CLI names it: an autonomous session or a failure investigation. */
  reportFile: string
  /** An API case is also given the application's source directory (copied outside every git repository). */
  workspaceGiven: "url-only" | "url-and-source"
  /** For an MCP trial: the tools the public server advertised, and how its answer ended. */
  mcp?: { toolNames: string[]; isError: boolean; timedOut: boolean }
  /** Present when the trial could not run at all. */
  blocked?: string
}

export interface TrialOutcome {
  record: TrialRecord
  /** Raw stdout of the CLI (`--json`): the AutonomousSessionReport. */
  reportPath: string
  runsDir: string
  stateDir: string
}

export const trialDir = (caseId: string, trialIndex: number, entry = "cli"): string =>
  join(EVIDENCE_ROOT, `${caseId}--t${trialIndex}--${entry}`)

function writeRecord(record: TrialRecord): void {
  mkdirSync(record.evidenceDir, { recursive: true })
  writeFileSync(join(record.evidenceDir, "trial.json"), `${JSON.stringify(record, null, 2)}\n`)
}

/** Runs UTA's CLI as a child process; resolves with its exit code and collected output. */
function runCli(command: string[], options: { cwd: string; env: NodeJS.ProcessEnv; timeoutMs: number; stdin: "ignore" | "pipe" }) {
  return new Promise<{ child: ChildProcess; exitCode: number | null; timedOut: boolean; stdout: string; stderr: string }>(resolvePromise => {
    const child = spawn(command[0]!, command.slice(1), {
      cwd: options.cwd,
      env: options.env,
      stdio: [options.stdin === "pipe" ? "pipe" : "ignore", "pipe", "pipe"],
    })
    let stdout = ""
    let stderr = ""
    let settled = false
    const finish = (exitCode: number | null, timedOut: boolean) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolvePromise({ child, exitCode, timedOut, stdout, stderr })
    }
    const timer = setTimeout(() => {
      child.kill("SIGKILL")
      finish(null, true)
    }, options.timeoutMs)
    child.stdout?.on("data", (chunk: Buffer) => {
      stdout += chunk.toString()
    })
    child.stderr?.on("data", (chunk: Buffer) => {
      stderr += chunk.toString()
    })
    child.once("exit", code => finish(code, false))
    child.once("error", error => {
      stderr += `\nspawn error: ${String(error)}\n`
      finish(null, false)
    })
  })
}

/**
 * The environment every trial runs under. `UTA_ENV_FILE` points at an empty file so the
 * repository's `.env` is never read (no credentials reach the agent); `PATH` and the browser
 * are all UTA needs in its deterministic mode.
 */
function trialEnv(evidenceDir: string, stateDir: string, runsDir: string): NodeJS.ProcessEnv {
  const emptyEnv = join(evidenceDir, "empty.env")
  writeFileSync(emptyEnv, "# intentionally empty: the agent runs without credentials\n")
  const env: NodeJS.ProcessEnv = { ...process.env }
  // Nothing that could select a provider or a model is passed through.
  for (const name of Object.keys(env)) {
    if (/(API_KEY|_TOKEN$|SECRET)/i.test(name) || /^UTA_(PROVIDER|MODEL_)/i.test(name)) delete env[name]
  }
  return {
    ...env,
    UTA_ENV_FILE: emptyEnv,
    UTA_STATE_DIR: stateDir,
    UTA_RUNS_DIR: runsDir,
    UTA_CASES_DIR: join(stateDir, "cases"),
    CI: "1",
  }
}

/**
 * The directory an API investigation works in: the built variant, copied outside every git
 * repository. Built variants live under ignored run-artifact directories inside this repository,
 * and a `git` run from there walks up into UTA's own repository — the investigation would then
 * read UTA's history as the application's. (A `GIT_CEILING_DIRECTORIES` setting cannot prevent
 * it: UTA gives its child processes a whitelist-only environment.)
 */
function relocateWorkspace(built: { dir: string; digest: string }): { dir: string; remove: () => void } {
  const parent = mkdtempSync(join(tmpdir(), "uta-benchmark-api-"))
  const remove = () => rmSync(parent, { recursive: true, force: true })
  try {
    const dir = join(parent, "workspace")
    cpSync(built.dir, dir, { recursive: true })
    if (treeDigest(dir) !== built.digest) throw new Error(`relocated workspace digest ${treeDigest(dir)} != built variant digest ${built.digest}`)
    return { dir, remove }
  } catch (error) {
    remove()
    throw error
  }
}

/** What the public CLI is asked to run for a case: an autonomous web session, or an API investigation. */
function cliCommand(
  evaluationCase: { platform: string; objective: string },
  options: { baseUrl: string; workspace: string },
): string[] {
  const cli = [process.execPath, "--liftoff-only", "--import", "tsx", join(REPO_ROOT, "apps/cli/src/main.ts")]
  if (evaluationCase.platform === "api") {
    return [
      ...cli, "investigate", options.workspace,
      "--objective", evaluationCase.objective,
      "--url", options.baseUrl,
      "--api-mutations",
      "--json",
    ]
  }
  return [
    ...cli, "autonomous-test",
    "-p", "web",
    "--url", options.baseUrl,
    "--objective", evaluationCase.objective,
    // UTA's own default budgets (50 actions, 10 cases, 120 s, 15 LLM calls, $1): what a user
    // gets. No model is configured, so the call and cost limits are never approached.
    "--json",
  ]
}

export async function runTrial(caseId: string, trialIndex: number, options: { entry?: "cli" | "mcp"; timeoutMs?: number } = {}): Promise<TrialOutcome> {
  const entry = options.entry ?? "cli"
  const dataset = loadDataset()
  const problems = verifyDataset(join(REPO_ROOT, ".runs/defect-benchmark/variants-tmp"))
  if (problems.length) throw new Error(`dataset is not at its frozen state:\n  ${problems.join("\n  ")}`)

  const evaluationCase = dataset.cases.find(candidate => candidate.caseId === caseId)
  if (!evaluationCase) throw new Error(`unknown case "${caseId}"; known: ${dataset.cases.map(c => c.caseId).join(", ")}`)
  if (evaluationCase.platform !== "web" && evaluationCase.platform !== "api") throw new Error(`unsupported platform ${evaluationCase.platform}`)
  const reportFile = evaluationCase.platform === "api" ? "investigation-report.json" : "autonomous-report.json"

  const evidenceDir = trialDir(caseId, trialIndex, entry)
  mkdirSync(evidenceDir, { recursive: true })
  const stateDir = join(evidenceDir, "state")
  const runsDir = join(evidenceDir, "runs")
  mkdirSync(stateDir, { recursive: true })
  mkdirSync(runsDir, { recursive: true })

  const built = buildVariant(evaluationCase.applicationId, evaluationCase.variant, join(REPO_ROOT, ".runs/defect-benchmark/variants-tmp"))
  const isolation = isolationViolations(join(REPO_ROOT, ".runs/defect-benchmark/variants-tmp"))
  if (isolation.length) throw new Error(`evaluator material is reachable:\n  ${isolation.join("\n  ")}`)

  const utaSourceDigest = utaSourceTreeDigest()
  const startedAt = new Date()
  // A web case is given a URL only. An API case is also given the application's source, outside
  // every git repository, because route discovery reads it.
  const workspace = evaluationCase.platform === "api" ? relocateWorkspace(built) : undefined
  const server = await startAutServer(applicationIdOf(evaluationCase.applicationId), built.dir, { latencyMs: 250 })
  try {
    const env = trialEnv(evidenceDir, stateDir, runsDir)
    // The public CLI as a child process, or the public MCP server spoken to over real stdio.
    const result =
      entry === "mcp"
        ? await (async () => {
            if (evaluationCase.platform !== "web") throw new Error("MCP trials cover web cases")
            const serverCommand = mcpServerCommand()
            const mcp = await callToolOverStdio({
              command: serverCommand[0]!,
              args: serverCommand.slice(1),
              cwd: evidenceDir,
              env: Object.fromEntries(Object.entries(env).filter((pair): pair is [string, string] => pair[1] !== undefined)),
              tool: "autonomous_test",
              arguments: { target: { platform: "web", baseUrl: server.baseUrl }, objective: evaluationCase.objective },
              timeoutMs: options.timeoutMs ?? 240_000,
            })
            return {
              command: serverCommand,
              stdout: JSON.stringify(mcp.result),
              stderr: mcp.stderr,
              exitCode: mcp.isError ? 1 : 0,
              timedOut: mcp.timedOut,
              mcp: { toolNames: mcp.toolNames, isError: mcp.isError, timedOut: mcp.timedOut },
            }
          })()
        : await (async () => {
            const command = cliCommand(evaluationCase, { baseUrl: server.baseUrl, workspace: workspace?.dir ?? "" })
            const run = await runCli(command, { cwd: REPO_ROOT, env, timeoutMs: options.timeoutMs ?? 240_000, stdin: "ignore" })
            return { command, stdout: run.stdout, stderr: run.stderr, exitCode: run.exitCode, timedOut: run.timedOut, mcp: undefined }
          })()
    writeFileSync(join(evidenceDir, "stdout.json"), result.stdout)
    writeFileSync(join(evidenceDir, "stderr.log"), result.stderr)

    let blocked: string | undefined
    if (!result.stdout.trim() || result.timedOut) blocked = `${entry === "mcp" ? "MCP server" : "CLI"} produced no report (exit ${result.exitCode}${result.timedOut ? ", timed out" : ""}): ${result.stderr.trim().split("\n").slice(-3).join(" | ").slice(0, 500)}`
    const reportPath = join(evidenceDir, reportFile)
    if (!blocked) writeFileSync(reportPath, result.stdout)

    const endedAt = new Date()
    const record: TrialRecord = {
      trialId: `${caseId}--t${trialIndex}--${entry}`,
      caseId,
      trialIndex,
      entry,
      startedAt: startedAt.toISOString(),
      endedAt: endedAt.toISOString(),
      durationMs: endedAt.getTime() - startedAt.getTime(),
      datasetDigest: datasetDigest(dataset),
      frozenAt: dataset.frozenAt ?? "",
      variant: { applicationId: evaluationCase.applicationId, name: evaluationCase.variant, defectIds: built.defectIds, digest: built.digest },
      utaSourceDigest,
      objective: evaluationCase.objective,
      command: result.command,
      exitCode: result.exitCode,
      timedOut: result.timedOut,
      baseUrl: server.baseUrl,
      evidenceDir,
      reportFile,
      workspaceGiven: workspace ? "url-and-source" : "url-only",
      ...(result.mcp ? { mcp: result.mcp } : {}),
      ...(blocked ? { blocked } : {}),
    }
    writeRecord(record)
    return { record, reportPath, runsDir, stateDir }
  } finally {
    await server.stop()
    workspace?.remove()
  }
}

/** Lists the trials already on disk for a case, so repeated runs are never mistaken for one another. */
export function listTrials(caseId: string): TrialRecord[] {
  const root = join(EVIDENCE_ROOT)
  if (!existsSync(root)) return []
  return readdirSync(root)
    .filter(name => name.startsWith(`${caseId}--t`))
    .map(name => JSON.parse(readFileSync(join(root, name, "trial.json"), "utf8")) as TrialRecord)
    .sort((left, right) => left.trialIndex - right.trialIndex)
}

const invokedDirectly = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (invokedDirectly) {
  const [caseId, trialArg, ...rest] = process.argv.slice(2)
  if (!caseId || !trialArg) {
    console.error("usage: run-trial.ts <caseId> <trialIndex> [--entry cli|mcp]")
    process.exit(2)
  }
  const entry = rest.includes("mcp") ? "mcp" : "cli"
  const outcome = await runTrial(caseId, Number(trialArg), { entry })
  console.log(JSON.stringify({ trialId: outcome.record.trialId, exitCode: outcome.record.exitCode, blocked: outcome.record.blocked ?? null, durationMs: outcome.record.durationMs, evidenceDir: outcome.record.evidenceDir }, null, 2))
}

