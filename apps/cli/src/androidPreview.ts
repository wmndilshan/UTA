/**
 * Headed browser preview of an Android device via ScreenBridge, with set-of-marks
 * visual grounding and action flashes for the autonomous agent.
 */

import { chromium, type Browser, type Page } from "playwright"
import {
  flatten,
  isInteractive,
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
  screenBridgeUrl: string
  screenBridgeToken?: string
  /** Open a visible Chromium window on the ScreenBridge control page. */
  preview?: boolean
  /** Prefer ScreenBridge `/api/input` for taps/swipes (coordinates) when possible. */
  bridgeInput?: boolean
  /**
   * Switch USB → Wi-Fi before the run.
   * Pass `host:port` or just `host` (port defaults to 5555).
   */
  wifi?: string
  headed?: boolean
  androidOptions?: AndroidDriverOptions
}

function parseWifi(spec: string): { host: string; port: number } {
  const trimmed = spec.trim()
  if (trimmed.includes(":")) {
    const [host, portText] = trimmed.split(":")
    return { host: host!, port: Number(portText) || 5555 }
  }
  return { host: trimmed, port: 5555 }
}

/**
 * Wraps AndroidDriver with a ScreenBridge-backed browser preview.
 * Hierarchy still comes from UiAutomator; the browser shows the live phone and grounding marks.
 */
export class ScreenBridgeAndroidDriver implements DeviceDriver {
  readonly platform = "android" as const
  private readonly inner: AndroidDriver
  private readonly bridge: ScreenBridgeClient
  private readonly preview: boolean
  private readonly bridgeInput: boolean
  private readonly wifi?: string
  private readonly headed: boolean
  private browser?: Browser
  private page?: Page
  private lastObs?: Observation
  private deviceWidth = 720
  private deviceHeight = 1600

  constructor(
    private readonly target: AndroidTarget,
    private readonly artifacts: ArtifactStore,
    private readonly options: AndroidPreviewOptions,
  ) {
    this.inner = new AndroidDriver(target, artifacts, options.androidOptions)
    this.bridge = new ScreenBridgeClient({
      baseUrl: options.screenBridgeUrl,
      token: options.screenBridgeToken ?? process.env.ADB_CONTROL_TOKEN ?? process.env.UTA_SCREENBRIDGE_TOKEN,
    })
    this.preview = options.preview !== false
    this.bridgeInput = options.bridgeInput === true
    this.wifi = options.wifi
    this.headed = options.headed ?? true
  }

  capabilities(): CapabilityMatrix {
    const caps = this.inner.capabilities()
    return { ...caps, driver: "adb+uiautomator+screenbridge" }
  }

  async start(): Promise<void> {
    await this.inner.start()

    const status = await this.bridge.status()
    if (status.authRequired) {
      throw new Error("ScreenBridge requires ADB_CONTROL_TOKEN / UTA_SCREENBRIDGE_TOKEN")
    }
    if (!status.ok && status.error) {
      throw new Error(`ScreenBridge status: ${status.error}`)
    }

    let serial = this.target.serial
    if (!serial) {
      const ready = status.devices.find(d => d.state === "device")
      serial = ready?.serial
    }
    if (!serial) throw new Error("No Android device available for ScreenBridge select")

    const selected = await this.bridge.select(serial)
    if (!selected.ok) throw new Error(selected.error ?? `Could not select ${serial}`)

    if (this.wifi) {
      const { host, port } = parseWifi(this.wifi)
      const wireless = await this.bridge.connectWireless({
        host,
        port,
        tcpip: !isWirelessSerial(serial),
        serial,
      })
      if (!wireless.ok) throw new Error(wireless.error ?? "Wi-Fi ADB connect failed")
      const wifiSerial = wireless.serial ?? `${host}:${port}`
      await this.bridge.select(wifiSerial)
      await this.inner.reconnect(wifiSerial)
      console.error(`  screenbridge: Wi-Fi ADB ${wifiSerial}`)
    } else if (isWirelessSerial(serial)) {
      console.error(`  screenbridge: using wireless serial ${serial}`)
    } else {
      console.error(`  screenbridge: USB serial ${serial}`)
    }

    const refreshed = await this.bridge.status()
    if (refreshed.resolution) {
      this.deviceWidth = refreshed.resolution.width
      this.deviceHeight = refreshed.resolution.height
    }

    if (this.preview) {
      const previewUrl = await this.bridge.resolvePreviewUrl()
      try {
        this.browser = await chromium.launch({
          headless: !this.headed,
          args: ["--disable-web-security"],
        })
        this.page = await this.browser.newPage({ viewport: { width: 1100, height: 900 } })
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
          { serial: this.target.serial ?? serial, token: this.options.screenBridgeToken ?? "" },
        )
        console.error(`  screenbridge: browser preview → ${previewUrl}`)
      } catch (err) {
        // Preview is observational — never block autonomous execution if Chromium is missing.
        console.error(`  screenbridge: preview unavailable (${err instanceof Error ? err.message : String(err)}); continuing without headed window`)
        await this.page?.close().catch(() => undefined)
        await this.browser?.close().catch(() => undefined)
        this.page = undefined
        this.browser = undefined
      }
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
    const shot = options.screenshot ? this.lastObs.screenshot : undefined
    if (this.page) {
      const png =
        (await this.bridge.framePng().catch(() => null)) ??
        (await this.inner.screenshot().catch(() => null))
      if (png) await this.pushPreviewFrame(png)
    }
    void shot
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
      const png = await this.inner.screenshot().catch(() => null)
      if (png) await this.pushPreviewFrame(png).catch(() => undefined)
    }
    return result
  }

  async screenshot(): Promise<Buffer> {
    const fromBridge = await this.bridge.framePng().catch(() => null)
    if (fromBridge) return fromBridge
    return this.inner.screenshot()
  }

  async appState(): Promise<AppState> {
    return this.inner.appState()
  }

  async groundedScreenshot(): Promise<GroundedScreenshot> {
    const obs = this.lastObs
    if (!obs) throw new Error("observe before asking for a grounded screenshot")
    const png = await this.screenshot()
    const marks = interactiveMarks(obs.root)
    // Always render marks on a dedicated page so the live ScreenBridge preview stays intact.
    const page = await this.ensureOffscreenPage()
    const stageW = Math.min(900, this.deviceWidth)
    const stageH = Math.min(1600, Math.round(this.deviceHeight * (stageW / Math.max(1, this.deviceWidth))))
    await page.setViewportSize({ width: stageW + 40, height: stageH + 40 })
    const dataUrl = `data:image/png;base64,${png.toString("base64")}`
    await page.setContent(groundingHtml(dataUrl, marks, this.deviceWidth, this.deviceHeight), { waitUntil: "domcontentloaded" })
    const image = await page.locator("#stage").screenshot({ type: "png" })
    await page.close().catch(() => undefined)
    await this.artifacts.put(`grounding-${obs.snapshotId}.png`, image, "screenshot")
    if (this.page) {
      await this.overlayGroundingMarks(marks).catch(() => undefined)
      await this.pushPreviewFrame(png).catch(() => undefined)
    }
    return {
      snapshotId: obs.snapshotId,
      image,
      marks: marks.map((m, i) => ({ mark: i + 1, elementId: m.id })),
    }
  }

  /** Draw set-of-marks boxes on the live preview without leaving the ScreenBridge page. */
  private async overlayGroundingMarks(
    marks: Array<{ id: string; x: number; y: number; width: number; height: number }>,
  ): Promise<void> {
    if (!this.page) return
    await this.page.evaluate(
      ({ marks: boxes, dw, dh }) => {
        document.getElementById("__uta_marks__")?.remove()
        const host =
          document.querySelector("#screen-img") ||
          document.querySelector("#screen") ||
          document.querySelector("video#screen") ||
          document.querySelector("#frame")
        if (!host) return
        const rect = host.getBoundingClientRect()
        const layer = document.createElement("div")
        layer.id = "__uta_marks__"
        layer.style.cssText = `position:fixed;left:${rect.left}px;top:${rect.top}px;width:${rect.width}px;height:${rect.height}px;pointer-events:none;z-index:2147483646`
        const colors = ["#FF3B3B", "#FF9500", "#30D158", "#3A84FF", "#BF5AF2", "#FF375F", "#40C8E0", "#B8860B"]
        boxes.forEach((m, i) => {
          const mark = i + 1
          const color = colors[mark % colors.length]!
          const box = document.createElement("div")
          box.style.cssText = `position:absolute;left:${(m.x / dw) * 100}%;top:${(m.y / dh) * 100}%;width:${(m.width / dw) * 100}%;height:${(m.height / dh) * 100}%;border:2px solid ${color};box-sizing:border-box`
          const label = document.createElement("span")
          label.textContent = String(mark)
          label.style.cssText = `position:absolute;left:-2px;top:-14px;background:${color};color:#fff;font:bold 11px/14px sans-serif;padding:0 3px;border-radius:2px`
          box.appendChild(label)
          layer.appendChild(box)
        })
        document.body.appendChild(layer)
        setTimeout(() => layer.remove(), 2500)
      },
      { marks, dw: this.deviceWidth, dh: this.deviceHeight },
    )
  }

  private async ensureOffscreenPage(): Promise<Page> {
    if (!this.browser) {
      this.browser = await chromium.launch({ headless: true })
    }
    return this.browser.newPage()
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
    const root = this.lastObs?.root
    const find = (id: string) => (root ? flatten(root).find(n => n.id === id) : undefined)

    if (action.type === "back") {
      const r = await this.bridge.key("back")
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
        const r = await this.bridge.input({ action: "longpress", x: px, y: py, duration: 800 })
        return r.ok ? { ok: true, detail: "screenbridge longpress" } : { ok: false, failure: { kind: "driver_error", message: r.error ?? "longpress failed" } }
      }
      const r = await this.bridge.tapPixels(px, py)
      if (r.ok && action.type === "doubleTap") await this.bridge.tapPixels(px, py)
      return r.ok ? { ok: true, detail: "screenbridge tap" } : { ok: false, failure: { kind: "driver_error", message: r.error ?? "tap failed" } }
    }
    if (action.type === "scroll" || action.type === "swipe") {
      const direction = action.type === "scroll" ? action.direction : action.direction
      const amount = action.type === "scroll" ? (action.amount ?? 0.45) : 0.45
      const r = await this.bridge.input({
        action: "scroll",
        direction: direction === "up" || direction === "down" || direction === "left" || direction === "right" ? direction : "up",
        amount,
        normalized: true,
      })
      return r.ok ? { ok: true, detail: "screenbridge scroll" } : { ok: false, failure: { kind: "driver_error", message: r.error ?? "scroll failed" } }
    }
    if (action.type === "typeText") {
      const r = await this.bridge.text(action.text)
      return r.ok ? { ok: true, detail: "screenbridge text" } : { ok: false, failure: { kind: "driver_error", message: r.error ?? "text failed" } }
    }
    return this.inner.perform(action)
  }

  private async flashAction(action: Action): Promise<void> {
    if (!this.page || !this.lastObs) return
    if (action.type !== "tap" && action.type !== "doubleTap" && action.type !== "longPress") return
    const node = flatten(this.lastObs.root).find(n => n.id === action.target.elementId)
    if (!node?.bounds) return
    const { x, y } = centerNorm(node.bounds, this.deviceWidth, this.deviceHeight)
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

function interactiveMarks(root: UiNode): Array<{ id: string; x: number; y: number; width: number; height: number }> {
  return flatten(root)
    .filter(n => isInteractive(n) && n.enabled && n.bounds && n.bounds.width >= 4 && n.bounds.height >= 4)
    .slice(0, 80)
    .map(n => ({ id: n.id, ...n.bounds! }))
}

function groundingHtml(
  dataUrl: string,
  marks: Array<{ id: string; x: number; y: number; width: number; height: number }>,
  deviceWidth: number,
  deviceHeight: number,
): string {
  const colors = ["#FF3B3B", "#FF9500", "#30D158", "#3A84FF", "#BF5AF2", "#FF375F", "#40C8E0", "#B8860B"]
  const boxes = marks
    .map((m, i) => {
      const mark = i + 1
      const color = colors[mark % colors.length]
      const left = (m.x / deviceWidth) * 100
      const top = (m.y / deviceHeight) * 100
      const width = (m.width / deviceWidth) * 100
      const height = (m.height / deviceHeight) * 100
      return `<div style="position:absolute;left:${left}%;top:${top}%;width:${width}%;height:${height}%;border:2px solid ${color};box-sizing:border-box"><span style="position:absolute;left:-2px;top:-16px;background:${color};color:#fff;font:bold 11px/14px sans-serif;padding:0 3px;border-radius:2px">${mark}</span></div>`
    })
    .join("")
  return `<!doctype html><html><body style="margin:0;background:#111;display:flex;align-items:center;justify-content:center;min-height:100vh">
<div id="stage" style="position:relative;max-width:900px;width:100%">
  <img src="${dataUrl}" style="display:block;width:100%;height:auto"/>
  <div style="position:absolute;inset:0;pointer-events:none">${boxes}</div>
</div></body></html>`
}

export async function createScreenBridgeAndroidDriver(
  target: AndroidTarget,
  artifacts: ArtifactStore,
  options: AndroidPreviewOptions,
): Promise<ScreenBridgeAndroidDriver> {
  return new ScreenBridgeAndroidDriver(target, artifacts, options)
}
