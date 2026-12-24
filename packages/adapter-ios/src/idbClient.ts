import { execFile } from "node:child_process"
import { accessSync, constants } from "node:fs"
import { delimiter, join } from "node:path"
import { promisify } from "node:util"
import type { IdbElement } from "./describeAll"
import { IDBRecovery } from "./idbRecovery"

const execFileAsync = promisify(execFile)

export interface IdbProcessResult {
  stdout: string
  stderr: string
  exitCode: number
}

/**
 * Protocol contract for communicating with Facebook IDB (iOS Development Bridge)
 * or simctl on macOS hosts.
 */
export interface IdbClient {
  execute(args: string[]): Promise<IdbProcessResult>
  connect(udid: string): Promise<void>
  describeAll(udid: string): Promise<IdbElement[]>
  tap(udid: string, x: number, y: number, durationSeconds?: number): Promise<void>
  text(udid: string, text: string): Promise<void>
  keySequence(udid: string, keyCodes: number[]): Promise<void>
  swipe(udid: string, from: { x: number; y: number }, to: { x: number; y: number }, durationSeconds?: number): Promise<void>
  screenshot(udid: string, outputPath: string): Promise<Buffer>
  launch(udid: string, bundleId: string): Promise<void>
  terminate(udid: string, bundleId: string): Promise<void>
  /** Opens a URL or deep link on the target (`idb open`). */
  openUrl?(udid: string, url: string): Promise<void>
  listApps(udid: string): Promise<{ bundle_id: string; process_state?: string }[]>
  listTargets?(): Promise<{ udid: string; name: string; state: string; target_type: string }[]>
  bootSimulator?(udid: string): Promise<void>
  shutdownSimulator?(udid: string): Promise<void>
}

/**
 * Live CLI implementation that executes the `idb` binary with argument arrays.
 * Only executable when idb is installed (e.g. on macOS).
 */
export class CliIdbClient implements IdbClient {
  constructor(private readonly idbBinary = "idb") {}

  async execute(args: string[]): Promise<IdbProcessResult> {
    const cmdKey = args.slice(0, 2).join(" ")
    try {
      const { stdout, stderr } = await execFileAsync(this.idbBinary, args, { maxBuffer: 10 * 1024 * 1024 })
      return { stdout: stdout.trim(), stderr: stderr.trim(), exitCode: 0 }
    } catch (err: any) {
      const stderr = err.stderr ?? err.message ?? ""
      if (/lockfile|Failed to open/i.test(stderr)) {
        IDBRecovery.clearStaleLock()
        if (IDBRecovery.isReadOnly(cmdKey)) {
          try {
            const retry = await execFileAsync(this.idbBinary, args, { maxBuffer: 10 * 1024 * 1024 })
            return { stdout: retry.stdout.trim(), stderr: retry.stderr.trim(), exitCode: 0 }
          } catch (retryErr: any) {
            return { stdout: retryErr.stdout ?? "", stderr: retryErr.stderr ?? retryErr.message, exitCode: retryErr.code ?? 1 }
          }
        }
      }
      return { stdout: err.stdout ?? "", stderr, exitCode: err.code ?? 1 }
    }
  }

  async connect(udid: string): Promise<void> {
    const res = await this.execute(["connect", udid])
    if (res.exitCode !== 0) throw new Error(`idb connect failed: ${res.stderr}`)
  }

  async describeAll(udid: string): Promise<IdbElement[]> {
    const res = await this.execute(["ui", "describe-all", "--json", "--udid", udid])
    if (res.exitCode !== 0) throw new Error(`idb ui describe-all failed: ${res.stderr}`)
    return JSON.parse(res.stdout) as IdbElement[]
  }

  async tap(udid: string, x: number, y: number, durationSeconds?: number): Promise<void> {
    const args = ["ui", "tap", "--udid", udid]
    if (durationSeconds) args.push("--duration", String(durationSeconds))
    args.push(String(x), String(y))
    const res = await this.execute(args)
    if (res.exitCode !== 0) throw new Error(`idb ui tap failed: ${res.stderr}`)
  }

  async text(udid: string, text: string): Promise<void> {
    const res = await this.execute(["ui", "text", "--udid", udid, text])
    if (res.exitCode !== 0) throw new Error(`idb ui text failed: ${res.stderr}`)
  }

  async keySequence(udid: string, keyCodes: number[]): Promise<void> {
    const res = await this.execute(["ui", "key-sequence", "--udid", udid, ...keyCodes.map(String)])
    if (res.exitCode !== 0) throw new Error(`idb ui key-sequence failed: ${res.stderr}`)
  }

  async swipe(udid: string, from: { x: number; y: number }, to: { x: number; y: number }, durationSeconds = 0.3): Promise<void> {
    const args = ["ui", "swipe", "--udid", udid, "--duration", String(durationSeconds), String(from.x), String(from.y), String(to.x), String(to.y)]
    const res = await this.execute(args)
    if (res.exitCode !== 0) throw new Error(`idb ui swipe failed: ${res.stderr}`)
  }

  async screenshot(udid: string, outputPath: string): Promise<Buffer> {
    const res = await this.execute(["screenshot", "--udid", udid, outputPath])
    if (res.exitCode !== 0) {
      // Fallback to xcrun simctl screenshot on macOS runners
      try {
        await execFileAsync("xcrun", ["simctl", "io", udid, "screenshot", outputPath])
        const { readFile } = await import("node:fs/promises")
        return readFile(outputPath)
      } catch {
        throw new Error(`idb screenshot failed: ${res.stderr}`)
      }
    }
    const { readFile } = await import("node:fs/promises")
    return readFile(outputPath)
  }

  async launch(udid: string, bundleId: string): Promise<void> {
    const res = await this.execute(["launch", "--udid", udid, bundleId])
    if (res.exitCode !== 0) throw new Error(`idb launch failed: ${res.stderr}`)
  }

  async terminate(udid: string, bundleId: string): Promise<void> {
    const res = await this.execute(["terminate", "--udid", udid, bundleId])
    if (res.exitCode !== 0) throw new Error(`idb terminate failed: ${res.stderr}`)
  }

  async openUrl(udid: string, url: string): Promise<void> {
    const res = await this.execute(["open", "--udid", udid, url])
    if (res.exitCode !== 0) throw new Error(`idb open failed: ${res.stderr}`)
  }

  async listApps(udid: string): Promise<{ bundle_id: string; process_state?: string }[]> {
    const res = await this.execute(["list-apps", "--json", "--udid", udid])
    if (res.exitCode !== 0) throw new Error(`idb list-apps failed: ${res.stderr}`)
    return JSON.parse(res.stdout)
  }

  async listTargets(): Promise<{ udid: string; name: string; state: string; target_type: string }[]> {
    const res = await this.execute(["list-targets", "--json"])
    if (res.exitCode !== 0) return []
    try {
      return JSON.parse(res.stdout)
    } catch {
      return []
    }
  }

  async bootSimulator(udid: string): Promise<void> {
    try {
      await execFileAsync("xcrun", ["simctl", "boot", udid])
    } catch (err: any) {
      if (!err.message?.includes("current state: Booted")) throw err
    }
  }

  async shutdownSimulator(udid: string): Promise<void> {
    try {
      await execFileAsync("xcrun", ["simctl", "shutdown", udid])
    } catch {}
  }
}

/**
 * A live client when this host can drive a target (macOS with facebook `idb` on PATH),
 * else undefined so the driver stays FAIL_CLOSED instead of failing with ENOENT mid-run.
 */
export function idbClientForHost(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): CliIdbClient | undefined {
  if (platform !== "darwin") return undefined
  const onPath = (env.PATH ?? "").split(delimiter).filter(Boolean).some(dir => {
    try {
      accessSync(join(dir, "idb"), constants.X_OK)
      return true
    } catch {
      return false
    }
  })
  return onPath ? new CliIdbClient() : undefined
}

/**
 * In-memory Mock IDB client for contract verification and unit tests on non-macOS systems.
 */
export class MockIdbClient implements IdbClient {
  readonly history: { method: string; args: any[] }[] = []
  elements: IdbElement[] = []
  apps: { bundle_id: string; process_state?: string }[] = []

  async execute(args: string[]): Promise<IdbProcessResult> {
    this.history.push({ method: "execute", args })
    return { stdout: "", stderr: "", exitCode: 0 }
  }

  async connect(udid: string): Promise<void> {
    this.history.push({ method: "connect", args: [udid] })
  }

  async describeAll(udid: string): Promise<IdbElement[]> {
    this.history.push({ method: "describeAll", args: [udid] })
    return this.elements
  }

  async tap(udid: string, x: number, y: number, durationSeconds?: number): Promise<void> {
    this.history.push({ method: "tap", args: durationSeconds !== undefined ? [udid, x, y, durationSeconds] : [udid, x, y] })
  }

  async text(udid: string, text: string): Promise<void> {
    this.history.push({ method: "text", args: [udid, text] })
  }

  async keySequence(udid: string, keyCodes: number[]): Promise<void> {
    this.history.push({ method: "keySequence", args: [udid, keyCodes] })
  }

  async swipe(udid: string, from: { x: number; y: number }, to: { x: number; y: number }, durationSeconds?: number): Promise<void> {
    this.history.push({ method: "swipe", args: [udid, from, to, durationSeconds] })
  }

  async screenshot(udid: string, outputPath: string): Promise<Buffer> {
    this.history.push({ method: "screenshot", args: [udid, outputPath] })
    return Buffer.from("mock-png-data")
  }

  async launch(udid: string, bundleId: string): Promise<void> {
    this.history.push({ method: "launch", args: [udid, bundleId] })
  }

  async terminate(udid: string, bundleId: string): Promise<void> {
    this.history.push({ method: "terminate", args: [udid, bundleId] })
  }

  async openUrl(udid: string, url: string): Promise<void> {
    this.history.push({ method: "openUrl", args: [udid, url] })
  }

  async listApps(udid: string): Promise<{ bundle_id: string; process_state?: string }[]> {
    this.history.push({ method: "listApps", args: [udid] })
    return this.apps
  }

  targets: { udid: string; name: string; state: string; target_type: string }[] = []

  async listTargets(): Promise<{ udid: string; name: string; state: string; target_type: string }[]> {
    this.history.push({ method: "listTargets", args: [] })
    return this.targets
  }

  async bootSimulator(udid: string): Promise<void> {
    this.history.push({ method: "bootSimulator", args: [udid] })
  }

  async shutdownSimulator(udid: string): Promise<void> {
    this.history.push({ method: "shutdownSimulator", args: [udid] })
  }
}

