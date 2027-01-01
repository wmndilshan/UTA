import { existsSync, realpathSync } from "node:fs"
import { isAbsolute, relative, resolve, sep } from "node:path"
import { chromium, devices, firefox, webkit, type Browser, type BrowserContext, type Dialog, type Frame, type Locator, type Page, type Request } from "playwright"
import {
  ACTION_TYPES,
  emptySignals,
  fail,
  flatten,
  hostInScope,
  ok,
  screenSignature,
  SnapshotCache,
  type Action,
  type ActionResult,
  type AppState,
  type AppTarget,
  type ArtifactRef,
  type ArtifactStore,
  type CapabilityMatrix,
  type CapabilityStatus,
  type DeviceDriver,
  type GroundedScreenshot,
  isInteractive,
  type Observation,
  type Signals,
  type UiNode,
} from "@uta/core"
import { captureDomSnapshot, ID_ATTRIBUTE, type DomSnapshot } from "./domSnapshot"
import { captureViewport } from "./captureViewport"
import { detectWebCaptcha, type CaptchaDetectionResult } from "./captcha"
import { DISMISS_OVERLAY_SCRIPT } from "./dismissOverlay"
import { extractDataFromPage, type ExtractDataRequest, type ExtractDataResult } from "./extractData"
import { humanType } from "./humanType"
import { isNavigationError } from "./navigationError"
import { formatPageError } from "./pageErrors"
import { assertSafeUrlResolved, trustedHostsForTarget } from "./urlGuard"

export {
  detectWebCaptcha,
  type CaptchaDetectionResult,
  CAPTCHA_URL_PATTERNS,
  CAPTCHA_TITLE_PATTERNS,
  CAPTCHA_TEXT_PATTERNS,
} from "./captcha"

type WebTarget = Extract<AppTarget, { platform: "web" }>

export interface WebDriverOptions {
  trace?: boolean
  maxNodes?: number
  /** ms to wait for the page to settle after an action */
  settleMs?: number
}

const UNSUPPORTED = new Set<Action["type"]>(["openDeepLink", "hideKeyboard"])
const MAX_FRAMES = 8

/** Remembers new tabs and downloads the page asks for, so an action waits for one only when it is coming. */
const TRACK_SCRIPT = `(() => {
  const open = window.open
  window.open = function (...args) { window.__utaOpened = true; return open.apply(this, args) }
  const click = HTMLAnchorElement.prototype.click
  // Export buttons click a link that is not in the document, which no event listener sees.
  HTMLAnchorElement.prototype.click = function () { if (this.hasAttribute("download")) window.__utaDownload = true; return click.call(this) }
  window.addEventListener("click", event => { if (event.target?.closest?.("a[download]")) window.__utaDownload = true }, true)
})()`
/** Before a click: does this element itself open another tab? Also forgets earlier requests. Runs in the browser. */
function opensTab(element: Element): boolean {
  Object.assign(window, { __utaOpened: false, __utaDownload: false })
  const host = element.closest("a[href], area[href], form")
  if (host?.hasAttribute("download")) return false
  const target = element.getAttribute("formtarget") || host?.getAttribute("target") || (host && document.querySelector("base[target]")?.getAttribute("target"))
  return Boolean(target) && !["_self", "_top", "_parent"].includes(target!.toLowerCase())
}

/** Move the nearest overflow host, or the page, by one scroll step. Runs in the browser. */
function scrollOverflow(args: { id: string; direction: string; amount: number; attr: string }): boolean {
  const canScroll = (node: HTMLElement, axis: "y" | "x"): boolean => {
    const style = window.getComputedStyle(node)
    const overflow = axis === "y" ? style.overflowY : style.overflowX
    if (overflow !== "auto" && overflow !== "scroll" && overflow !== "overlay") return false
    return axis === "y" ? node.scrollHeight > node.clientHeight + 4 : node.scrollWidth > node.clientWidth + 4
  }
  const hostFrom = (start: HTMLElement | null): HTMLElement | null => {
    let node = start
    while (node) {
      if (canScroll(node, "y") || canScroll(node, "x")) return node
      node = node.parentElement
    }
    return null
  }
  const start = args.id ? document.querySelector(`[${args.attr}="${args.id}"]`) as HTMLElement | null : null
  let host = start ? hostFrom(start) : null
  if (!host && !args.id) {
    // A page that can scroll a little must not steal the gesture from an inner windowed list
    // whose hidden overflow is larger: scrolling the document would leave that list in place.
    const axis: "y" | "x" = args.direction === "left" || args.direction === "right" ? "x" : "y"
    const overflow = (node: HTMLElement): number => axis === "y" ? node.scrollHeight - node.clientHeight : node.scrollWidth - node.clientWidth
    const candidates: HTMLElement[] = []
    const page = document.scrollingElement as HTMLElement | null
    if (page && (canScroll(page, axis) || overflow(page) > 4)) candidates.push(page)
    for (const node of Array.from(document.querySelectorAll("*")) as HTMLElement[]) {
      if (canScroll(node, axis)) candidates.push(node)
    }
    host = candidates.sort((a, b) => overflow(b) - overflow(a) || (b.clientWidth * b.clientHeight) - (a.clientWidth * a.clientHeight))[0] ?? null
  }
  if (!host) return false
  // Step by the host's own window, not the page viewport: a 220px feed would otherwise jump
  // past records that never appear in any observed window.
  const dy = args.direction === "down" ? host.clientHeight * args.amount : args.direction === "up" ? -host.clientHeight * args.amount : 0
  const dx = args.direction === "right" ? host.clientWidth * args.amount : args.direction === "left" ? -host.clientWidth * args.amount : 0
  const beforeTop = host.scrollTop
  const beforeLeft = host.scrollLeft
  host.scrollTop += dy
  host.scrollLeft += dx
  host.dispatchEvent(new Event("scroll"))
  return host.scrollTop !== beforeTop || host.scrollLeft !== beforeLeft
}

/**
 * Playwright adapter. One browser per driver instance; browser-agent's process-wide
 * BrowserManager singleton is deliberately not carried over.
 *
 * Beyond basic actions it covers what real web apps need: iframes and open shadow
 * roots in the snapshot, popups/new tabs, dialogs, downloads, uploads, hover,
 * device emulation, saved login state, and an origin allowlist so a run never
 * wanders off the app under test.
 */
export class WebDriver implements DeviceDriver {
  readonly platform = "web" as const
  private browser?: Browser
  private context?: BrowserContext
  /** Open tabs, most recent last; the last one is active. */
  private pages: Page[] = []
  private readonly snapshots = new SnapshotCache()
  private signals: Signals = emptySignals()
  /** element-id prefix → frame, for the latest snapshot */
  private frames = new Map<string, Frame>()
  private nextDialog: { accept: boolean; promptText?: string } | undefined
  private lastRoot?: UiNode
  /** Downloads still being saved; actions wait for them so the next observation sees the file. */
  private readonly pendingDownloads = new Set<Promise<void>>()
  /** Download events can arrive just after observe() snapshots and drains signals. */
  private readonly downloadEvents: string[] = []
  private readonly saved: ArtifactRef[] = []
  /** What the current action set in motion; settle() waits for exactly that. */
  private readonly requests = new Set<Request>()
  private navigation: Request | "done" | "aborted" | undefined
  private downloadsStarted = 0

  constructor(
    private readonly target: WebTarget,
    private readonly artifacts: ArtifactStore,
    private readonly options: WebDriverOptions = {},
  ) {}

  capabilities(): CapabilityMatrix {
    const actions = Object.fromEntries(
      ACTION_TYPES.map(type => [type, (UNSUPPORTED.has(type) ? "NOT_SUPPORTED" : "LIVE_VERIFIED") as CapabilityStatus]),
    ) as CapabilityMatrix["actions"]
    return { platform: "web", driver: `playwright:${this.target.channel ?? this.target.browser}`, actions, observe: "LIVE_VERIFIED", screenshot: "LIVE_VERIFIED", logs: "LIVE_VERIFIED" }
  }

  async start(): Promise<void> {
    const engine = { chromium, firefox, webkit }[this.target.browser]
    const emulation = this.target.device ? devices[this.target.device] : undefined
    if (this.target.device && !emulation) throw new Error(`unknown Playwright device "${this.target.device}"`)
    if (this.target.storageState && !existsSync(this.target.storageState)) throw new Error(`storage state file not found: ${this.target.storageState}`)
    // Chrome's automatic page translation rewrites the DOM under test; a test must see the app's own text.
    const args = this.target.browser === "chromium" ? ["--disable-features=Translate,TranslateUI"] : []
    this.browser = await engine.launch({ headless: this.target.headless, channel: this.target.channel, args })
    this.context = await this.browser.newContext({
      ...(emulation ?? { viewport: this.target.viewport ?? { width: 1280, height: 800 } }),
      ...(this.target.viewport ? { viewport: this.target.viewport } : {}),
      locale: this.target.locale,
      timezoneId: this.target.timezoneId,
      storageState: this.target.storageState,
      acceptDownloads: true,
      recordVideo: this.target.recordVideo ? { dir: this.artifacts.pathFor("video") } : undefined,
    })
    this.context.setDefaultNavigationTimeout(this.target.navigationTimeoutMs)
    if (this.options.trace) await this.context.tracing.start({ screenshots: true, snapshots: true })
    await this.guardNavigation(this.context)
    await this.context.addInitScript(TRACK_SCRIPT)
    // tsx wraps named functions in __name(), so functions handed to evaluate() need it in the page.
    await this.context.addInitScript("globalThis.__name ??= fn => fn")
    this.context.on("page", page => this.adopt(page))
    this.adopt(await this.context.newPage())
  }

  private trustedHosts(): string[] {
    return trustedHostsForTarget(this.target.baseUrl, this.target.allowedHosts)
  }

  /**
   * Top-level navigations outside the allowed hosts are aborted before any request
   * leaves the browser. Embedded third-party frames (captcha, payments, maps) are part
   * of the page and stay allowed. In-scope navigations also get a DNS private-IP check
   * unless the host is the trusted app base / allowedHosts (local fixtures).
   */
  private async guardNavigation(context: BrowserContext): Promise<void> {
    await context.route("**/*", async route => {
      const request = route.request()
      const url = request.url()
      let topLevel = false
      try {
        topLevel = request.isNavigationRequest() && request.frame().parentFrame() === null
      } catch {
        // Service-worker requests have no frame.
      }
      if (topLevel) {
        if (!hostInScope(url, this.target.baseUrl, this.target.allowedHosts)) {
          this.signals.blockedNavigations.push(url)
          // "aborted" cancels the navigation so the page stays put ("blockedbyclient" shows an error page).
          await route.abort("aborted")
          return
        }
        try {
          await assertSafeUrlResolved(url, { trustedHosts: this.trustedHosts() })
        } catch (error) {
          this.signals.blockedNavigations.push(`${url} (${String(error)})`)
          await route.abort("aborted")
          return
        }
      }
      await route.fallback()
    })
  }

  /** Structured CSS extraction without dumping the accessibility tree. */
  async extractData(request: ExtractDataRequest): Promise<ExtractDataResult> {
    return extractDataFromPage(this.activePage, request)
  }

  /** Tracks a tab (the first one, or a popup the app opened) and makes it active. */
  private adopt(page: Page): void {
    if (this.pages.includes(page)) return
    this.pages.push(page)
    page.on("close", () => {
      this.pages = this.pages.filter(open => open !== page)
      this.snapshots.invalidate()
    })
    page.on("request", request => {
      if (["websocket", "eventsource", "media", "ping"].includes(request.resourceType())) return
      this.requests.add(request)
      try {
        if (request.isNavigationRequest() && request.frame() === page.mainFrame()) this.navigation = request
      } catch {
        // Service-worker requests have no frame.
      }
    })
    const ended = (request: Request, next: "done" | "aborted") => {
      this.requests.delete(request)
      if (this.navigation === request) this.navigation = next
    }
    page.on("requestfinished", request => ended(request, "done"))
    page.on("requestfailed", request => ended(request, "aborted"))
    page.on("console", message => {
      if (message.type() === "error") this.signals.consoleErrors.push(message.text().slice(0, 500))
    })
    page.on("pageerror", error => {
      const formatted = formatPageError(error.message)
      this.signals[formatted.bucket].push(formatted.line)
    })
    page.on("response", async response => {
      if (response.status() >= 500) this.signals.networkErrors.push(`${response.status()} ${response.request().method()} ${response.url()}`)
      try {
        const req = response.request()
        const url = response.url()
        const method = req.method()
        const status = response.status()
        const headers = response.headers()
        const contentType = headers["content-type"] || ""

        let requestBody = req.postData() || undefined
        let responseBody: string | undefined
        if (/json|text|graphql/.test(contentType) && !/javascript|css/.test(contentType)) {
          responseBody = await response.text().catch(() => undefined)
          if (responseBody && responseBody.length > 5000) {
            responseBody = responseBody.slice(0, 5000) + "... [truncated]"
          }
        }

        const isGraphQL = url.includes("/graphql") || Boolean(requestBody && (requestBody.includes("query") || requestBody.includes("mutation")))
        let graphQLOperationName: string | undefined
        let graphQLVariables: Record<string, any> | undefined

        if (isGraphQL && requestBody) {
          try {
            const parsed = JSON.parse(requestBody)
            graphQLOperationName = parsed.operationName
            graphQLVariables = parsed.variables
          } catch {
            // non-json body
          }
        }

        const sanitizedHeaders: Record<string, string> = {}
        for (const [k, v] of Object.entries(headers)) {
          if (/auth|cookie|token|secret|key/i.test(k)) {
            sanitizedHeaders[k] = "[REDACTED]"
          } else {
            sanitizedHeaders[k] = v
          }
        }

        this.signals.networkActivity.push({
          url,
          method,
          status,
          requestBody,
          responseBody,
          headers: sanitizedHeaders,
          timingMs: response.request().timing()?.responseEnd,
          isGraphQL,
          graphQLOperationName,
          graphQLVariables,
          timestamp: new Date().toISOString(),
        })
      } catch {
        // Ignore response inspection errors
      }
    })
    page.on("requestfailed", request => {
      const reason = request.failure()?.errorText ?? "failed"
      if (!/ERR_ABORTED|ERR_BLOCKED_BY_CLIENT/.test(reason)) this.signals.networkErrors.push(`${reason} ${request.method()} ${request.url()}`)
    })
    page.on("websocket", ws => {
      ws.on("framereceived", frame => {
        try {
          const payload = typeof frame.payload === "string" ? frame.payload : frame.payload.toString("utf-8")
          this.signals.webSocketEvents.push({
            direction: "received",
            payload: payload.slice(0, 2000),
            timestamp: new Date().toISOString(),
          })
        } catch {
          // ignore binary decoding
        }
      })
      ws.on("framesent", frame => {
        try {
          const payload = typeof frame.payload === "string" ? frame.payload : frame.payload.toString("utf-8")
          this.signals.webSocketEvents.push({
            direction: "sent",
            payload: payload.slice(0, 2000),
            timestamp: new Date().toISOString(),
          })
        } catch {
          // ignore binary decoding
        }
      })
    })
    page.on("dialog", dialog => void this.onDialog(dialog))
    page.on("download", download => {
      this.downloadsStarted++
      const name = download.suggestedFilename()
      // Record the browser event immediately. Saving the artifact is async and
      // must not race the next observation's one-shot signal collection.
      this.downloadEvents.push(name)
      const path = this.artifacts.pathFor(`download-${name}`)
      const saving: Promise<void> = download.saveAs(path).then(() => {
        this.saved.push({ id: `download-${name}`, kind: "other", path })
      }).catch(error => {
        this.signals.networkErrors.push(`download ${name} failed: ${String(error)}`)
      }).finally(() => this.pendingDownloads.delete(saving))
      this.pendingDownloads.add(saving)
    })
    if (this.pages.length > 1) this.snapshots.invalidate()
  }

  /** Dialogs block the page: record them, then answer as configured (dismiss by default). */
  private async onDialog(dialog: Dialog): Promise<void> {
    this.signals.dialogs.push(`${dialog.type()}: ${dialog.message()}`.slice(0, 500))
    const answer = this.nextDialog
    this.nextDialog = undefined
    try {
      if (answer?.accept || dialog.type() === "alert") await dialog.accept(answer?.promptText)
      else await dialog.dismiss()
    } catch {
      // The page may already have closed.
    }
  }

  private get activePage(): Page {
    const page = this.pages.at(-1)
    if (!page) throw new Error("WebDriver not started (or every tab was closed)")
    return page
  }

  async stop(): Promise<ArtifactRef[]> {
    const refs: ArtifactRef[] = [...this.saved]
    try {
      if (this.target.saveStorageState && this.context) {
        await this.context.storageState({ path: this.target.saveStorageState })
      }
      if (this.options.trace && this.context) {
        const path = this.artifacts.pathFor("trace.zip")
        await this.context.tracing.stop({ path })
        refs.push({ id: "trace", kind: "trace", path })
      }
      const videos = this.target.recordVideo ? this.pages.map(page => page.video()).filter(video => video !== null) : []
      await this.context?.close().catch(() => undefined)
      for (const video of videos) {
        const path = await video.path().catch(() => undefined)
        if (path) refs.push({ id: `video-${refs.length}`, kind: "video", path })
      }
    } finally {
      await this.browser?.close().catch(() => undefined)
      this.browser = undefined
      this.context = undefined
      this.pages = []
      this.snapshots.invalidate()
    }
    return refs
  }

  async observe(options: { screenshot?: boolean } = {}): Promise<Observation> {
    const page = this.activePage
    const { root, nodeCount, truncated } = await this.snapshotWithFrames(page)
    const snapshotId = this.snapshots.remember(root)
    this.lastRoot = root
    if (this.downloadEvents.length) {
      this.signals.downloads.push(...this.downloadEvents)
      this.downloadEvents.length = 0
    }
    const signals = this.signals
    this.signals = emptySignals()
    const observation: Observation = {
      snapshotId,
      platform: "web",
      capturedAt: new Date().toISOString(),
      app: await this.appStateOf(page),
      root,
      signature: screenSignature(root),
      nodeCount,
      truncated,
      signals,
    }
    if (options.screenshot) {
      observation.screenshot = await this.artifacts.put(`screen-${snapshotId}.png`, await this.screenshot(), "screenshot")
    }
    return observation
  }

  /**
   * Main document plus child iframes. Each frame's tree hangs under its <iframe>
   * node, with ids prefixed per frame and bounds shifted into page coordinates.
   */
  private async snapshotWithFrames(page: Page): Promise<{ root: UiNode; nodeCount: number; truncated: boolean }> {
    const maxNodes = this.options.maxNodes ?? 2_500
    let main = await this.captureSettled(page.mainFrame(), "")
    if (main.nodeCount < 5) {
      // Splash screens and client-rendered apps: give the page one bounded chance to render.
      await page.waitForLoadState("load", { timeout: 10_000 }).catch(() => undefined)
      await page.waitForLoadState("networkidle", { timeout: 5_000 }).catch(() => undefined)
      main = await this.captureSettled(page.mainFrame(), "")
    }
    const root: UiNode = main.root ?? { id: "e0", role: "document", enabled: true, children: [] }
    const frames = new Map<string, Frame>([["", page.mainFrame()]])
    let nodeCount = main.nodeCount
    let truncated = main.truncated
    const byId = new Map(flatten(root).map(node => [node.id, node]))

    let index = 0
    for (const frame of page.mainFrame().childFrames().slice(0, MAX_FRAMES)) {
      try {
        const element = await frame.frameElement()
        const hostId = await element.getAttribute(ID_ATTRIBUTE)
        const host = hostId ? byId.get(hostId) : undefined
        if (!host) continue // hidden or zero-size iframe
        const prefix = `f${++index}`
        const inner = await this.captureSettled(frame, prefix, Math.max(50, maxNodes - nodeCount))
        if (!inner.root) continue
        const offset = host.bounds ?? { x: 0, y: 0 }
        for (const node of flatten(inner.root)) {
          if (node.bounds) node.bounds = { ...node.bounds, x: node.bounds.x + offset.x, y: node.bounds.y + offset.y }
        }
        host.children.push(inner.root)
        frames.set(prefix, frame)
        nodeCount += inner.nodeCount
        truncated ||= inner.truncated
      } catch {
        truncated = true // detached or cross-process frame that vanished mid-snapshot
      }
    }
    this.frames = frames
    return { root, nodeCount, truncated }
  }

  /** Real sites redirect or re-render right after load; retry a snapshot that raced a navigation. */
  private async captureSettled(frame: Frame, idPrefix: string, maxNodes = this.options.maxNodes ?? 2_500): Promise<DomSnapshot> {
    for (let attempt = 1; ; attempt++) {
      await frame.waitForLoadState("domcontentloaded").catch(() => undefined)
      try {
        return await captureDomSnapshot(frame, { maxDepth: 40, maxNodes, idPrefix })
      } catch (error) {
        if (attempt >= 3 || !/Execution context was destroyed|navigation/i.test(String(error))) throw error
        await frame.waitForLoadState("load", { timeout: 10_000 }).catch(() => undefined)
      }
    }
  }

  async appState(): Promise<AppState> {
    return this.appStateOf(this.activePage)
  }

  async detectCaptcha(): Promise<CaptchaDetectionResult> {
    return detectWebCaptcha(this.activePage)
  }

  private async appStateOf(page: Page): Promise<AppState> {
    const tabs = this.pages.length > 1 ? ` (tab ${this.pages.length})` : ""
    const captcha: CaptchaDetectionResult = await detectWebCaptcha(page).catch(() => ({ detected: false }))
    return {
      appId: new URL(this.target.baseUrl).origin,
      foreground: !page.isClosed() && hostInScope(page.url(), this.target.baseUrl, this.target.allowedHosts),
      location: page.url(),
      title: `${await page.title().catch(() => "")}${tabs}`,
      ...(captcha.detected && captcha.reason ? { blocker: `captcha_challenge: ${captcha.reason}` } : {}),
    }
  }

  async screenshot(): Promise<Buffer> {
    return captureViewport(this.activePage, { fullPage: false })
  }

  /**
   * Draws numbered boxes over the latest snapshot's interactive elements that are in
   * the viewport and not covered (checked with elementFromPoint at their centre),
   * screenshots, then removes the overlay. Technique adapted from browser-agent's
   * visual grounding tool, driven by our snapshot ids instead of fresh selectors.
   */
  async groundedScreenshot(): Promise<GroundedScreenshot> {
    const snapshotId = this.snapshots.latestId
    const root = this.lastRoot
    if (!snapshotId || !root) throw new Error("observe before asking for a grounded screenshot")
    const page = this.activePage
    const viewport = page.viewportSize() ?? { width: 1280, height: 800 }
    const candidates = flatten(root)
      .filter(node => isInteractive(node) && node.enabled && node.bounds && node.bounds.width >= 4 && node.bounds.height >= 4)
      .filter(node => node.bounds!.x < viewport.width && node.bounds!.y < viewport.height && node.bounds!.x + node.bounds!.width > 0 && node.bounds!.y + node.bounds!.height > 0)
      .slice(0, 120)
      .map(node => ({ id: node.id, ...node.bounds! }))
    const marked = await page.evaluate(`((items) => {
      const colors = ["#FF3B3B", "#FF9500", "#30D158", "#3A84FF", "#BF5AF2", "#FF375F", "#40C8E0", "#B8860B"]
      document.getElementById("__uta_marks__")?.remove()
      const layer = document.createElement("div")
      layer.id = "__uta_marks__"
      layer.style.cssText = "position:fixed;inset:0;pointer-events:none;z-index:2147483647"
      const kept = []
      for (const item of items) {
        const cx = item.x + item.width / 2, cy = item.y + item.height / 2
        const self = document.querySelector('[${ID_ATTRIBUTE}="' + item.id + '"]')
        // Main-frame elements must be what is actually on top at their centre; frame content is trusted.
        if (self) {
          const hit = document.elementFromPoint(cx, cy)
          if (!hit || !(hit === self || self.contains(hit) || hit.contains(self))) continue
        }
        const mark = kept.length + 1
        const color = colors[mark % colors.length]
        const box = document.createElement("div")
        box.style.cssText = "position:fixed;border:2px solid " + color + ";left:" + item.x + "px;top:" + item.y + "px;width:" + item.width + "px;height:" + item.height + "px;box-sizing:border-box"
        const tag = document.createElement("div")
        tag.textContent = String(mark)
        tag.style.cssText = "position:absolute;left:-2px;top:-16px;background:" + color + ";color:#fff;font:bold 11px/14px sans-serif;padding:0 3px;border-radius:2px"
        box.appendChild(tag)
        layer.appendChild(box)
        kept.push({ mark, elementId: item.id })
      }
      document.body.appendChild(layer)
      return kept
    })(${JSON.stringify(candidates)})`) as { mark: number; elementId: string }[]
    try {
      const image = await captureViewport(page, { fullPage: false })
      await this.artifacts.put(`grounding-${snapshotId}.png`, image, "screenshot")
      return { snapshotId, image, marks: marked }
    } finally {
      await page.evaluate(`document.getElementById("__uta_marks__")?.remove()`).catch(() => undefined)
    }
  }

  private locate(elementId: string): Locator {
    const prefix = elementId.match(/^(f\d+)e\d+$/)?.[1] ?? ""
    const frame = this.frames.get(prefix) ?? this.activePage.mainFrame()
    return frame.locator(`[${ID_ATTRIBUTE}="${elementId}"]`)
  }

  /**
   * Client-rendered apps can reuse a DOM node for different content between the
   * snapshot and the action (e.g. a nav re-render). Acting then would click the wrong
   * thing, so refuse when the stamped element is gone or no longer shows its label.
   */
  private async contentDrift(nodes: UiNode[]): Promise<string | undefined> {
    for (const node of nodes) {
      const locator = this.locate(node.id)
      if ((await locator.count()) === 0) return `element ${node.id} was re-rendered since the snapshot; observe again`
      // Only labels that come from the element's own text can be compared (inputs get theirs from <label>).
      if (!["button", "link", "tab", "menuitem", "option", "heading", "text"].includes(node.role)) continue
      const expected = (node.name ?? node.text ?? "").replace(/\s+/g, " ").trim().toLowerCase()
      if (!expected) continue
      const live = (await locator.evaluate(element => {
        const html = element as HTMLElement
        return element.getAttribute("aria-label") || html.innerText || element.getAttribute("title") || ""
      }).catch(() => "")).replace(/\s+/g, " ").trim().toLowerCase()
      if (live && !live.includes(expected) && !expected.includes(live)) {
        return `element ${node.id} now shows "${live.slice(0, 60)}" instead of "${expected.slice(0, 60)}"; observe again`
      }
    }
    return undefined
  }

  private uploadPaths(files: string[]): string[] | ActionResult {
    const rawRoot = this.target.uploadsDir ?? "uploads"
    const root = resolve(rawRoot)
    if (!existsSync(root)) return fail("denied", `uploads folder does not exist: ${root}`)
    const canonicalRoot = realpathSync(root)
    const paths: string[] = []
    for (const file of files) {
      if (file.includes("\0")) return fail("denied", "null bytes in upload file path")
      const resolvedPath = resolve(canonicalRoot, file)
      const lexicalInside = relative(canonicalRoot, resolvedPath)
      if (
        lexicalInside.startsWith("..") ||
        isAbsolute(lexicalInside) ||
        (!resolvedPath.startsWith(canonicalRoot + sep) && resolvedPath !== canonicalRoot)
      ) {
        return fail("denied", `${file} is outside the uploads folder ${root}`)
      }
      if (!existsSync(resolvedPath)) return fail("element_not_found", `upload file not found: ${file}`)
      const canonicalPath = realpathSync(resolvedPath)
      const canonicalInside = relative(canonicalRoot, canonicalPath)
      if (
        canonicalInside.startsWith("..") ||
        isAbsolute(canonicalInside) ||
        (!canonicalPath.startsWith(canonicalRoot + sep) && canonicalPath !== canonicalRoot)
      ) {
        return fail("denied", `${file} is outside the uploads folder ${root}`)
      }
      paths.push(canonicalPath)
    }
    return paths
  }

  async perform(action: Action): Promise<ActionResult> {
    if (UNSUPPORTED.has(action.type)) return fail("unsupported", `${action.type} is not supported on web`)
    const checked = this.snapshots.check(action)
    if (!Array.isArray(checked)) return checked
    const drift = await this.contentDrift(checked)
    if (drift) return fail("stale_snapshot", drift)
    const started = Date.now()
    const page = this.activePage
    const timeout = 8_000
    this.requests.clear()
    this.navigation = undefined
    const downloadsBefore = this.downloadsStarted
    try {
      switch (action.type) {
        case "tap": {
          const element = this.locate(action.target.elementId)
          const frame = this.frameOf(action.target.elementId)
          const newTab = await element.evaluate(opensTab, undefined, { timeout })
          // A real popup can take a while under load, so the wait is long — but only when one is coming.
          const popup = page.waitForEvent("popup", { timeout: 10_000 }).catch(() => undefined)
          await element.click({
            timeout,
            button: action.button ?? "left",
          })
          const expected = newTab || await frame.evaluate("window.__utaOpened === true").catch(() => false)
          const opened = expected ? await popup : undefined
          if (opened) {
            this.adopt(opened)
            await opened.waitForLoadState("domcontentloaded").catch(() => undefined)
          }
          break
        }
        case "doubleTap":
          await this.locate(action.target.elementId).dblclick({ timeout })
          break
        case "longPress": {
          const box = await this.locate(action.target.elementId).boundingBox()
          if (!box) return fail("element_not_found", "element has no box")
          await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
          await page.mouse.down()
          await page.waitForTimeout(action.durationMs)
          await page.mouse.up()
          break
        }
        case "hover":
          await this.locate(action.target.elementId).hover({ timeout })
          break
        case "typeText": {
          const field = this.locate(action.target.elementId)
          const isEditable = await field.evaluate(el => {
            const html = el as HTMLElement
            return html.isContentEditable || el.getAttribute("contenteditable") === "true" || el.classList.contains("ProseMirror") || el.classList.contains("ql-editor")
          }).catch(() => false)
          if (action.human || isEditable) {
            await field.click({ timeout })
            if (action.clear) {
              await page.keyboard.press("ControlOrMeta+a")
              await page.keyboard.press("Backspace")
            }
            if (action.human) await humanType(page, action.text, action.typingMode ?? "normal")
            else await page.keyboard.type(action.text)
          } else if (action.clear) {
            await field.fill(action.text, { timeout })
          } else {
            await field.pressSequentially(action.text, { timeout })
          }
          // Dismiss typeahead overlays so the next tap is not stolen.
          if (action.human) await page.keyboard.press("Escape").catch(() => undefined)
          if (action.submit) await field.press("Enter")
          break
        }
        case "clearText":
          await this.locate(action.target.elementId).fill("", { timeout })
          break
        case "selectOption": {
          const field = this.locate(action.target.elementId)
          try {
            const tag = await field.evaluate(element => element.tagName.toLowerCase(), undefined, { timeout })
            if (tag === "select") {
              await field.selectOption({ label: action.option }, { timeout })
            } else {
              // Custom dropdown: open it, then pick the option by role or visible text.
              await field.click({ timeout })
              const frame = this.frameOf(action.target.elementId)
              const byRole = frame.getByRole("option", { name: action.option, exact: true })
              await (await byRole.count() ? byRole.first() : frame.getByText(action.option, { exact: true }).first()).click({ timeout })
            }
          } catch (error) {
            if (!isNavigationError(error)) throw error
            await page.waitForLoadState("domcontentloaded", { timeout: 15_000 }).catch(() => undefined)
            return { ...ok(`selected "${action.option}" (navigated)`), durationMs: Date.now() - started }
          }
          break
        }
        case "uploadFile": {
          const paths = this.uploadPaths(action.files)
          if (!Array.isArray(paths)) return paths
          await this.locate(action.target.elementId).setInputFiles(paths, { timeout })
          break
        }
        case "dismissOverlay": {
          const closed = await page.evaluate(`(${DISMISS_OVERLAY_SCRIPT})(${Boolean(action.force)})`) as string | null
          if (!closed && action.escape) await page.keyboard.press("Escape")
          await page.waitForTimeout(400)
          await this.settle()
          return { ...ok(closed ? `closed overlay via ${closed}` : action.escape ? "no close control found; pressed Escape" : "no overlay to close"), durationMs: Date.now() - started }
        }
        case "handleNextDialog":
          this.nextDialog = { accept: action.accept, promptText: action.promptText }
          return ok(`next dialog will be ${action.accept ? "accepted" : "dismissed"}`)
        case "scroll":
        case "swipe": {
          const viewport = page.viewportSize() ?? { width: 1280, height: 800 }
          const amount = action.type === "scroll" ? action.amount : 0.6
          // A swipe "up" moves content up, like scrolling down.
          const direction = action.type === "swipe" ? ({ up: "down", down: "up", left: "right", right: "left" } as const)[action.direction] : action.direction
          const dy = direction === "down" ? viewport.height * amount : direction === "up" ? -viewport.height * amount : 0
          const dx = direction === "right" ? viewport.width * amount : direction === "left" ? -viewport.width * amount : 0
          // Inner overflow lists (windowed feeds) do not move when the page itself is wheeled.
          // Serialized by hand: tsx/esbuild wraps named functions in __name(), which does not exist in the page.
          const scrolled = await page.evaluate(`(() => { const __name = (fn) => fn; return (${scrollOverflow.toString()})(${JSON.stringify({ id: action.target?.elementId ?? "", direction, amount, attr: ID_ATTRIBUTE })}) })()`) as boolean
          if (scrolled) break
          if (action.target) await this.locate(action.target.elementId).hover({ timeout })
          await page.mouse.wheel(dx, dy)
          break
        }
        case "drag": {
          const source = this.locate(action.target.elementId)
          const target = this.locate(action.to.elementId)
          try {
            await source.dragTo(target, { timeout })
          } catch {
            // HTML5 DragEvent fallback
            await page.evaluate(({ srcId, dstId, idAttr }) => {
              const src = document.querySelector(`[${idAttr}="${srcId}"]`)
              const dst = document.querySelector(`[${idAttr}="${dstId}"]`)
              if (!src || !dst) return
              const dataTransfer = new DataTransfer()
              src.dispatchEvent(new DragEvent("dragstart", { bubbles: true, cancelable: true, dataTransfer }))
              dst.dispatchEvent(new DragEvent("dragenter", { bubbles: true, cancelable: true, dataTransfer }))
              dst.dispatchEvent(new DragEvent("dragover", { bubbles: true, cancelable: true, dataTransfer }))
              dst.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer }))
              src.dispatchEvent(new DragEvent("dragend", { bubbles: true, cancelable: true, dataTransfer }))
            }, { srcId: action.target.elementId, dstId: action.to.elementId, idAttr: ID_ATTRIBUTE })
          }
          break
        }
        case "pressKey": {
          const count = Math.max(1, Math.min(50, action.repeat ?? 1))
          for (let i = 0; i < count; i++) {
            if (action.key.toLowerCase() === "back") await page.goBack()
            else await page.keyboard.press(action.key)
          }
          break
        }
        case "back":
          // A popup tab has no history of its own: "back" closes it and returns to the opener.
          if (this.pages.length > 1 && !(await page.evaluate(() => history.length > 1).catch(() => false))) await page.close()
          else await page.goBack({ waitUntil: "domcontentloaded" })
          break
        case "goForward": {
          const response = await page.goForward({ waitUntil: "domcontentloaded" })
          if (!response) return fail("driver_error", "no forward history entry is available")
          break
        }
        case "reload":
          await page.reload({ waitUntil: "domcontentloaded" })
          break
        case "navigate": {
          const url = new URL(action.url, this.target.baseUrl).toString()
          if (!hostInScope(url, this.target.baseUrl, this.target.allowedHosts)) {
            this.signals.blockedNavigations.push(url)
            return fail("denied", `${url} is outside the app under test; add its host to allowedHosts to permit it`)
          }
          try {
            await assertSafeUrlResolved(url, { trustedHosts: this.trustedHosts() })
          } catch (error) {
            this.signals.blockedNavigations.push(url)
            return fail("denied", String(error))
          }
          await page.goto(url, { waitUntil: "domcontentloaded" })
          break
        }
        case "launchApp":
          if (action.reset) await this.context?.clearCookies()
          // Close stray popups so the run starts from one tab.
          for (const extra of this.pages.slice(0, -1)) await extra.close().catch(() => undefined)
          // One retry: a slow first load (cold CDN, edge checks) often succeeds the second time.
          await this.activePage.goto(this.target.baseUrl, { waitUntil: "domcontentloaded" })
            .catch(async error => {
              if (!String(error).includes("Timeout")) throw error
              await this.activePage.goto(this.target.baseUrl, { waitUntil: "domcontentloaded" })
            })
          break
        case "terminateApp":
          await page.goto("about:blank")
          break
        case "wait":
          await page.waitForTimeout(action.ms)
          break
        case "waitFor": {
          const timeoutMs = action.timeoutMs ?? 10_000
          if (action.target) {
            await this.locate(action.target.elementId).waitFor({ state: action.state ?? "visible", timeout: timeoutMs })
          } else if (action.text) {
            await page.getByText(action.text, { exact: false }).first().waitFor({ state: action.state ?? "visible", timeout: timeoutMs })
          } else if (action.urlContains) {
            await page.waitForURL(url => url.toString().includes(action.urlContains!), { timeout: timeoutMs })
          } else if (action.loadState) {
            await page.waitForLoadState(action.loadState, { timeout: timeoutMs })
          } else {
            return fail("driver_error", "waitFor requires target, text, urlContains, or loadState")
          }
          break
        }
        case "tapPoint":
          await page.mouse.click(action.x, action.y)
          break
        case "mockRoute": {
          await page.route(action.urlPattern, async route => {
            if (action.delayMs && action.delayMs > 0) await new Promise(r => setTimeout(r, action.delayMs))
            await route.fulfill({
              status: action.status ?? 200,
              contentType: action.contentType ?? "application/json",
              body: action.body ?? "",
            })
          })
          return { ...ok(`mocked route ${action.urlPattern} with status ${action.status ?? 200}`), durationMs: Date.now() - started }
        }
        case "unmockRoute": {
          await page.unroute(action.urlPattern).catch(() => undefined)
          return { ...ok(`unmocked route ${action.urlPattern}`), durationMs: Date.now() - started }
        }
        case "switchTab": {
          if (action.tabIndex !== undefined) {
            const targetPage = this.pages[action.tabIndex]
            if (!targetPage) return fail("element_not_found", `tab index ${action.tabIndex} does not exist`)
            this.pages = this.pages.filter(p => p !== targetPage).concat(targetPage)
            await targetPage.bringToFront().catch(() => undefined)
            this.snapshots.invalidate()
            return { ...ok(`switched to tab index ${action.tabIndex}`), durationMs: Date.now() - started }
          }
          if (action.urlPattern) {
            const regex = new RegExp(action.urlPattern)
            const targetPage = this.pages.find(p => regex.test(p.url()))
            if (!targetPage) return fail("element_not_found", `no tab matches ${action.urlPattern}`)
            this.pages = this.pages.filter(p => p !== targetPage).concat(targetPage)
            await targetPage.bringToFront().catch(() => undefined)
            this.snapshots.invalidate()
            return { ...ok(`switched to tab matching ${action.urlPattern}`), durationMs: Date.now() - started }
          }
          return { ...ok("switched tab"), durationMs: Date.now() - started }
        }
        case "openTab": {
          if (!this.context) return fail("driver_error", "browser context not started")
          const tab = await this.context.newPage()
          this.adopt(tab)
          if (action.url) {
            const url = new URL(action.url, this.target.baseUrl).toString()
            if (!hostInScope(url, this.target.baseUrl, this.target.allowedHosts)) {
              this.signals.blockedNavigations.push(url)
              await tab.close().catch(() => undefined)
              this.pages = this.pages.filter(p => p !== tab)
              return fail("denied", `${url} is outside the app under test`)
            }
            await assertSafeUrlResolved(url, { trustedHosts: this.trustedHosts() })
            await tab.goto(url, { waitUntil: "domcontentloaded" })
          }
          this.snapshots.invalidate()
          return { ...ok(`opened tab ${this.pages.length - 1}${action.url ? ` → ${tab.url()}` : ""}`), durationMs: Date.now() - started }
        }
        case "closeTab": {
          if (this.pages.length <= 1) return fail("denied", "cannot close the only open tab")
          const index = action.tabIndex === -1
            ? this.pages.length - 1
            : action.tabIndex ?? this.pages.length - 1
          const targetPage = this.pages[index]
          if (!targetPage) return fail("element_not_found", `tab index ${index} does not exist`)
          await targetPage.close().catch(() => undefined)
          this.pages = this.pages.filter(p => p !== targetPage)
          await this.activePage.bringToFront().catch(() => undefined)
          this.snapshots.invalidate()
          return { ...ok(`closed tab ${index}; active=${this.pages.length - 1}`), durationMs: Date.now() - started }
        }
        case "clearStorage": {
          await this.context?.clearCookies().catch(() => undefined)
          await page.evaluate(() => {
            try { localStorage.clear() } catch {}
            try { sessionStorage.clear() } catch {}
          }).catch(() => undefined)
          return { ...ok("cleared cookies and web storage"), durationMs: Date.now() - started }
        }
        case "evaluateScript": {
          const result = await page.evaluate(action.script)
          let output = "executed script"
          try {
            if (result !== undefined) {
              output = typeof result === "object" ? JSON.stringify(result) : String(result)
            }
          } catch {
            output = String(result)
          }
          return { ...ok(output.slice(0, 500)), durationMs: Date.now() - started }
        }
        default:
          return fail("unsupported", `${action.type} is not supported on web`)
      }
    } catch (error) {
      const message = String(error).slice(0, 500)
      return fail(message.includes("Timeout") ? "timeout" : "driver_error", message)
    } finally {
      this.snapshots.invalidate()
    }
    await this.settle({ page, frame: action.type === "tap" ? this.frameOf(action.target.elementId) : page.mainFrame(), downloadsBefore })
    return { ...ok(action.type), durationMs: Date.now() - started }
  }

  private frameOf(elementId: string): Frame {
    return this.frames.get(elementId.match(/^(f\d+)e/)?.[1] ?? "") ?? this.activePage.mainFrame()
  }

  /**
   * Waits for what the action started. A new document waits for its network to go idle; otherwise
   * only the requests made since the action count, so a page that polls forever does not cost the
   * full wait on every click, and data fetched by a click is waited for.
   */
  private async settle(acted?: { page: Page; frame: Frame; downloadsBefore: number }): Promise<void> {
    const page = this.pages.at(-1)
    const limit = this.options.settleMs ?? 1_500
    if (page) {
      const started = Date.now()
      let quietSince = started
      while (this.navigation !== "done") {
        await new Promise(resolve => setTimeout(resolve, 25))
        const now = Date.now()
        if (this.requests.size) quietSince = now
        if (now - quietSince >= 75 || now - started >= (typeof this.navigation === "object" ? 10_000 : limit)) break
      }
      await page.waitForLoadState("domcontentloaded", { timeout: 5_000 }).catch(() => undefined)
      if ((this.navigation && this.navigation !== "aborted") || (acted && page !== acted.page)) await page.waitForLoadState("networkidle", { timeout: limit }).catch(() => undefined)
    }
    if (acted) {
      // A file served as an attachment aborts the navigation that asked for it.
      const asked = await acted.frame.evaluate("(() => { const asked = window.__utaDownload === true; window.__utaDownload = false; return asked })()").catch(() => false)
      const until = Date.now() + (asked ? 5_000 : this.navigation === "aborted" ? 2_500 : 0)
      while (this.downloadsStarted === acted.downloadsBefore && Date.now() < until) await new Promise(resolve => setTimeout(resolve, 25))
    }
    // A download the action started may still be saving (its event arrives after the click).
    if (this.pendingDownloads.size) {
      await Promise.race([Promise.all(this.pendingDownloads), new Promise(resolve => setTimeout(resolve, 10_000))])
    }
  }
}
