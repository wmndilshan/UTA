import { execFile, spawn, type ChildProcess } from "node:child_process"
import { AdbRecovery } from "./adbRecovery"
import { classifyAdbError } from "./adbErrors"

export interface AdbResult {
  stdout: Buffer
  stderr: string
}

export class AdbError extends Error {
  readonly kind: ReturnType<typeof classifyAdbError>
  constructor(message: string, kind = classifyAdbError(message)) {
    super(message)
    this.name = "AdbError"
    this.kind = kind
  }
}

/**
 * The only place in the Android adapter that starts a process. Arguments are passed
 * as an array (no local shell); `shell` commands are quoted for the device shell.
 */
export class AdbClient {
  constructor(readonly serial: string, private readonly adbPath = process.env.ADB_PATH ?? "adb") {}

  static async devices(adbPath = process.env.ADB_PATH ?? "adb"): Promise<{ serial: string; state: string }[]> {
    try {
      const { stdout } = await run(adbPath, ["devices"], 15_000)
      return stdout.toString("utf8").split("\n").slice(1)
        .map(line => line.trim().split(/\s+/))
        .filter(parts => parts.length >= 2 && parts[0])
        .map(([serial, state]) => ({ serial: serial!, state: state! }))
    } catch (err) {
      throw new AdbError(String(err instanceof Error ? err.message : err))
    }
  }

  /**
   * `adb connect`, retried while the phone's adbd restarts. adb exits 0 even when it fails.
   * The first connection shows a prompt on the phone, so a person gets time to accept it.
   */
  static async connectTcp(target: string, adbPath = process.env.ADB_PATH ?? "adb"): Promise<void> {
    let last = ""
    let kind: "device_disconnected" | "device_unauthorized" = "device_disconnected"
    const startedAt = Date.now()
    while (Date.now() - startedAt < (kind === "device_unauthorized" ? 45_000 : 8_000)) {
      last = await run(adbPath, ["connect", target], 15_000).then(({ stdout, stderr }) => `${stdout.toString("utf8")} ${stderr}`.trim(), error => String(error))
      if (/connected to/i.test(last)) {
        const state = (await AdbClient.devices(adbPath)).find(device => device.serial === target)?.state
        if (state === "device") return
        if (state === "unauthorized" && kind !== "device_unauthorized") {
          kind = "device_unauthorized"
          console.error("  android: accept the USB debugging prompt on the phone…")
        }
        last = state === "unauthorized" ? "accept the debugging prompt on the phone (Always allow)" : `state=${state}`
      }
      await new Promise(resolve => setTimeout(resolve, 1_000))
    }
    throw new AdbError(`could not reach ${target} over Wi-Fi: ${last}`, kind)
  }

  static async disconnectTcp(target: string, adbPath = process.env.ADB_PATH ?? "adb"): Promise<void> {
    await run(adbPath, ["disconnect", target], 15_000).catch(() => undefined)
  }

  /** Require an explicit serial whenever more than one device is attached (or always when provided). */
  static async connect(serial?: string, adbPath = process.env.ADB_PATH ?? "adb"): Promise<AdbClient> {
    const all = await AdbClient.devices(adbPath)
    const devices = all.filter(device => device.state === "device")
    if (serial) {
      const match = all.find(device => device.serial === serial)
      if (!match) throw new AdbError(`adb device ${serial} is not connected (connected: ${all.map(d => `${d.serial}:${d.state}`).join(", ") || "none"})`, "device_disconnected")
      if (match.state === "unauthorized") throw new AdbError(`adb device ${serial} is unauthorized`, "device_unauthorized")
      if (match.state !== "device") throw new AdbError(`adb device ${serial} state=${match.state}`, "device_disconnected")
      return new AdbClient(serial, adbPath)
    }
    if (devices.length !== 1) {
      throw new AdbError(
        `expected exactly one adb device, found ${devices.length}; pass --serial (connected: ${all.map(d => `${d.serial}:${d.state}`).join(", ") || "none"})`,
        devices.length === 0 ? "device_disconnected" : "driver_error",
      )
    }
    return new AdbClient(devices[0]!.serial, adbPath)
  }

  async getState(): Promise<string> {
    const { stdout } = await this.raw(["get-state"], 10_000)
    return stdout.toString("utf8").trim()
  }

  async ensureConnected(): Promise<void> {
    const state = await this.getState().catch(err => {
      throw new AdbError(String(err instanceof Error ? err.message : err), "device_disconnected")
    })
    if (state !== "device") throw new AdbError(`device ${this.serial} state=${state}`, state === "unauthorized" ? "device_unauthorized" : "device_disconnected")
  }

  async raw(args: string[], timeoutMs = 30_000): Promise<AdbResult> {
    try {
      return await run(this.adbPath, ["-s", this.serial, ...args], timeoutMs)
    } catch (error) {
      const message = String(error instanceof Error ? error.message : error)
      if (!AdbRecovery.isTransportError(message)) throw new AdbError(message)

      // First: wait for the same device (USB re-enumeration).
      try {
        await run(this.adbPath, ["-s", this.serial, "wait-for-device"], 15_000)
        return await run(this.adbPath, ["-s", this.serial, ...args], timeoutMs)
      } catch {
        // Fall through to server restart when wait alone is not enough.
      }

      if (!AdbRecovery.mayRestart()) {
        throw new AdbError(`device ${this.serial} dropped off adb (recovery throttled). Check the cable, then run "adb kill-server && adb start-server". ${message}`, "device_disconnected")
      }

      AdbRecovery.markRestarted()
      await run(this.adbPath, ["kill-server"], 15_000).catch(() => undefined)
      await run(this.adbPath, ["start-server"], 15_000).catch(() => undefined)
      try {
        await run(this.adbPath, ["-s", this.serial, "wait-for-device"], 20_000)
        return await run(this.adbPath, ["-s", this.serial, ...args], timeoutMs)
      } catch (restartError) {
        throw new AdbError(`device ${this.serial} dropped off adb after server restart. Check the cable / emulator. ${String(restartError)}`, "device_disconnected")
      }
    }
  }

  /** Starts a long-running device command and resolves once it prints `ready`. The caller kills it. */
  startOnDevice(command: string, ready: string, timeoutMs: number): Promise<ChildProcess> {
    const child = spawn(this.adbPath, ["-s", this.serial, "shell", command], { stdio: ["ignore", "pipe", "pipe"], windowsHide: true })
    return new Promise((resolve, reject) => {
      let output = ""
      const give = (error: Error) => {
        clearTimeout(timer)
        child.kill()
        reject(error)
      }
      const timer = setTimeout(() => give(new AdbError(`device command was not ready after ${timeoutMs}ms: ${output.slice(0, 300)}`, "driver_error")), timeoutMs)
      const read = (chunk: Buffer) => {
        if (output.length < 4_000) output += chunk.toString("utf8")
        if (!output.split(/\r?\n/).includes(ready)) return
        clearTimeout(timer)
        resolve(child)
      }
      child.stdout.on("data", read)
      child.stderr.on("data", read)
      child.on("error", give)
      child.on("exit", () => give(new AdbError(`device command ended early: ${output.trim().slice(0, 300)}`, "driver_error")))
    })
  }

  /** Runs a command on the device shell; each argument is single-quoted for that shell. */
  async shell(args: string[], timeoutMs = 30_000): Promise<string> {
    const { stdout } = await this.raw(["shell", args.map(quoteForDeviceShell).join(" ")], timeoutMs)
    return stdout.toString("utf8")
  }

  async execOut(args: string[], timeoutMs = 30_000): Promise<Buffer> {
    const { stdout } = await this.raw(["exec-out", args.map(quoteForDeviceShell).join(" ")], timeoutMs)
    return stdout
  }
}

export function quoteForDeviceShell(arg: string): string {
  if (/^[A-Za-z0-9_./:=@%+,-]+$/.test(arg)) return arg
  return `'${arg.replace(/'/g, `'\\''`)}'`
}

function run(file: string, args: string[], timeout: number): Promise<AdbResult> {
  return new Promise((resolve, reject) => {
    execFile(file, args, { encoding: "buffer", timeout, maxBuffer: 64 * 1024 * 1024 }, (error, stdout, stderr) => {
      if (error) {
        reject(new Error(`adb ${args.join(" ")} failed: ${stderr.toString("utf8").trim() || error.message}`))
        return
      }
      resolve({ stdout, stderr: stderr.toString("utf8") })
    })
  })
}
