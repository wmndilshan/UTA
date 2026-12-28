import { spawn, type ChildProcess } from "node:child_process"
import { randomUUID } from "node:crypto"
import { createWriteStream, existsSync, mkdirSync } from "node:fs"
import { dirname, join } from "node:path"
import { classifyCommand, riskClassNeedsApproval } from "../policy/commandPolicy"
import { resolveInWorkspace } from "../policy/paths"
import {
  blockedResult,
  cancelledResult,
  failResult,
  okResult,
  timeoutResult,
  type QAToolResult,
  type ToolExecutionContext,
} from "../types"

export interface CommandRunInput {
  executable: string
  args?: string[]
  cwd?: string
  timeoutMs?: number
  env?: Record<string, string>
  shell?: boolean
  purpose?: string
  maxOutputBytes?: number
  background?: boolean
}

export interface CommandRunData {
  handleId: string
  command: string
  args: string[]
  cwd: string
  exitCode: number | null
  signal: string | null
  stdout: string
  stderr: string
  timedOut: boolean
  running: boolean
  riskClass: string
  purpose?: string
  logPath?: string
}

interface ManagedProcess {
  id: string
  child: ChildProcess
  executable: string
  args: string[]
  cwd: string
  startedAt: number
  stdout: string
  stderr: string
  truncated: boolean
  exitCode: number | null
  signal: NodeJS.Signals | null
  finished: boolean
  logPath?: string
  purpose?: string
  riskClass: string
}

const MAX_BUFFER = 2 * 1024 * 1024
const registry = new Map<string, ManagedProcess>()

function selectEnv(ctx: ToolExecutionContext, extra?: Record<string, string>): NodeJS.ProcessEnv {
  const allow = new Set([
    "PATH", "HOME", "USER", "LANG", "TERM", "TMPDIR", "TMP", "TEMP",
    "NODE_ENV", "CI", "PNPM_HOME", "npm_config_registry",
    ...(ctx.allowedEnvKeys ?? []),
  ])
  const env: NodeJS.ProcessEnv = {}
  for (const key of allow) {
    if (process.env[key] !== undefined) env[key] = process.env[key]
  }
  if (extra) {
    for (const [k, v] of Object.entries(extra)) {
      if (/password|token|secret|key|credential|authorization/i.test(k) && !allow.has(k)) continue
      env[k] = v
    }
  }
  return env
}

function appendBounded(current: string, chunk: string, max: number): { text: string; truncated: boolean } {
  if (current.length >= max) return { text: current, truncated: true }
  const next = current + chunk
  if (next.length <= max) return { text: next, truncated: false }
  return { text: next.slice(0, max), truncated: true }
}

/**
 * On Windows npm/npx/pnpm/yarn are `.cmd` shims that `spawn` refuses with `shell:false`
 * (ENOENT). Launch their JavaScript CLI with the running Node binary instead, so the
 * dependency-free argv spawn guarantee is kept and no shell sees the arguments.
 */
export function resolveSpawnCommand(executable: string, args: string[]): { executable: string; args: string[] } {
  if (process.platform !== "win32" || /[\\/]/.test(executable) || /\.(exe|cmd|bat|js|mjs|cjs)$/i.test(executable)) {
    return { executable, args }
  }
  const nodeDir = dirname(process.execPath)
  const cliCandidates: Record<string, string[]> = {
    npm: [join(nodeDir, "node_modules/npm/bin/npm-cli.js")],
    npx: [join(nodeDir, "node_modules/npm/bin/npx-cli.js")],
    pnpm: [join(nodeDir, "node_modules/corepack/dist/pnpm.js"), join(nodeDir, "node_modules/pnpm/bin/pnpm.cjs")],
    yarn: [join(nodeDir, "node_modules/corepack/dist/yarn.js"), join(nodeDir, "node_modules/yarn/bin/yarn.js")],
  }
  for (const cli of cliCandidates[executable.toLowerCase()] ?? []) {
    if (existsSync(cli)) return { executable: process.execPath, args: [cli, ...args] }
  }
  return { executable, args }
}

export async function runCommand(input: CommandRunInput, ctx: ToolExecutionContext): Promise<QAToolResult<CommandRunData>> {
  const started = Date.now()
  const args = input.args ?? []
  const classified = classifyCommand(input.executable, args, { shell: input.shell })

  if (classified.shellRequired && !input.shell) {
    return blockedResult("shell_required", "Command appears to need shell interpretation; pass shell:true with approval", started)
  }

  const cwdResolved = resolveInWorkspace(ctx.workspaceRoot, input.cwd)
  if (!cwdResolved.ok) return failResult("invalid_cwd", cwdResolved.reason, started)

  const unattended = !ctx.human || ctx.allowInteractiveApproval === false
  if (riskClassNeedsApproval(classified.riskClass, unattended) || classified.requiresApproval) {
    if (!ctx.human || ctx.allowInteractiveApproval === false) {
      return blockedResult(
        "approval_required",
        `Command blocked (${classified.riskClass}): ${classified.rationale}. Provide human approval channel.`,
        started,
      )
    }
    const decision = await ctx.human.ask({
      kind: "approval",
      stepIndex: 0,
      description: input.purpose ?? `Run ${input.executable}`,
      action: `${input.executable} ${args.join(" ")}`.trim(),
      risk: classified.riskClass === "DESTRUCTIVE_OPERATION" || classified.riskClass === "NETWORK_OPERATION" ? "destructive" : "reversible",
    })
    if (decision.kind !== "approval" || decision.decision !== "approve") {
      return blockedResult("approval_rejected", decision.kind === "approval" ? `human ${decision.decision}` : "unexpected response", started)
    }
  }

  const maxBytes = input.maxOutputBytes ?? MAX_BUFFER
  const timeoutMs = input.timeoutMs ?? (input.background ? 0 : 120_000)
  const id = randomUUID()
  mkdirSync(join(ctx.stateDir, "command-logs"), { recursive: true })
  const logPath = join(ctx.stateDir, "command-logs", `${id}.log`)

  let child: ChildProcess
  try {
    const launch = input.shell ? { executable: input.executable, args } : resolveSpawnCommand(input.executable, args)
    child = input.shell
      ? spawn(launch.executable, launch.args, {
          cwd: cwdResolved.path,
          env: selectEnv(ctx, input.env),
          shell: true,
          stdio: ["ignore", "pipe", "pipe"],
        })
      : spawn(launch.executable, launch.args, {
          cwd: cwdResolved.path,
          env: selectEnv(ctx, input.env),
          shell: false,
          stdio: ["ignore", "pipe", "pipe"],
        })
  } catch (err) {
    const message = String(err instanceof Error ? err.message : err)
    const code = /ENOENT/i.test(message) ? "executable_not_found" : "spawn_failed"
    return failResult(code, message, started)
  }

  const log = createWriteStream(logPath, { flags: "a" })
  const managed: ManagedProcess = {
    id,
    child,
    executable: input.executable,
    args,
    cwd: cwdResolved.path,
    startedAt: started,
    stdout: "",
    stderr: "",
    truncated: false,
    exitCode: null,
    signal: null,
    finished: false,
    logPath,
    purpose: input.purpose,
    riskClass: classified.riskClass,
  }
  registry.set(id, managed)

  child.stdout?.on("data", (buf: Buffer) => {
    const chunk = buf.toString("utf8")
    log.write(chunk)
    const r = appendBounded(managed.stdout, chunk, maxBytes)
    managed.stdout = r.text
    managed.truncated = managed.truncated || r.truncated
  })
  child.stderr?.on("data", (buf: Buffer) => {
    const chunk = buf.toString("utf8")
    log.write(chunk)
    const r = appendBounded(managed.stderr, chunk, maxBytes)
    managed.stderr = r.text
    managed.truncated = managed.truncated || r.truncated
  })

  const finishPromise = new Promise<void>(resolve => {
    child.on("error", err => {
      managed.finished = true
      managed.stderr = appendBounded(managed.stderr, String(err.message), maxBytes).text
      if ((err as NodeJS.ErrnoException).code === "ENOENT") managed.exitCode = 127
      resolve()
    })
    child.on("close", (code, signal) => {
      managed.finished = true
      managed.exitCode = code
      managed.signal = signal
      log.end()
      resolve()
    })
  })

  if (input.background) {
    return okResult({
      handleId: id,
      command: input.executable,
      args,
      cwd: cwdResolved.path,
      exitCode: null,
      signal: null,
      stdout: "",
      stderr: "",
      timedOut: false,
      running: true,
      riskClass: classified.riskClass,
      purpose: input.purpose,
      logPath,
    }, started, [logPath])
  }

  let timedOut = false
  let timer: NodeJS.Timeout | undefined
  if (timeoutMs > 0) {
    timer = setTimeout(() => {
      timedOut = true
      child.kill("SIGTERM")
      setTimeout(() => {
        if (!managed.finished) child.kill("SIGKILL")
      }, 3_000).unref()
    }, timeoutMs)
  }

  await finishPromise
  if (timer) clearTimeout(timer)

  const data: CommandRunData = {
    handleId: id,
    command: input.executable,
    args,
    cwd: cwdResolved.path,
    exitCode: managed.exitCode,
    signal: managed.signal,
    stdout: managed.stdout,
    stderr: managed.stderr,
    timedOut,
    running: false,
    riskClass: classified.riskClass,
    purpose: input.purpose,
    logPath,
  }

  if (timedOut) return timeoutResult(`Command timed out after ${timeoutMs}ms`, started, [logPath])
  if (managed.exitCode === 127) return failResult("executable_not_found", managed.stderr || "executable not found", started, [logPath])
  // Nonzero exit is a structured success payload for callers to classify (tests fail ≠ tool crash)
  return {
    status: "success",
    data,
    evidence: [logPath],
    durationMs: Date.now() - started,
    truncated: managed.truncated,
  }
}

export function commandStatus(handleId: string): QAToolResult<CommandRunData> {
  const started = Date.now()
  const managed = registry.get(handleId)
  if (!managed) return failResult("unknown_handle", `No managed process ${handleId}`, started)
  return okResult({
    handleId: managed.id,
    command: managed.executable,
    args: managed.args,
    cwd: managed.cwd,
    exitCode: managed.exitCode,
    signal: managed.signal,
    stdout: managed.stdout,
    stderr: managed.stderr,
    timedOut: false,
    running: !managed.finished,
    riskClass: managed.riskClass,
    purpose: managed.purpose,
    logPath: managed.logPath,
  }, started, managed.logPath ? [managed.logPath] : undefined, managed.truncated)
}

export function commandOutput(handleId: string, stream: "stdout" | "stderr" | "both" = "both"): QAToolResult<{ stdout: string; stderr: string; truncated: boolean }> {
  const started = Date.now()
  const managed = registry.get(handleId)
  if (!managed) return failResult("unknown_handle", `No managed process ${handleId}`, started)
  return okResult({
    stdout: stream === "stderr" ? "" : managed.stdout,
    stderr: stream === "stdout" ? "" : managed.stderr,
    truncated: managed.truncated,
  }, started, managed.logPath ? [managed.logPath] : undefined, managed.truncated)
}

export async function commandCancel(handleId: string, force = false): Promise<QAToolResult<{ cancelled: boolean }>> {
  const started = Date.now()
  const managed = registry.get(handleId)
  if (!managed) return failResult("unknown_handle", `No managed process ${handleId}`, started)
  if (managed.finished) return okResult({ cancelled: false }, started)
  managed.child.kill(force ? "SIGKILL" : "SIGTERM")
  if (!force) {
    await new Promise(r => setTimeout(r, 1500))
    if (!managed.finished) managed.child.kill("SIGKILL")
  }
  return cancelledResult(`cancelled ${handleId}`, started)
}

export function commandList(): QAToolResult<Array<{ handleId: string; command: string; running: boolean; cwd: string }>> {
  const started = Date.now()
  const items = [...registry.values()].map(m => ({
    handleId: m.id,
    command: `${m.executable} ${m.args.join(" ")}`.trim(),
    running: !m.finished,
    cwd: m.cwd,
  }))
  return okResult(items, started)
}

/** Test-only helper to clear process registry between unit tests. */
export function _resetCommandRegistryForTests(): void {
  for (const m of registry.values()) {
    if (!m.finished) {
      try { m.child.kill("SIGKILL") } catch { /* */ }
    }
  }
  registry.clear()
}
