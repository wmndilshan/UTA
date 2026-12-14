import { commandCancel, commandList, commandStatus, runCommand } from "../command/runner"
import { failResult, okResult, type QAToolResult, type ToolExecutionContext } from "../types"

export interface AutStartInput {
  executable: string
  args?: string[]
  cwd?: string
  env?: Record<string, string>
  purpose?: string
  readinessUrl?: string
  readinessTimeoutMs?: number
  port?: number
}

async function waitForHttp(url: string, timeoutMs: number): Promise<{ ready: boolean; status?: number; detail: string }> {
  const deadline = Date.now() + timeoutMs
  let last = "not_attempted"
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(2000) })
      last = `http ${res.status}`
      if (res.status > 0 && res.status < 500) return { ready: true, status: res.status, detail: last }
    } catch (err) {
      last = String(err instanceof Error ? err.message : err)
    }
    await new Promise(r => setTimeout(r, 400))
  }
  return { ready: false, detail: `readiness timeout: ${last}` }
}

export async function processStart(
  ctx: ToolExecutionContext,
  input: AutStartInput,
): Promise<QAToolResult<{
  handleId: string
  ready: boolean
  readiness?: { status?: number; detail: string }
  logPath?: string
}>> {
  const started = Date.now()
  const launched = await runCommand({
    executable: input.executable,
    args: input.args,
    cwd: input.cwd,
    env: input.env,
    purpose: input.purpose ?? "start AUT",
    background: true,
    timeoutMs: 0,
  }, ctx)

  if (launched.status !== "success" || !launched.data?.handleId) {
    return failResult(launched.error?.code ?? "start_failed", launched.error?.message ?? "failed to start process", started, launched.evidence)
  }

  const handleId = launched.data.handleId
  // Brief settle — process may crash immediately
  await new Promise(r => setTimeout(r, 300))
  const status = commandStatus(handleId)
  if (status.data && !status.data.running && status.data.exitCode !== null && status.data.exitCode !== 0) {
    return failResult(
      "startup_exit",
      `process exited early code=${status.data.exitCode}: ${status.data.stderr.slice(0, 500)}`,
      started,
      status.evidence,
    )
  }

  let readiness: { status?: number; detail: string } | undefined
  let ready = true
  if (input.readinessUrl) {
    const result = await waitForHttp(input.readinessUrl, input.readinessTimeoutMs ?? 30_000)
    ready = result.ready
    readiness = { status: result.status, detail: result.detail }
    if (!ready) {
      return {
        status: "timeout",
        error: { code: "readiness_timeout", message: result.detail },
        data: { handleId, ready: false, readiness, logPath: launched.data.logPath },
        evidence: launched.evidence,
        durationMs: Date.now() - started,
      }
    }
  }

  return okResult({ handleId, ready, readiness, logPath: launched.data.logPath }, started, launched.evidence)
}

export function processStatus(handleId: string) {
  return commandStatus(handleId)
}

export async function processStop(handleId: string, force = false) {
  return commandCancel(handleId, force)
}

export function processList() {
  return commandList()
}

export async function processCleanupOwned(ctx: ToolExecutionContext): Promise<QAToolResult<{ stopped: string[] }>> {
  const started = Date.now()
  const list = commandList()
  const stopped: string[] = []
  for (const item of list.data ?? []) {
    if (item.running) {
      await commandCancel(item.handleId, true)
      stopped.push(item.handleId)
    }
  }
  return okResult({ stopped }, started)
}
