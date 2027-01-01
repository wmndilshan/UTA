import {
  ACTION_TYPES,
  centerOf,
  drawGroundingMarks,
  emptySignals,
  fail,
  flatten,
  groundingMarks,
  ok,
  screenSignature,
  SnapshotCache,
  type Action,
  type ActionResult,
  type AppState,
  type AppTarget,
  type ArtifactRef,
  type ArtifactStore,
  type Bounds,
  type CapabilityMatrix,
  type CapabilityStatus,
  type DeviceDriver,
  type GroundedScreenshot,
  type Observation,
  type UiNode,
} from "@uta/core"
import { AdbClient, AdbError } from "./AdbClient"
import { classifyAdbError } from "./adbErrors"
import { ScreenReader } from "./screenReader"
import { connectWifi } from "./wifi"
import { HIERARCHY_FALLBACK_PATH, parseUiAutomatorDump, readUiHierarchy, type ParsedHierarchy } from "./uiautomator"

type AndroidTarget = Extract<AppTarget, { platform: "android" }>

export interface AndroidDriverOptions {
  /** ms to let the UI settle after an action before the next observation */
  settleMs?: number
  /**
   * Keep the screen on while plugged in for the duration of the run (restored on stop).
   * Without it, long waits (other players' turns, slow loads) let the phone time out and lock.
   */
  keepAwake?: boolean
  /** How long a launch waits for the application to come to the front (default 8000ms). */
  foregroundTimeoutMs?: number
}

const KEYCODES: Record<string, number> = {
  enter: 66, back: 4, home: 3, tab: 61, escape: 111, esc: 111, delete: 67, backspace: 67, del: 67,
  search: 84, menu: 82, up: 19, down: 20, left: 21, right: 22, space: 62, appswitch: 187,
}

/**
 * adb adapter: observes with `uiautomator dump`, acts with `input` at the centre of
 * the resolved element's bounds (callers never pass coordinates), and reads the
 * crash buffer for the target package as a smoke signal.
 */
export class AndroidDriver implements DeviceDriver {
  readonly platform = "android" as const
  private adb?: AdbClient
  private readonly snapshots = new SnapshotCache()
  private screen?: { width: number; height: number }
  private seenCrashLines = new Set<string>()
  private lastRoot?: UiNode
  private reader?: ScreenReader
  private readerRetryAt = 0
  /** Resolved launcher component (null = could not resolve; undefined = not tried yet). */
  private launcher?: string | null
  /** The device's own "stay awake while charging" value, put back on stop. */
  private restoreStayOn?: string

  constructor(
    private readonly target: AndroidTarget,
    private readonly artifacts: ArtifactStore,
    private readonly options: AndroidDriverOptions = {},
  ) {}

  capabilities(): CapabilityMatrix {
    // Honesty: contract-verified in CI/fixtures. LIVE_VERIFIED is reserved for recorded live-device evidence.
    const actions = Object.fromEntries(ACTION_TYPES.map(type => [type, "IMPLEMENTED" as CapabilityStatus])) as CapabilityMatrix["actions"]
    for (const type of [
      "navigate", "hover", "uploadFile", "handleNextDialog", "mockRoute", "unmockRoute",
      "switchTab", "openTab", "closeTab", "clearStorage", "goForward", "reload", "evaluateScript",
    ] as const) {
      actions[type] = "NOT_SUPPORTED"
    }
    // waitFor polls UiAutomator dumps for text/target (no loadState/urlContains on Android).
    actions.waitFor = "IMPLEMENTED"
    return { platform: "android", driver: "adb+uiautomator", actions, observe: "IMPLEMENTED", screenshot: "IMPLEMENTED", logs: "IMPLEMENTED" }
  }

  private get client(): AdbClient {
    if (!this.adb) throw new Error("AndroidDriver not started")
    return this.adb
  }

  /** The adb serial in use: `host:port` once the run moved to Wi-Fi. */
  get serial(): string {
    return this.client.serial
  }

  /** Re-point the driver at another adb serial (e.g. after USB→Wi-Fi). */
  async reconnect(serial: string): Promise<void> {
    await this.closeReader()
    this.adb = await AdbClient.connect(serial)
    const size = (await this.client.shell(["wm", "size"])).match(/(\d+)x(\d+)\s*$/m)
    if (size) this.screen = { width: Number(size[1]), height: Number(size[2]) }
  }

  async start(): Promise<void> {
    const serial = this.target.wifi ? await connectWifi({ serial: this.target.serial, address: this.target.wifi }) : this.target.serial
    this.adb = await AdbClient.connect(serial)
    const size = (await this.client.shell(["wm", "size"])).match(/(\d+)x(\d+)\s*$/m)
    if (size) this.screen = { width: Number(size[1]), height: Number(size[2]) }
    // Waking the screen is harmless; unlocking is left to a person.
    await this.client.shell(["input", "keyevent", "KEYCODE_WAKEUP"]).catch(() => undefined)
    // Expanded quick-settings / notification shade steals taps (seen on TECNO HiOS).
    await this.collapseShade()
    if (this.options.keepAwake !== false) {
      const original = (await this.client.shell(["settings", "get", "global", "stay_on_while_plugged_in"]).catch(() => "")).trim()
      if (/^\d+$/.test(original)) {
        this.restoreStayOn = original
        await this.client.shell(["settings", "put", "global", "stay_on_while_plugged_in", "7"]).catch(() => undefined)
      }
    }
    if (this.target.apkPath) await this.client.raw(["install", "-r", this.target.apkPath], 180_000)
    // Remember crashes that happened before this run so they are not blamed on it.
    for (const line of await this.crashLines()) this.seenCrashLines.add(line)
  }

  async stop(): Promise<ArtifactRef[]> {
    this.snapshots.invalidate()
    await this.closeReader()
    if (this.restoreStayOn !== undefined && this.adb) {
      await this.client.shell(["settings", "put", "global", "stay_on_while_plugged_in", this.restoreStayOn]).catch(() => undefined)
      this.restoreStayOn = undefined
    }
    return []
  }

  async observe(options: { screenshot?: boolean } = {}): Promise<Observation> {
    let parsed: ParsedHierarchy
    // One adb call reads the tree and the device state: each extra call costs 200-400ms over Wi-Fi.
    let state: string | undefined
    try {
      const fast = await this.readerHierarchy()
      if (fast) state = await this.client.execOut(["sh", "-c", STATE_SCRIPT], 30_000).then(String, () => undefined)
      // A dark screen or an open shade is put right by the full script, which then reads again.
      parsed = fast && state && !NEEDS_PREPARING.test(state) ? fast : await this.uiautomatorHierarchy(async () => {
        const out = (await this.client.execOut(["sh", "-c", LOOK_SCRIPT], 30_000)).toString("utf8")
        const [xml, after] = out.split(LOOK_MARKER)
        state = after
        return xml!
      })
    } catch (error) {
      const message = String(error instanceof Error ? error.message : error)
      throw new AdbError(message, "ui_hierarchy_unavailable")
    }
    this.lastRoot = parsed.root
    const snapshotId = this.snapshots.remember(parsed.root)
    const signals = emptySignals()
    // Without a wakefulness line the state was not read: ask separately rather than assume "in front".
    const read = state && /mWakefulness=/.test(state) && /ResumedActivity/.test(state) ? state : undefined
    const [fresh, app] = read !== undefined
      ? [this.signalsFrom(read), this.appStateFrom(read, blockerFrom(read, read), parsed.packages)]
      : await Promise.all([this.newSignals(), this.appState(parsed.packages)])
    signals.crashes.push(...fresh.crashes)
    signals.anrs.push(...fresh.anrs)
    if (fresh.crashes.length || fresh.anrs.length) {
      const body = [
        ...fresh.crashes.map(line => `[crash] ${line}`),
        ...fresh.anrs.map(line => `[anr] ${line}`),
      ].join("\n")
      await this.artifacts.put(`android-signals-${snapshotId}.txt`, body, "log").catch(() => undefined)
    }
    const observation: Observation = {
      snapshotId,
      platform: "android",
      capturedAt: new Date().toISOString(),
      app,
      root: parsed.root,
      signature: screenSignature(parsed.root),
      nodeCount: parsed.nodeCount,
      truncated: false,
      signals,
    }
    if (options.screenshot) observation.screenshot = await this.artifacts.put(`screen-${snapshotId}.png`, await this.screenshot(), "screenshot")
    return observation
  }

  async appState(windowPackages?: string[]): Promise<AppState> {
    const [activities, blocker] = await Promise.all([this.client.shell(["dumpsys", "activity", "activities"]), this.deviceBlocker()])
    return this.appStateFrom(activities, blocker, windowPackages)
  }

  private appStateFrom(activities: string, blocker: string | undefined, windowPackages?: string[]): AppState {
    const resumed = activities.match(/(?:mResumedActivity|topResumedActivity|ResumedActivity)[:=].*?\s([\w.]+)\/([\w.$]+)/)
    const resumedPackage = resumed?.[1]
    const activity = resumed ? `${resumed[1]}/${resumed[2]}` : undefined
    // The resumed activity can sit behind the lock screen, so the visible window must agree too.
    const visible = windowPackages ? windowPackages.includes(this.target.packageName) : true
    const foreground = !blocker && visible && (resumedPackage ? resumedPackage === this.target.packageName : true)
    return { appId: this.target.packageName, foreground, location: activity, ...(blocker ? { blocker } : {}) }
  }

  /** Screen off or keyguard showing: the agent cannot (and must not) get past these itself. */
  private async deviceBlocker(): Promise<string | undefined> {
    let windowDump = this.client.shell(["dumpsys", "window"]).catch(() => "")
    let power = await this.client.shell(["dumpsys", "power"]).catch(() => "")
    if (/mWakefulness=(Asleep|Dozing|Dreaming)/.test(power)) {
      // The display timed out during a long wait: waking it is harmless (unlocking is not ours to do).
      await this.client.shell(["input", "keyevent", "KEYCODE_WAKEUP"]).catch(() => undefined)
      await sleep(600)
      power = await this.client.shell(["dumpsys", "power"]).catch(() => "")
      windowDump = this.client.shell(["dumpsys", "window"]).catch(() => "")
    }
    return blockerFrom(power, await windowDump)
  }

  async screenshot(): Promise<Buffer> {
    return this.client.execOut(["screencap", "-p"], 30_000)
  }

  /**
   * Numbered boxes over the latest snapshot's interactive elements. UiAutomator bounds and
   * screencap share one pixel space, so no scaling is involved.
   */
  async groundedScreenshot(): Promise<GroundedScreenshot> {
    const snapshotId = this.snapshots.latestId
    if (!snapshotId || !this.lastRoot) throw new Error("observe before asking for a grounded screenshot")
    const png = await this.screenshot()
    const marks = groundingMarks(this.lastRoot, { width: png.readUInt32BE(16), height: png.readUInt32BE(20) })
    const image = drawGroundingMarks(png, marks)
    await this.artifacts.put(`grounding-${snapshotId}.png`, image, "screenshot")
    return { snapshotId, image, marks: marks.map(({ mark, elementId }) => ({ mark, elementId })) }
  }

  async getOrientation(): Promise<"portrait" | "landscape"> {
    try {
      const window = await this.client.shell(["dumpsys", "window", "displays"]).catch(() => "")
      const wm = await this.client.shell(["wm", "size"]).catch(() => "")
      return parseOrientation(window, wm)
    } catch {
      return "portrait"
    }
  }

  async ensureScreenAwake(): Promise<boolean> {
    try {
      let power = await this.client.shell(["dumpsys", "power"]).catch(() => "")
      if (!isWakefulnessAwake(power)) {
        await this.client.shell(["input", "keyevent", "KEYCODE_WAKEUP"]).catch(() => undefined)
        await sleep(600)
        power = await this.client.shell(["dumpsys", "power"]).catch(() => "")
      }
      await this.collapseShade()
      return isWakefulnessAwake(power)
    } catch {
      return true
    }
  }

  private async dumpHierarchy(): Promise<ParsedHierarchy> {
    return await this.readerHierarchy() ?? this.uiautomatorHierarchy()
  }

  /** The tree from the screen reader, or undefined when uiautomator has to read it. */
  private async readerHierarchy(): Promise<ParsedHierarchy | undefined> {
    if (Date.now() < this.readerRetryAt) return undefined
    let reason = "no readable window"
    for (let attempt = 0; attempt < 4; attempt++) {
      if (attempt) await sleep(300)
      try {
        this.reader ??= await ScreenReader.open(this.client)
        // Empty while a window is only just opening: read again.
        const xml = await this.reader.read()
        if (xml) return parseUiAutomatorDump(xml)
      } catch (error) {
        reason = String(error instanceof Error ? error.message : error).slice(0, 200)
        await this.closeReader()
        if (attempt) break
      }
    }
    this.readerRetryAt = Date.now() + READER_RETRY_MS
    console.error(`  android: the fast screen reader is unavailable (${reason}); using uiautomator, about 3 s per screen, for now`)
    return undefined
  }

  private async closeReader(): Promise<void> {
    const reader = this.reader
    this.reader = undefined
    await reader?.close()
  }

  /**
   * One hierarchy read: `uiautomator dump /dev/tty`, falling back to a file dump and retrying
   * with backoff. A busy or animating UI refuses a dump now and then; that must not fail a case.
   * When every attempt fails it is a driver failure (adb/uiautomator), never the app's.
   */
  private async uiautomatorHierarchy(read?: () => Promise<string>): Promise<ParsedHierarchy> {
    // Android gives out one automation connection, and uiautomator needs it.
    await this.closeReader()
    return readUiHierarchy({
      toTty: read ?? (async () => (await this.client.execOut(["uiautomator", "dump", "/dev/tty"], 30_000)).toString("utf8")),
      toFile: async path => {
        await this.client.shell(["uiautomator", "dump", path], 30_000)
        return (await this.client.execOut(["cat", path], 15_000)).toString("utf8")
      },
    })
  }

  /**
   * Waits until the target application is in front — or something else is (another package's
   * interstitial, the launcher) or the bounded time is up. A cold start can show the launcher
   * for a moment, and some devices show an advertisement of another package on top of the app;
   * that one is dismissed once with Back, as a person would. A browser-less device that keeps
   * another package in front is reported as it is.
   */
  private async waitForForeground(timeoutMs = this.options.foregroundTimeoutMs ?? 8_000): Promise<void> {
    const started = Date.now()
    const deadline = started + timeoutMs
    let dismissedForeign = false
    for (;;) {
      const state = await this.appState().catch(() => undefined)
      if (!state || state.foreground || state.blocker) return
      const location = state.location ?? ""
      const foreign = Boolean(location) && !location.startsWith(`${this.target.packageName}/`)
      if (foreign && !dismissedForeign && Date.now() - started > 1_200) {
        dismissedForeign = true
        await this.client.shell(["input", "keyevent", String(KEYCODES.back)]).catch(() => undefined)
      }
      if (Date.now() >= deadline) return
      await sleep(300)
    }
  }

  /** Collapse notification / quick-settings shade so taps hit the app, not tiles. */
  private async collapseShade(): Promise<void> {
    await this.client.shell(["cmd", "statusbar", "collapse"]).catch(() => undefined)
    // Older / OEM builds without cmd statusbar: Back often dismisses an expanded shade.
    // Only send when shade windows are visible to avoid leaving the app.
    const window = await this.client.shell(["dumpsys", "window", "windows"]).catch(() => "")
    if (/StatusBar|NotificationShade|QuickSettings|ExpandedPanel/i.test(window) && /mExpandedVisible=true|mPanelExpanded=true|mIsPanelExpanded=true/i.test(window)) {
      await this.client.shell(["input", "keyevent", String(KEYCODES.back)]).catch(() => undefined)
    }
  }

  private async crashLines(): Promise<string[]> {
    try {
      const out = await this.client.shell(["logcat", "-b", "crash", "-d", "-v", "threadtime"], 15_000)
      return out.split("\n").filter(line => classifyAndroidLogLine(line) !== null)
    } catch {
      return []
    }
  }

  /** New crash-buffer lines for the target package, split into crashes vs ANRs. */
  private async newSignals(): Promise<{ crashes: string[]; anrs: string[] }> {
    return this.signalsFrom((await this.crashLines()).join("\n"))
  }

  private signalsFrom(log: string): { crashes: string[]; anrs: string[] } {
    const crashes: string[] = []
    const anrs: string[] = []
    for (const line of log.split("\n")) {
      if (classifyAndroidLogLine(line) === null) continue
      if (this.seenCrashLines.has(line)) continue
      this.seenCrashLines.add(line)
      if (!line.includes(this.target.packageName)) continue
      const kind = classifyAndroidLogLine(line)
      const trimmed = line.trim()
      if (kind === "anr") anrs.push(trimmed)
      else if (kind === "crash") crashes.push(trimmed)
    }
    return { crashes, anrs }
  }

  async perform(action: Action): Promise<ActionResult> {
    const nodes = this.snapshots.check(action)
    if (!Array.isArray(nodes)) return nodes
    const [node, other] = nodes
    if (node && !node.enabled && ["tap", "doubleTap", "longPress", "typeText"].includes(action.type)) {
      return fail("element_disabled", `element ${node.id} is disabled`)
    }
    const started = Date.now()
    const shell = (args: (string | number)[]) => this.client.shell(args.map(String))
    try {
      switch (action.type) {
        case "tap": {
          const { x, y } = this.pointOf(node!)
          await shell(["input", "tap", x, y])
          break
        }
        case "doubleTap": {
          const { x, y } = this.pointOf(node!)
          await shell(["input", "tap", x, y])
          await shell(["input", "tap", x, y])
          break
        }
        case "longPress": {
          const { x, y } = this.pointOf(node!)
          await shell(["input", "swipe", x, y, x, y, action.durationMs])
          break
        }
        case "typeText": {
          const { x, y } = this.pointOf(node!)
          await shell(["input", "tap", x, y])
          if (action.clear) await this.clearField(node!)
          if (!/^[\x20-\x7e]*$/.test(action.text)) return fail("unsupported", "adb `input text` only supports printable ASCII")
          if (action.text) await this.typeAscii(action.text)
          if (action.submit) await shell(["input", "keyevent", KEYCODES.enter!])
          break
        }
        case "clearText": {
          const { x, y } = this.pointOf(node!)
          await shell(["input", "tap", x, y])
          await this.clearField(node!)
          break
        }
        case "selectOption": {
          const { x, y } = this.pointOf(node!)
          await shell(["input", "tap", x, y])
          await sleep(600)
          const dump = await this.dumpHierarchy()
          const option = flatten(dump.root).find(candidate => (candidate.name ?? "").toLowerCase() === action.option.toLowerCase())
          if (!option?.bounds) return fail("element_not_found", `option "${action.option}" not shown`)
          const point = centerOf(option.bounds)
          await shell(["input", "tap", point.x, point.y])
          break
        }
        case "scroll":
        case "swipe": {
          const area = action.target ? node?.bounds : this.fullScreen()
          if (!area) return fail("element_not_found", "no area to scroll")
          const amount = action.type === "scroll" ? action.amount : 0.6
          // Scrolling "down" reveals content below: the finger moves up.
          const finger = action.type === "scroll" ? ({ down: "up", up: "down", left: "right", right: "left" } as const)[action.direction] : action.direction
          const [x1, y1, x2, y2] = swipeLine(area, finger, amount)
          await shell(["input", "swipe", x1, y1, x2, y2, 350])
          break
        }
        case "drag": {
          const from = this.pointOf(node!)
          const to = this.pointOf(other!)
          await shell(["input", "swipe", from.x, from.y, to.x, to.y, 1200])
          break
        }
        case "pressKey": {
          const count = Math.max(1, Math.min(50, action.repeat ?? 1))
          const code = KEYCODES[action.key.toLowerCase()]
          for (let i = 0; i < count; i++) {
            if (code !== undefined) await shell(["input", "keyevent", code])
            else if (/^KEYCODE_\w+$/.test(action.key)) await shell(["input", "keyevent", action.key])
            else await shell(["input", "text", action.key])
          }
          break
        }
        case "back":
          await shell(["input", "keyevent", KEYCODES.back!])
          break
        case "hideKeyboard":
          await shell(["input", "keyevent", KEYCODES.escape!])
          break
        case "openDeepLink":
          await shell(["am", "start", "-W", "-a", "android.intent.action.VIEW", "-d", action.url, this.target.packageName])
          break
        case "launchApp":
          // --user current: phones with a second profile (work/private space) reject user-less pm calls.
          if (action.reset) await shell(["pm", "clear", "--user", "current", this.target.packageName])
          // Cold-start even without data wipe. Single-activity apps that swap View
          // visibility (fixture) resume on the last screen after a soft
          // `am start`, so nav targets from the hub are missing unless we force-stop.
          else await shell(["am", "force-stop", this.target.packageName])
          await this.collapseShade()
          {
            // System Settings: OEM skins (TECNO/HiOS) remap the launcher activity; the
            // platform SETTINGS action still lands on the real homepage.
            if (this.target.packageName === "com.android.settings" && !this.target.activity) {
              await shell(["am", "start", "-W", "-a", "android.settings.SETTINGS"])
            } else {
              const component = await this.launchComponent()
              if (component) await shell(["am", "start", "-W", "-n", component])
              // Last resort; monkey can hang or refuse on newer Android, so keep it short.
              else await this.client.shell(["monkey", "-p", this.target.packageName, "-c", "android.intent.category.LAUNCHER", "1"], 20_000)
            }
          }
          await this.waitForForeground()
          await this.collapseShade()
          break
        case "terminateApp":
          await shell(["am", "force-stop", this.target.packageName])
          break
        case "wait":
          await sleep(action.ms)
          break
        case "waitFor": {
          if (action.urlContains || action.loadState) {
            return fail("unsupported", "waitFor urlContains/loadState are web-only on Android")
          }
          if (!action.text && !action.target) {
            return fail("driver_error", "waitFor requires text or target on Android")
          }
          // Snapshot element ids are dump-local; re-match by stable identity across polls.
          const anchor = action.target ? node : undefined
          const timeoutMs = action.timeoutMs ?? 10_000
          const deadline = Date.now() + timeoutMs
          const needle = (action.text ?? "").trim().toLowerCase()
          const wantHidden = action.state === "hidden" || action.state === "detached"
          let lastDetail = "condition not met"
          while (Date.now() < deadline) {
            const dump = await this.dumpHierarchy()
            this.lastRoot = dump.root
            if (anchor) {
              const match = flatten(dump.root).find(candidate => sameAndroidIdentity(candidate, anchor))
              const visible = Boolean(match?.bounds && (match.bounds.width > 0 || match.bounds.height > 0))
              if (wantHidden ? !visible : visible) {
                return { ...ok(`waitFor target ${action.target!.elementId}`), durationMs: Date.now() - started }
              }
              lastDetail = wantHidden ? "target still visible" : "target not visible"
            } else if (needle) {
              const hit = flatten(dump.root).some(n => {
                const hay = [n.name, n.text, n.value, n.placeholder].filter(Boolean).join(" ").toLowerCase()
                return hay.includes(needle)
              })
              if (wantHidden ? !hit : hit) {
                return { ...ok(`waitFor text ${JSON.stringify(action.text)}`), durationMs: Date.now() - started }
              }
              lastDetail = wantHidden ? "text still present" : "text not found"
            }
            await sleep(350)
          }
          return fail("timeout", `waitFor timed out after ${timeoutMs}ms (${lastDetail})`)
        }
        case "tapPoint":
          await shell(["input", "tap", Math.round(action.x), Math.round(action.y)])
          break
        case "navigate":
          return fail("unsupported", "navigate is web-only; use openDeepLink on Android")
        case "dismissOverlay": {
          const closed = await this.dismissDialog()
          return { ...ok(closed ? `closed overlay via ${closed}` : "no overlay to close"), durationMs: Date.now() - started }
        }
        case "hover":
        case "uploadFile":
        case "handleNextDialog":
        case "goForward":
        case "reload":
        case "openTab":
        case "closeTab":
        case "switchTab":
        case "mockRoute":
        case "unmockRoute":
        case "clearStorage":
          return fail("unsupported", `${action.type} is not available through adb`)
        default:
          return fail("unsupported", `${(action as Action).type} is not implemented on android`)
      }
    } catch (error) {
      const message = String(error instanceof Error ? error.message : error).slice(0, 500)
      const kind = error instanceof AdbError ? error.kind : classifyAdbError(message)
      // Map environment/driver failures to ActionFailureKind without pretending they are app bugs.
      if (kind === "unsupported_action") return fail("unsupported", message)
      return fail("driver_error", `[${kind}] ${message}`)
    } finally {
      this.snapshots.invalidate()
    }
    // Short on purpose: `uiautomator dump` itself waits until the screen has been quiet.
    await sleep(action.type === "wait" ? 0 : this.options.settleMs ?? (action.type === "launchApp" ? 2_000 : 200))
    return { ...ok(action.type), durationMs: Date.now() - started }
  }

  /** The activity to start: the configured one, else the app's launcher activity (resolved once). */
  private async launchComponent(): Promise<string | undefined> {
    if (this.target.activity) return this.target.activity.includes("/") ? this.target.activity : `${this.target.packageName}/${this.target.activity}`
    if (this.launcher === undefined) {
      const out = await this.client.shell(["cmd", "package", "resolve-activity", "--brief", "--user", "current", "-a", "android.intent.action.MAIN", "-c", "android.intent.category.LAUNCHER", this.target.packageName], 20_000).catch(() => "")
      const line = out.trim().split("\n").pop()?.trim() ?? ""
      this.launcher = line.startsWith(`${this.target.packageName}/`) ? line : null
    }
    return this.launcher ?? undefined
  }

  /**
   * Closes a dialog or bottom sheet by its dismissive button. Acts only when the
   * screen is a dialog (standard AlertDialog / bottom-sheet ids) and only taps
   * Close/Dismiss/Not now/No thanks/Skip — never OK, Accept or upsell buttons,
   * and never Back (which could leave the app). Returns what it tapped.
   */
  private async dismissDialog(): Promise<string | undefined> {
    const root = (await this.dumpHierarchy()).root
    const button = findDialogDismissButton(root)
    if (!button?.bounds) return undefined
    const { x, y } = centerOf(button.bounds)
    await this.client.shell(["input", "tap", String(x), String(y)])
    return button.name ?? button.text
  }

  private async clearField(node: UiNode): Promise<void> {
    // Prefer a generous delete budget: Material/EditText nodes often expose the
    // hint as value while the real editable buffer is longer (or vice versa).
    // Under-deleting left residual digits that broke arithmetic assertions.
    const visible = `${node.value ?? ""}${node.text ?? ""}`
    const length = Math.max(visible.length, 16) + 16
    await this.client.shell(["input", "keyevent", "KEYCODE_MOVE_END"])
    // Several keycodes in one call keep this to a single round trip.
    await this.client.shell(["input", "keyevent", ...Array.from({ length }, () => "67")])
  }

  /**
   * Type printable ASCII reliably on OEM shells where `adb shell input text 10`
   * drops trailing zeros. Digits go through KEYCODE_0..9; other chars use input text.
   */
  private async typeAscii(text: string): Promise<void> {
    const shell = (args: string[]) => this.client.shell(args)
    for (const part of text.match(/\d+|\D+/g) ?? []) {
      // Several keycodes in one call: one round trip per run of digits, not per digit.
      if (/^\d/.test(part)) await shell(["input", "keyevent", ...Array.from(part, digit => String(7 + Number(digit)))])
      else await shell(["input", "text", part.replace(/%/g, "\\%").replace(/ /g, "%s")])
    }
  }

  private pointOf(node: UiNode): { x: number; y: number } {
    if (!node.bounds) throw new Error(`element ${node.id} has no bounds`)
    return centerOf(node.bounds)
  }

  private fullScreen(): Bounds {
    const root = this.lastRoot ? flatten(this.lastRoot).find(node => node.bounds && node.bounds.width > 0)?.bounds : undefined
    const width = this.screen?.width ?? root?.width ?? 720
    const height = this.screen?.height ?? root?.height ?? 1280
    return { x: 0, y: 0, width, height }
  }
}

/** Classify a logcat crash-buffer line as a crash, ANR, or unrelated. */
export function classifyAndroidLogLine(line: string): "crash" | "anr" | null {
  if (/ANR in/i.test(line)) return "anr"
  if (/FATAL EXCEPTION|Process: /.test(line)) return "crash"
  return null
}

/** Split package-scoped crash-buffer lines into crashes and ANRs (for unit tests). */
export function partitionAndroidSignals(lines: string[], packageName: string): { crashes: string[]; anrs: string[] } {
  const crashes: string[] = []
  const anrs: string[] = []
  for (const line of lines) {
    if (!line.includes(packageName)) continue
    const kind = classifyAndroidLogLine(line)
    const trimmed = line.trim()
    if (kind === "anr") anrs.push(trimmed)
    else if (kind === "crash") crashes.push(trimmed)
  }
  return { crashes, anrs }
}

/** How long uiautomator stands in before the reader is tried again. */
const READER_RETRY_MS = 30_000

const LOOK_MARKER = "==UTA-STATE=="

const SHADE_OPEN = "mExpandedVisible=true|mPanelExpanded=true|mIsPanelExpanded=true"
const NEEDS_PREPARING = new RegExp(`mWakefulness=(Asleep|Dozing|Dreaming)|${SHADE_OPEN}`)

const STATE_SCRIPT = [
  // Side by side: each query waits on a system service, and each grep writes its lines at once.
  "dumpsys power | grep mWakefulness= &",
  `dumpsys window | grep -E 'isStatusBarKeyguard=|mShowingLockscreen=|isKeyguardShowing=|showing=|mIsShowing=|ccluded=|${SHADE_OPEN}' &`,
  "dumpsys activity activities | grep ResumedActivity &",
  "wait",
  "logcat -b crash -d -v threadtime | grep -E 'FATAL EXCEPTION|Process: |ANR in'",
].join("\n")

/**
 * Everything one observation needs, in a single device shell call: wake the screen if its timeout
 * passed, close an open shade, dump the tree, then the state lines the parsers below read.
 */
const LOOK_SCRIPT = [
  "case \"$(dumpsys power | grep mWakefulness=)\" in *Asleep*|*Dozing*|*Dreaming*) input keyevent KEYCODE_WAKEUP; sleep 0.6;; esac",
  "cmd statusbar collapse >/dev/null 2>&1",
  "dumpsys window windows | grep -qE '" + SHADE_OPEN + "' && input keyevent 4",
  "uiautomator dump /dev/tty",
  `echo; echo ${LOOK_MARKER}`,
  STATE_SCRIPT,
].join("\n")

/** Why the agent cannot act on the device, from `dumpsys power` and `dumpsys window`. */
function blockerFrom(power: string, window: string): string | undefined {
  if (/mWakefulness=(Asleep|Dozing)/.test(power)) return "device screen is off"
  if (/mWakefulness=Dreaming/.test(power)) return "device is showing its screensaver"
  // Only a showing keyguard is a lock; mDreamingLockscreen just means one would follow a screensaver.
  // Android ≤ 9 prints isStatusBarKeyguard / mShowingLockscreen; Android 10+ prints isKeyguardShowing
  // and the KeyguardServiceDelegate's "showing=" / "mIsShowing=".
  return keyguardShowing(window) ? "device is locked" : undefined
}

/** Is the lock screen showing (and not occluded by an app allowed over it), from `dumpsys window`? */
export function keyguardShowing(window: string): boolean {
  const showing = /isStatusBarKeyguard=true|mShowingLockscreen=true|isKeyguardShowing=true|^\s*showing=true|mIsShowing=true/m.test(window)
  return showing && !/mKeyguardOccluded=true|^\s*occluded=true/m.test(window)
}

/** The dismissive button of a dialog/bottom sheet on screen, or undefined when there is no dialog. */
export function findDialogDismissButton(root: UiNode): UiNode | undefined {
  const nodes = flatten(root)
  const isDialog = nodes.some(node => /:id\/(parentPanel|customPanel|buttonPanel|alertTitle|design_bottom_sheet|bottom_sheet\w*|dialog\w*)$/.test(node.testId ?? ""))
  if (!isDialog) return undefined
  const dismissive = /^(close|dismiss|not now|no,? thanks|skip|maybe later|later|cancel)$/i
  return nodes.find(node => node.enabled && node.bounds && (node.clickable || node.role === "button") && dismissive.test((node.name ?? node.text ?? "").trim()))
}

function swipeLine(area: Bounds, finger: "up" | "down" | "left" | "right", amount: number): [number, number, number, number] {
  const cx = Math.round(area.x + area.width / 2)
  const cy = Math.round(area.y + area.height / 2)
  const dy = Math.round((area.height * amount) / 2)
  const dx = Math.round((area.width * amount) / 2)
  switch (finger) {
    case "up": return [cx, cy + dy, cx, cy - dy]
    case "down": return [cx, cy - dy, cx, cy + dy]
    case "left": return [cx + dx, cy, cx - dx, cy]
    case "right": return [cx - dx, cy, cx + dx, cy]
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms))
}

/** Match a node across UiAutomator dumps (ids change every dump). */
export function sameAndroidIdentity(a: UiNode, b: UiNode): boolean {
  if (a.testId && b.testId && a.testId === b.testId) return true
  if (a.resourceId && b.resourceId && a.resourceId === b.resourceId) return true
  const labelA = [a.name, a.text].filter(Boolean).join(" ").trim().toLowerCase()
  const labelB = [b.name, b.text].filter(Boolean).join(" ").trim().toLowerCase()
  if (labelA && labelA === labelB && a.role === b.role) return true
  return false
}

/** Parses orientation ("portrait" | "landscape") from dumpsys window/display output or wm size. */
export function parseOrientation(windowOrDisplay: string, wmSize?: string): "portrait" | "landscape" {
  const rotationMatch = windowOrDisplay.match(/mCurrentRotation=(ROTATION_\d+|\d+)/) ||
    windowOrDisplay.match(/SurfaceOrientation:\s*(\d+)/) ||
    windowOrDisplay.match(/init=(\d+)x(\d+)\s+(?:\d+dpi\s+)?cur=(\d+)x(\d+)/)
  if (rotationMatch) {
    const rot = rotationMatch[1]
    if (rot === "1" || rot === "3" || rot === "ROTATION_90" || rot === "ROTATION_270") {
      return "landscape"
    }
    if (rot === "0" || rot === "2" || rot === "ROTATION_0" || rot === "ROTATION_180") {
      return "portrait"
    }
    if (rotationMatch[3] && rotationMatch[4]) {
      const curW = parseInt(rotationMatch[3], 10)
      const curH = parseInt(rotationMatch[4], 10)
      return curW > curH ? "landscape" : "portrait"
    }
  }
  if (wmSize) {
    const match = wmSize.match(/(\d+)x(\d+)/)
    if (match && match[1] && match[2]) {
      const w = parseInt(match[1], 10)
      const h = parseInt(match[2], 10)
      return w > h ? "landscape" : "portrait"
    }
  }
  return "portrait"
}

/** Returns true if power wakefulness indicates display is awake and active. */
export function isWakefulnessAwake(powerDump: string): boolean {
  if (/mWakefulness=(Asleep|Dozing|Dreaming)/.test(powerDump)) return false
  if (/mWakefulness=Awake/.test(powerDump)) return true
  if (/Display Power: state=ON/.test(powerDump)) return true
  return true
}
