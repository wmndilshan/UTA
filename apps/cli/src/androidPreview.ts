/**
 * Headed browser preview of an Android device, with set-of-marks visual grounding and
 * action flashes. Frames come from adb; ScreenBridge is an optional alternative source.
 */

import { chromium, type Browser, type Page } from "playwright"
import {
  flatten,
  type Action,
  type ActionResult,
  type AppState,
  type ArtifactRef,
  type ArtifactStore,
  type CapabilityMatrix,
  type DeviceDriver,
  type GroundedScreenshot,
  type Observation,
  type UiNode,
} from "@uta/core"
import {
  AndroidDriver,
  ScreenBridgeClient,
  isWirelessSerial,
  type AndroidDriverOptions,
} from "@uta/adapter-android"
import type { AppTarget } from "@uta/core"

type AndroidTarget = Extract<AppTarget, { platform: "android" }>

export interface AndroidPreviewOptions {
  /** Without it the preview is UTA's own window, fed over adb (USB or Wi-Fi). */
  screenBridgeUrl?: string
  screenBridgeToken?: string
  /** Open a visible Chromium window showing the phone. */
  preview?: boolean
  /** Prefer ScreenBridge `/api/input` for taps/swipes (coordinates) when possible. */
  bridgeInput?: boolean
  headed?: boolean
  androidOptions?: AndroidDriverOptions
}

/**
 * Wraps AndroidDriver with a browser preview.
 * Hierarchy still comes from UiAutomator; the browser shows the live phone and grounding marks.
 */
export class PreviewAndroidDriver implements DeviceDriver {
  readonly platform = "android" as const
  private readonly inner: AndroidDriver
  private readonly bridge?: ScreenBridgeClient
  private readonly preview: boolean
  private readonly bridgeInput: boolean
  private readonly headed: boolean
  private browser?: Browser
  private page?: Page
  private lastObs?: Observation
  private framePending = false

  constructor(
    private readonly target: AndroidTarget,
    artifacts: ArtifactStore,
    private readonly options: AndroidPreviewOptions,
  ) {
    this.inner = new AndroidDriver(target, artifacts, options.androidOptions)
    if (options.screenBridgeUrl) {
      this.bridge = new ScreenBridgeClient({
        baseUrl: options.screenBridgeUrl,
        token: options.screenBridgeToken ?? process.env.ADB_CONTROL_TOKEN ?? process.env.UTA_SCREENBRIDGE_TOKEN,
      })
    }
    this.preview = options.preview !== false
    this.bridgeInput = options.bridgeInput === true && Boolean(options.screenBridgeUrl)
    this.headed = options.headed ?? true
  }

  capabilities(): CapabilityMatrix {
    const caps = this.inner.capabilities()
    return { ...caps, driver: this.bridge ? "adb+uiautomator+screenbridge" : caps.driver }
  }

  async start(): Promise<void> {
    await this.inner.start()
    const serial = this.inner.serial
    console.error(`  android: ${isWirelessSerial(serial) ? "Wi-Fi" : "USB"} ${serial}`)

    if (this.bridge) {
      const status = await this.bridge.status()
      if (status.authRequired) throw new Error("ScreenBridge requires ADB_CONTROL_TOKEN / UTA_SCREENBRIDGE_TOKEN")
      if (!status.ok && status.error) throw new Error(`ScreenBridge status: ${status.error}`)
      const selected = await this.bridge.select(serial)
      if (!selected.ok) throw new Error(selected.error ?? `Could not select ${serial}`)
    }
    if (this.preview) await this.openPreview(serial)
  }

  /** Observational only: a missing Chromium never blocks the run. */
  private async openPreview(serial: string): Promise<void> {
    try {
      const headless = !this.headed
      // Playwright's own Chromium may not be installed for this version; the person's Chrome does as well.
      this.browser = await chromium.launch({ headless }).catch(() => chromium.launch({ headless, channel: "chrome" }))
      this.page = await this.browser.newPage({ viewport: { width: this.bridge ? 1100 : 480, height: 900 } })
      if (!this.bridge) {
        await this.page.setContent(previewHtml(serial, this.target.packageName))
        return
      }
      const previewUrl = await this.bridge.resolvePreviewUrl()
      await this.page.goto(previewUrl, { waitUntil: "domcontentloaded", timeout: 30_000 })
      // Best-effort: pick the device in the UI if a select exists.
      await this.page.evaluate(
        ({ serial: wanted, token }) => {
          if (token) {
            try {
              sessionStorage.setItem("adb-token", token)
            } catch {
              /* ignore */
            }
          }
          const select = document.querySelector<HTMLSelectElement>("#devices")
          if (select && wanted) {
            select.value = wanted
            document.querySelector<HTMLButtonElement>("#use, #select")?.click()
          }
        },
        { serial, token: this.options.screenBridgeToken ?? "" },
      )
      console.error(`  screenbridge: browser preview → ${previewUrl}`)
    } catch (err) {
      console.error(`  preview unavailable (${err instanceof Error ? err.message : String(err)}); continuing without it`)
      await this.browser?.close().catch(() => undefined)
      this.page = undefined
      this.browser = undefined
    }
  }

  async stop(): Promise<ArtifactRef[]> {
    await this.page?.close().catch(() => undefined)
    await this.browser?.close().catch(() => undefined)
    this.page = undefined
    this.browser = undefined
    return this.inner.stop()
  }

  async observe(options: { screenshot?: boolean } = {}): Promise<Observation> {
    this.lastObs = await this.inner.observe(options)
    this.refreshPreview()
    return this.lastObs
  }

  async perform(action: Action): Promise<ActionResult> {
    let result: ActionResult
    if (this.bridgeInput && this.canBridgeAction(action)) {
      result = await this.performViaBridge(action)
    } else {
      result = await this.inner.perform(action)
    }
    if (result.ok && this.page) {
      await this.flashAction(action).catch(() => undefined)
    }
    return result
  }

  async screenshot(): Promise<Buffer> {
    const fromBridge = await this.bridge?.framePng().catch(() => null)
    if (fromBridge) return fromBridge
    return this.inner.screenshot()
  }

  async appState(): Promise<AppState> {
    return this.inner.appState()
  }

  async groundedScreenshot(): Promise<GroundedScreenshot> {
    const grounded = await this.inner.groundedScreenshot()
    // The image already carries the numbered boxes, so the preview shows exactly what the model saw.
    await this.pushPreviewFrame(grounded.image).catch(() => undefined)
    return grounded
  }

  /** Never awaited: a slow frame over Wi-Fi must not hold up the run. Frames are skipped, not queued. */
  private refreshPreview(): void {
    if (!this.page || this.framePending) return
    this.framePending = true
    void this.screenshot()
      .then(png => this.pushPreviewFrame(png))
      .catch(() => undefined)
      .finally(() => { this.framePending = false })
  }

  private async pushPreviewFrame(png: Buffer): Promise<void> {
    if (!this.page) return
    const dataUrl = `data:image/png;base64,${png.toString("base64")}`
    await this.page.evaluate(url => {
      const img = document.querySelector<HTMLImageElement>("#screen-img, #screen, img")
      const video = document.querySelector<HTMLVideoElement>("video#screen")
      if (img) {
        img.hidden = false
        img.src = url
        if (video) video.hidden = true
        const placeholder = document.getElementById("placeholder")
        if (placeholder) placeholder.hidden = true
      }
    }, dataUrl)
  }

  private canBridgeAction(action: Action): boolean {
    return action.type === "tap" || action.type === "doubleTap" || action.type === "longPress" || action.type === "scroll" || action.type === "swipe" || action.type === "back" || action.type === "typeText"
  }

  private async performViaBridge(action: Action): Promise<ActionResult> {
    const bridge = this.bridge!
    const root = this.lastObs?.root
    const find = (id: string) => (root ? flatten(root).find(n => n.id === id) : undefined)

    if (action.type === "back") {
      const r = await bridge.key("back")
      return r.ok ? { ok: true, detail: "screenbridge back" } : { ok: false, failure: { kind: "driver_error", message: r.error ?? "back failed" } }
    }
    if (action.type === "tap" || action.type === "doubleTap" || action.type === "longPress") {
      const node = find(action.target.elementId)
      if (!node?.bounds) {
        return this.inner.perform(action)
      }
      // adb-remote (:3210) planInput expects device pixels, not 0..1 normalized values.
      const { px, py } = centerPixels(node.bounds)
      if (action.type === "longPress") {
        const r = await bridge.input({ action: "longpress", x: px, y: py, duration: 800 })
        return r.ok ? { ok: true, detail: "screenbridge longpress" } : { ok: false, failure: { kind: "driver_error", message: r.error ?? "longpress failed" } }
      }
      const r = await bridge.tapPixels(px, py)
      if (r.ok && action.type === "doubleTap") await bridge.tapPixels(px, py)
      return r.ok ? { ok: true, detail: "screenbridge tap" } : { ok: false, failure: { kind: "driver_error", message: r.error ?? "tap failed" } }
    }
    if (action.type === "scroll" || action.type === "swipe") {
      const direction = action.type === "scroll" ? action.direction : action.direction
      const amount = action.type === "scroll" ? (action.amount ?? 0.45) : 0.45
      const r = await bridge.input({
        action: "scroll",
        direction: direction === "up" || direction === "down" || direction === "left" || direction === "right" ? direction : "up",
        amount,
        normalized: true,
      })
      return r.ok ? { ok: true, detail: "screenbridge scroll" } : { ok: false, failure: { kind: "driver_error", message: r.error ?? "scroll failed" } }
    }
    if (action.type === "typeText") {
      const r = await bridge.text(action.text)
      return r.ok ? { ok: true, detail: "screenbridge text" } : { ok: false, failure: { kind: "driver_error", message: r.error ?? "text failed" } }
    }
    return this.inner.perform(action)
  }

  private async flashAction(action: Action): Promise<void> {
    if (!this.page || !this.lastObs) return
    if (action.type !== "tap" && action.type !== "doubleTap" && action.type !== "longPress") return
    const node = flatten(this.lastObs.root).find(n => n.id === action.target.elementId)
    if (!node?.bounds) return
    const screen = this.lastObs.root.bounds ?? { width: 720, height: 1600 }
    const { x, y } = centerNorm(node.bounds, screen.width, screen.height)
    await this.page.evaluate(
      ({ nx, ny }) => {
        document.getElementById("__uta_flash__")?.remove()
        const flash = document.createElement("div")
        flash.id = "__uta_flash__"
        flash.style.cssText =
          "position:fixed;width:28px;height:28px;margin:-14px 0 0 -14px;border-radius:50%;border:3px solid #ff3b3b;background:rgba(255,59,59,.35);z-index:2147483647;pointer-events:none;transition:opacity .4s"
        const host =
          document.querySelector("#screen-img") ||
          document.querySelector("#screen") ||
          document.querySelector("#frame") ||
          document.body
        const rect = host.getBoundingClientRect()
        flash.style.left = `${rect.left + nx * rect.width}px`
        flash.style.top = `${rect.top + ny * rect.height}px`
        document.body.appendChild(flash)
        setTimeout(() => {
          flash.style.opacity = "0"
          setTimeout(() => flash.remove(), 400)
        }, 250)
      },
      { nx: x, ny: y },
    )
  }
}

function centerNorm(bounds: { x: number; y: number; width: number; height: number }, dw: number, dh: number) {
  const cx = bounds.x + bounds.width / 2
  const cy = bounds.y + bounds.height / 2
  return {
    x: Math.min(1, Math.max(0, cx / Math.max(1, dw))),
    y: Math.min(1, Math.max(0, cy / Math.max(1, dh))),
  }
}

function centerPixels(bounds: { x: number; y: number; width: number; height: number }) {
  return {
    px: Math.round(bounds.x + bounds.width / 2),
    py: Math.round(bounds.y + bounds.height / 2),
  }
}

function previewHtml(serial: string, packageName: string): string {
  const escape = (value: string) => value.replace(/[&<>"]/g, ch => `&#${ch.charCodeAt(0)};`)
  return `<!doctype html><title>UTA · ${escape(packageName)}</title>
<body style="margin:0;height:100vh;display:flex;flex-direction:column;background:#101418;color:#e6e9ec;font:13px system-ui,sans-serif">
<header style="padding:10px 14px;border-bottom:1px solid #2a3138"><b>${escape(packageName)}</b> <span style="color:#9aa5af">${escape(serial)}</span></header>
<main style="flex:1;min-height:0;display:grid;place-items:center;padding:12px"><img id="screen-img" alt="Live phone screen" style="max-width:100%;max-height:100%;object-fit:contain"></main>`
}
