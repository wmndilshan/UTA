import { randomUUID } from "node:crypto"
import { rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  ACTION_TYPES,
  centerOf,
  emptySignals,
  fail,
  flatten,
  ok,
  screenSignature,
  SnapshotCache,
  UnsupportedCapabilityError,
  type Action,
  type ActionResult,
  type AppState,
  type AppTarget,
  type ArtifactRef,
  type CapabilityMatrix,
  type CapabilityStatus,
  type DeviceDriver,
  type Observation,
  type UiNode,
} from "@uta/core"
import { mapDescribeAll } from "./describeAll"
import type { IdbClient } from "./idbClient"
import { IDBRecovery } from "./idbRecovery"

type IosTarget = Extract<AppTarget, { platform: "ios" }> & { udid?: string; appPath?: string }

type WaitForAction = Extract<Action, { type: "waitFor" }>

/** Actions the idb driver carries out; every other action is reported NOT_SUPPORTED. */
const IMPLEMENTED_ACTIONS = new Set<Action["type"]>([
  "tap", "doubleTap", "longPress", "typeText", "clearText", "swipe", "scroll",
  "pressKey", "wait", "waitFor", "openDeepLink", "launchApp", "terminateApp", "tapPoint",
])

/** HID usage codes for `idb ui key-sequence`; a single printable character goes through `ui text`. */
const HID_KEY_CODES: Record<string, number> = {
  enter: 40, return: 40, escape: 41, esc: 41, delete: 42, backspace: 42,
  tab: 43, space: 44, right: 79, arrowright: 79, left: 80, arrowleft: 80,
  down: 81, arrowdown: 81, up: 82, arrowup: 82,
}

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

/** Snapshot ids are per-read, so the same control is re-recognised by what it is. */
function sameIdentity(a: UiNode, b: UiNode): boolean {
  return a.role === b.role && a.name === b.name && a.testId === b.testId && a.nativeClass === b.nativeClass
}

/**
 * iOS IDB device driver implementation.
 * When an IdbClient is injected (e.g. CliIdbClient or MockIdbClient), executes live/mock
 * simulator commands across observe, tap, type, swipe, screenshot, and lifecycle.
 * In the absence of an idb client on non-macOS systems, fails closed safely.
 */
export class IdbDriver implements DeviceDriver {
  readonly platform = "ios" as const
  private readonly snapshots = new SnapshotCache()
  private readonly udid: string

  constructor(
    private readonly target: IosTarget,
    private readonly client?: IdbClient,
    options: { udid?: string } = {}
  ) {
    this.udid = options.udid ?? target.udid ?? "booted"
  }

  capabilities(): CapabilityMatrix {
    const status: CapabilityStatus = this.client ? "IMPLEMENTED" : "FAIL_CLOSED"
    const actions = Object.fromEntries(
      ACTION_TYPES.map(type => [type, IMPLEMENTED_ACTIONS.has(type) ? status : "NOT_SUPPORTED"])
    ) as CapabilityMatrix["actions"]

    return {
      platform: "ios",
      driver: this.client ? "idb" : "idb (fail-closed)",
      actions,
      observe: status,
      screenshot: status,
      // Observations always carry empty signals: idb gives this driver no crash/log feed.
      logs: "NOT_SUPPORTED",
    }
  }

  async start(): Promise<void> {
    if (!this.client) {
      throw new UnsupportedCapabilityError(
        "ios",
        `idb session for ${this.target.bundleId} (needs macOS with facebook idb on PATH)`,
        "FAIL_CLOSED",
      )
    }
    IDBRecovery.clearStaleLock()
    await this.client.connect(this.udid)
    await this.client.launch(this.udid, this.target.bundleId)
  }

  async stop(): Promise<ArtifactRef[]> {
    if (this.client) {
      await this.client.terminate(this.udid, this.target.bundleId).catch(() => undefined)
    }
    this.snapshots.invalidate()
    return []
  }

  async observe(): Promise<Observation> {
    if (!this.client) {
      throw new UnsupportedCapabilityError("ios", "observe", "FAIL_CLOSED")
    }
    const elements = await this.client.describeAll(this.udid)
    const { root, nodeCount } = mapDescribeAll(elements)
    const snapshotId = this.snapshots.remember(root)
    return {
      platform: "ios",
      snapshotId,
      capturedAt: new Date().toISOString(),
      signature: screenSignature(root),
      nodeCount,
      truncated: false,
      root,
      app: await this.appState(),
      signals: emptySignals(),
    }
  }

  async perform(action: Action): Promise<ActionResult> {
    const client = this.client
    if (!client) {
      return fail("unsupported", `${action.type} is FAIL_CLOSED on ios: needs macOS with facebook idb on PATH`)
    }
    const nodes = this.snapshots.check(action)
    if (!Array.isArray(nodes)) return nodes
    const node = nodes[0]
    const bounds = node?.bounds

    switch (action.type) {
      case "tap": {
        if (!bounds) return fail("element_not_found", "element has no bounds")
        const center = centerOf(bounds)
        await client.tap(this.udid, center.x, center.y)
        return ok("tap")
      }
      case "doubleTap": {
        if (!bounds) return fail("element_not_found", "element has no bounds")
        const center = centerOf(bounds)
        await client.tap(this.udid, center.x, center.y)
        await client.tap(this.udid, center.x, center.y)
        return ok("doubleTap")
      }
      case "longPress": {
        if (!bounds) return fail("element_not_found", "element has no bounds")
        const center = centerOf(bounds)
        await client.tap(this.udid, center.x, center.y, (action.durationMs ?? 800) / 1000)
        return ok("longPress")
      }
      case "typeText": {
        if (bounds) {
          const center = centerOf(bounds)
          await client.tap(this.udid, center.x, center.y)
        }
        if (action.clear && node?.value?.length) {
          await client.keySequence(this.udid, Array(node.value.length).fill(42))
        }
        await client.text(this.udid, action.text)
        return ok("typeText")
      }
      case "clearText": {
        if (bounds) {
          const center = centerOf(bounds)
          await client.tap(this.udid, center.x, center.y)
        }
        const len = node?.value?.length ?? 50
        await client.keySequence(this.udid, Array(len).fill(42))
        return ok("clearText")
      }
      case "swipe":
      case "scroll": {
        const from = bounds ? centerOf(bounds) : { x: 200, y: 400 }
        const dy = action.direction === "down" ? -250 : action.direction === "up" ? 250 : 0
        const dx = action.direction === "right" ? -200 : action.direction === "left" ? 200 : 0
        await client.swipe(this.udid, from, { x: from.x + dx, y: from.y + dy })
        return ok(action.type)
      }
      case "pressKey": {
        const code = HID_KEY_CODES[action.key.toLowerCase()]
        // A named key idb cannot send is refused, never typed into the focused field as text.
        if (code === undefined && action.key.length !== 1) {
          return fail("unsupported", `pressKey ${JSON.stringify(action.key)} is not available on ios`)
        }
        const count = Math.max(1, Math.min(50, action.repeat ?? 1))
        for (let i = 0; i < count; i++) {
          if (code !== undefined) await client.keySequence(this.udid, [code])
          else await client.text(this.udid, action.key)
        }
        return ok("pressKey")
      }
      case "wait": {
        await sleep(action.ms)
        return ok("wait")
      }
      case "waitFor": {
        if (action.urlContains || action.loadState) {
          return fail("unsupported", "waitFor urlContains/loadState are web-only on ios")
        }
        return this.waitFor(action, node)
      }
      case "openDeepLink": {
        if (!client.openUrl) return fail("unsupported", "openDeepLink needs an idb client with openUrl")
        await client.openUrl(this.udid, action.url)
        return ok("openDeepLink")
      }
      case "launchApp": {
        // Wiping app data means uninstall + reinstall on iOS; say so rather than pretend.
        if (action.reset) return fail("unsupported", "launchApp reset (wiping app data) is not available on ios")
        // Cold start: a resumed app keeps its last screen, so hub navigation targets go missing.
        await client.terminate(this.udid, this.target.bundleId).catch(() => undefined)
        await client.launch(this.udid, this.target.bundleId)
        return ok("launchApp")
      }
      case "terminateApp": {
        await client.terminate(this.udid, this.target.bundleId)
        return ok("terminateApp")
      }
      case "tapPoint": {
        await client.tap(this.udid, action.x, action.y)
        return ok("tapPoint")
      }
      default:
        return fail("unsupported", `${action.type} is not supported on ios`)
    }
  }

  /**
   * Polls the accessibility tree until `text` or the `target` element reaches the wanted
   * state. The latest snapshot is left untouched: callers hold element refs into it.
   */
  private async waitFor(action: WaitForAction, anchor?: UiNode): Promise<ActionResult> {
    if (!action.text && !action.target) return fail("driver_error", "waitFor requires text or target on ios")
    const timeoutMs = action.timeoutMs ?? 10_000
    const deadline = Date.now() + timeoutMs
    const needle = (action.text ?? "").trim().toLowerCase()
    const wantHidden = action.state === "hidden" || action.state === "detached"
    let lastDetail = "condition not met"
    while (Date.now() < deadline) {
      const { root } = mapDescribeAll(await this.client!.describeAll(this.udid))
      if (anchor) {
        const visible = flatten(root).some(n => sameIdentity(n, anchor) && hasBounds(n))
        if (wantHidden ? !visible : visible) return ok(`waitFor target ${action.target!.elementId}`)
        lastDetail = wantHidden ? "target still visible" : "target not visible"
      } else {
        const hit = flatten(root).some(n => [n.name, n.text, n.value].filter(Boolean).join(" ").toLowerCase().includes(needle))
        if (wantHidden ? !hit : hit) return ok(`waitFor text ${JSON.stringify(action.text)}`)
        lastDetail = wantHidden ? "text still present" : "text not found"
      }
      await sleep(350)
    }
    return fail("timeout", `waitFor timed out after ${timeoutMs}ms (${lastDetail})`)
  }

  async screenshot(): Promise<Buffer> {
    if (!this.client) {
      throw new UnsupportedCapabilityError("ios", "screenshot", "FAIL_CLOSED")
    }
    // One path per call: parallel sessions must never read each other's frame.
    const outputPath = join(tmpdir(), `uta-ios-${randomUUID()}.png`)
    try {
      return await this.client.screenshot(this.udid, outputPath)
    } finally {
      rmSync(outputPath, { force: true })
    }
  }

  async appState(): Promise<AppState> {
    if (!this.client) {
      throw new UnsupportedCapabilityError("ios", "appState", "FAIL_CLOSED")
    }
    const apps = await this.client.listApps(this.udid).catch(() => [])
    const app = apps.find(a => a.bundle_id === this.target.bundleId)
    return {
      appId: this.target.bundleId,
      foreground: app?.process_state === "Running" || Boolean(app),
      location: this.target.bundleId,
    }
  }
}

function hasBounds(node: UiNode): boolean {
  return Boolean(node.bounds && (node.bounds.width > 0 || node.bounds.height > 0))
}
