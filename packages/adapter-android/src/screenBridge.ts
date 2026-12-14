/**
 * HTTP client for ScreenBridge (Relay) — USB or Wi-Fi ADB control + live frames.
 *
 * Flavors:
 * - `adb-remote` (:3210) — `/api/status`, `/api/select`, `/api/input`, `/api/frame`
 * - `signaling` (:3000) — `/api/adb/*` + `/control.html` (WebRTC mirror is separate)
 */

import { spawn } from "node:child_process"

export type ScreenBridgeFlavor = "adb-remote" | "signaling"

export interface ScreenBridgeDevice {
  serial: string
  state: string
  model?: string
  product?: string
  device?: string
}

export interface ScreenBridgeStatus {
  ok: boolean
  adb?: boolean
  devices: ScreenBridgeDevice[]
  selected: string | null
  resolution: { width: number; height: number } | null
  authRequired?: boolean
  error?: string
  flavor: ScreenBridgeFlavor
}

export interface ScreenBridgeInputResult {
  ok: boolean
  error?: string
  latencyMs?: number
  serial?: string
}

export interface ScreenBridgeClientOptions {
  baseUrl: string
  token?: string
  /** Override auto-detected API flavor. */
  flavor?: ScreenBridgeFlavor
  fetchImpl?: typeof fetch
  adbPath?: string
}

function joinUrl(base: string, path: string): string {
  return `${base.replace(/\/$/, "")}${path.startsWith("/") ? path : `/${path}`}`
}

function looksLikeAdbRemoteStatus(body: Record<string, unknown>): boolean {
  return Array.isArray(body.devices) || typeof body.selected === "string" || body.selected === null || body.adb === true || body.adb === false
}

async function runAdb(adbPath: string, args: string[], timeoutMs = 15_000): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(adbPath, args, { stdio: ["ignore", "pipe", "pipe"] })
    let stdout = ""
    let stderr = ""
    const timer = setTimeout(() => {
      child.kill("SIGKILL")
      reject(new Error(`adb ${args.join(" ")} timed out`))
    }, timeoutMs)
    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString()
    })
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString()
    })
    child.on("error", err => {
      clearTimeout(timer)
      reject(err)
    })
    child.on("close", code => {
      clearTimeout(timer)
      resolve({ code: code ?? 1, stdout, stderr })
    })
  })
}

export class ScreenBridgeClient {
  readonly baseUrl: string
  private flavor: ScreenBridgeFlavor | undefined
  private readonly token?: string
  private readonly fetchImpl: typeof fetch
  private readonly adbPath: string

  constructor(options: ScreenBridgeClientOptions) {
    this.baseUrl = options.baseUrl.replace(/\/$/, "")
    this.token = options.token?.trim() || undefined
    this.flavor = options.flavor
    this.fetchImpl = options.fetchImpl ?? fetch
    this.adbPath = options.adbPath ?? process.env.ADB_PATH ?? "adb"
  }

  private headers(json = false): HeadersInit {
    const headers: Record<string, string> = {}
    if (json) headers["content-type"] = "application/json"
    if (this.token) {
      headers["x-adb-token"] = this.token
      headers.authorization = `Bearer ${this.token}`
    }
    return headers
  }

  private async detectFlavor(): Promise<ScreenBridgeFlavor> {
    if (this.flavor) return this.flavor

    // Prefer explicit ADB control routes on the signaling server first.
    const signaling = await this.fetchImpl(joinUrl(this.baseUrl, "/api/adb/status"), { headers: this.headers() }).catch(() => null)
    if (signaling && (signaling.ok || signaling.status === 401)) {
      this.flavor = "signaling"
      return this.flavor
    }

    const remote = await this.fetchImpl(joinUrl(this.baseUrl, "/api/status"), { headers: this.headers() }).catch(() => null)
    if (remote && (remote.ok || remote.status === 401)) {
      const body = (await remote.clone().json().catch(() => ({}))) as Record<string, unknown>
      // Signaling health is `{ ok: true, service: "android-webrtc-mirror" }` — not adb-remote.
      if (body.service === "android-webrtc-mirror") {
        throw new Error(
          `ScreenBridge at ${this.baseUrl} is the WebRTC signaling server without /api/adb/status. Use :3210 (npm run adb-control) or enable ADB control on :3000.`,
        )
      }
      if (looksLikeAdbRemoteStatus(body) || remote.status === 401) {
        this.flavor = "adb-remote"
        return this.flavor
      }
    }

    throw new Error(`ScreenBridge not reachable at ${this.baseUrl} (tried /api/adb/status and /api/status)`)
  }

  private async paths() {
    const flavor = await this.detectFlavor()
    return flavor === "adb-remote"
      ? {
          flavor,
          status: "/api/status",
          select: "/api/select",
          input: "/api/input",
          frame: "/api/frame" as string | null,
          wireless: null as string | null,
          previewPath: "/",
        }
      : {
          flavor,
          status: "/api/adb/status",
          select: "/api/adb/select",
          input: "/api/adb/input",
          frame: null as string | null,
          wireless: "/api/adb/wireless",
          previewPath: "/control.html",
        }
  }

  previewUrl(): string {
    const path = this.flavor === "signaling" ? "/control.html" : "/"
    return joinUrl(this.baseUrl, this.flavor ? path : "/")
  }

  async status(): Promise<ScreenBridgeStatus> {
    const paths = await this.paths()
    const response = await this.fetchImpl(joinUrl(this.baseUrl, paths.status), { headers: this.headers() })
    const body = (await response.json()) as Record<string, unknown>
    if (response.status === 401) {
      return {
        ok: false,
        devices: [],
        selected: null,
        resolution: null,
        authRequired: true,
        error: String(body.error ?? "Control token required"),
        flavor: paths.flavor,
      }
    }
    if (!response.ok) {
      throw new Error(String(body.error ?? `ScreenBridge status HTTP ${response.status}`))
    }
    const devices = Array.isArray(body.devices) ? (body.devices as ScreenBridgeDevice[]) : []
    const selected = typeof body.selected === "string" ? body.selected : null
    const resolution =
      body.resolution && typeof body.resolution === "object"
        ? (body.resolution as { width: number; height: number })
        : body.size && typeof body.size === "object"
          ? (body.size as { width: number; height: number })
          : null
    return {
      ok: body.ok !== false,
      adb: body.adb !== false,
      devices,
      selected,
      resolution,
      authRequired: Boolean(body.authRequired),
      error: typeof body.error === "string" ? body.error : undefined,
      flavor: paths.flavor,
    }
  }

  async select(serial: string): Promise<{ ok: boolean; error?: string }> {
    const paths = await this.paths()
    const response = await this.fetchImpl(joinUrl(this.baseUrl, paths.select), {
      method: "POST",
      headers: this.headers(true),
      body: JSON.stringify({ serial }),
    })
    const body = (await response.json()) as { ok?: boolean; error?: string }
    if (!response.ok || body.ok === false) return { ok: false, error: body.error ?? `select HTTP ${response.status}` }
    return { ok: true }
  }

  async input(payload: Record<string, unknown>): Promise<ScreenBridgeInputResult> {
    const paths = await this.paths()
    const response = await this.fetchImpl(joinUrl(this.baseUrl, paths.input), {
      method: "POST",
      headers: this.headers(true),
      body: JSON.stringify(payload),
    })
    const body = (await response.json()) as ScreenBridgeInputResult
    if (!response.ok || body.ok === false) {
      return { ok: false, error: body.error ?? `input HTTP ${response.status}` }
    }
    return { ok: true, latencyMs: body.latencyMs, serial: body.serial }
  }

  async tapNormalized(x: number, y: number): Promise<ScreenBridgeInputResult> {
    return this.input({ action: "tap", x, y, normalized: true })
  }

  async tapPixels(x: number, y: number): Promise<ScreenBridgeInputResult> {
    return this.input({ action: "tap", x, y, normalized: false })
  }

  async swipeNormalized(
    x1: number,
    y1: number,
    x2: number,
    y2: number,
    duration = 300,
  ): Promise<ScreenBridgeInputResult> {
    return this.input({ action: "swipe", x1, y1, x2, y2, duration, normalized: true })
  }

  async key(key: string): Promise<ScreenBridgeInputResult> {
    return this.input({ action: "key", key })
  }

  async text(text: string): Promise<ScreenBridgeInputResult> {
    return this.input({ action: "text", text })
  }

  /**
   * Switch from USB to Wi-Fi ADB.
   * Signaling exposes `/api/adb/wireless`. adb-remote only does this over Socket.IO,
   * so we fall back to local `adb tcpip` + `adb connect`.
   */
  async connectWireless(options: {
    host: string
    port?: number
    tcpip?: boolean
    serial?: string
  }): Promise<{ ok: boolean; error?: string; serial?: string }> {
    const paths = await this.paths()
    const port = options.port ?? 5555
    const wifiSerial = `${options.host}:${port}`

    if (paths.wireless) {
      const response = await this.fetchImpl(joinUrl(this.baseUrl, paths.wireless), {
        method: "POST",
        headers: this.headers(true),
        body: JSON.stringify({
          host: options.host,
          port,
          tcpip: options.tcpip !== false,
          serial: options.serial,
        }),
      })
      const body = (await response.json()) as { ok?: boolean; error?: string; serial?: string }
      if (!response.ok || body.ok === false) {
        return { ok: false, error: body.error ?? `wireless HTTP ${response.status}` }
      }
      return { ok: true, serial: body.serial ?? wifiSerial }
    }

    try {
      if (options.tcpip !== false) {
        if (!options.serial) return { ok: false, error: "USB serial required before enabling tcpip" }
        const enabled = await runAdb(this.adbPath, ["-s", options.serial, "tcpip", String(port)])
        if (enabled.code !== 0) {
          return { ok: false, error: (enabled.stderr || enabled.stdout || "adb tcpip failed").trim() }
        }
        await new Promise(r => setTimeout(r, 1200))
      }
      const connected = await runAdb(this.adbPath, ["connect", wifiSerial])
      const text = `${connected.stdout}\n${connected.stderr}`.toLowerCase()
      if (connected.code !== 0 || /unable|failed|cannot/.test(text)) {
        return { ok: false, error: (connected.stderr || connected.stdout || "adb connect failed").trim() }
      }
      return { ok: true, serial: wifiSerial }
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) }
    }
  }

  /** Latest PNG from adb-remote live screencap (not available on signaling-only servers). */
  async framePng(): Promise<Buffer | null> {
    const paths = await this.paths()
    if (!paths.frame) return null
    const response = await this.fetchImpl(joinUrl(this.baseUrl, paths.frame), { headers: this.headers() })
    if (!response.ok) return null
    const type = response.headers.get("content-type") ?? ""
    if (!type.includes("png") && !type.includes("octet-stream")) return null
    return Buffer.from(await response.arrayBuffer())
  }

  async resolvePreviewUrl(): Promise<string> {
    const paths = await this.paths()
    return joinUrl(this.baseUrl, paths.previewPath)
  }
}

export function isWirelessSerial(serial: string | undefined): boolean {
  return Boolean(serial && /^\d{1,3}(\.\d{1,3}){3}:\d+$/.test(serial))
}
