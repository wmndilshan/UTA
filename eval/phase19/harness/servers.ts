/**
 * Starts a controlled application (a built variant) as a child process on a free loopback
 * port, with a fresh data directory so every start is the same seeded state.
 */
import { spawn, type ChildProcess } from "node:child_process"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { ApplicationId } from "./types"

export interface AutServer {
  applicationId: ApplicationId
  baseUrl: string
  port: number
  dataDir: string
  stop(): Promise<void>
}

const START_TIMEOUT_MS = 15_000

export async function startAutServer(appId: ApplicationId, variantDir: string, options: { latencyMs?: number } = {}): Promise<AutServer> {
  const dataDir = mkdtempSync(join(tmpdir(), `uta-eval-${appId}-`))
  const entry = join(variantDir, "server.mjs")
  const portLine = appId === "web-lendlog" ? /^LENDLOG_PORT=(\d+)$/m : /^WB_PORT=(\d+)$/m
  const env = {
    ...process.env,
    HOST: "127.0.0.1",
    ...(appId === "web-lendlog"
      ? { LENDLOG_PORT: "0", LENDLOG_PRINT_PORT: "1", LENDLOG_DATA: dataDir, LENDLOG_LATENCY_MS: String(options.latencyMs ?? 50) }
      : { WB_PORT: "0", WB_PRINT_PORT: "1", WB_DATA: dataDir, WB_LATENCY_MS: String(options.latencyMs ?? 10) }),
  }
  const child = spawn(process.execPath, [entry], { env, stdio: ["ignore", "pipe", "pipe"] })

  let output = ""
  const stop = async (): Promise<void> => {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill("SIGTERM")
      await new Promise<void>(resolve => child.once("exit", resolve))
    }
    rmSync(dataDir, { recursive: true, force: true })
  }

  child.stderr.on("data", chunk => {
    output += chunk.toString()
  })
  const port = await new Promise<number>((resolve, reject) => {
    let settled = false
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      void stop().then(() => reject(new Error(`${appId} did not report a port within ${START_TIMEOUT_MS}ms:\n${output.slice(-2000)}`)))
    }, START_TIMEOUT_MS)
    child.stdout.on("data", (chunk: Buffer) => {
      output += chunk.toString()
      const match = output.match(portLine)
      if (match && !settled) {
        settled = true
        clearTimeout(timer)
        resolve(Number(match[1]))
      }
    })
    child.once("exit", code => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      reject(new Error(`${appId} exited with code ${code} before listening:\n${output.slice(-2000)}`))
    })
  })

  return { applicationId: appId, baseUrl: `http://127.0.0.1:${port}`, port, dataDir, stop }
}

