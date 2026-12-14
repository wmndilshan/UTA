import {
  ACTION_TYPES,
  centerOf,
  emptySignals,
  fail,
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
} from "@uta/core"
import { mapDescribeAll } from "./describeAll"
import type { IdbClient } from "./idbClient"
import { IDBRecovery } from "./idbRecovery"

type IosTarget = Extract<AppTarget, { platform: "ios" }> & { udid?: string; appPath?: string }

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
    const isReady = Boolean(this.client)
    const status = isReady ? ("IMPLEMENTED" as CapabilityStatus) : ("FAIL_CLOSED" as CapabilityStatus)
    const actions = Object.fromEntries(
      ACTION_TYPES.map(type => [type, status])
    ) as CapabilityMatrix["actions"]

    for (const notSupported of [
      "navigate", "mockRoute", "unmockRoute", "switchTab", "openTab", "closeTab",
      "clearStorage", "goForward", "reload",
    ] as const) {
      actions[notSupported] = "NOT_SUPPORTED"
    }
    // waitFor is web+android; iOS keeps FAIL_CLOSED/IMPLEMENTED via the default matrix status above.

    return {
      platform: "ios",
      driver: this.client ? "idb" : "idb (fail-closed)",
      actions,
      observe: status,
      screenshot: status,
      logs: status,
    }
  }

  async start(): Promise<void> {
    if (!this.client) {
      throw new UnsupportedCapabilityError("ios", `idb session for ${this.target.bundleId}`, "FAIL_CLOSED")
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
    if (!this.client) {
      return fail("unsupported", `${action.type} is FAIL_CLOSED on ios: the idb driver is not implemented yet`)
    }
    const nodes = this.snapshots.check(action)
    if (!Array.isArray(nodes)) return nodes
    const node = nodes[0]
    const bounds = node?.bounds

    switch (action.type) {
      case "tap": {
        if (!bounds) return fail("element_not_found", "element has no bounds")
        const center = centerOf(bounds)
        await this.client.tap(this.udid, center.x, center.y)
        return ok("tap")
      }
      case "doubleTap": {
        if (!bounds) return fail("element_not_found", "element has no bounds")
        const center = centerOf(bounds)
        await this.client.tap(this.udid, center.x, center.y)
        await this.client.tap(this.udid, center.x, center.y)
        return ok("doubleTap")
      }
      case "longPress": {
        if (!bounds) return fail("element_not_found", "element has no bounds")
        const center = centerOf(bounds)
        await this.client.tap(this.udid, center.x, center.y, (action.durationMs ?? 800) / 1000)
        return ok("longPress")
      }
      case "typeText": {
        if (bounds) {
          const center = centerOf(bounds)
          await this.client.tap(this.udid, center.x, center.y)
        }
        if (action.clear && node?.value?.length) {
          await this.client.keySequence(this.udid, Array(node.value.length).fill(42))
        }
        await this.client.text(this.udid, action.text)
        return ok("typeText")
      }
      case "clearText": {
        if (bounds) {
          const center = centerOf(bounds)
          await this.client.tap(this.udid, center.x, center.y)
        }
        const len = node?.value?.length ?? 50
        await this.client.keySequence(this.udid, Array(len).fill(42))
        return ok("clearText")
      }
      case "swipe":
      case "scroll": {
        const from = bounds ? centerOf(bounds) : { x: 200, y: 400 }
        const dy = action.direction === "down" ? -250 : action.direction === "up" ? 250 : 0
        const dx = action.direction === "right" ? -200 : action.direction === "left" ? 200 : 0
        await this.client.swipe(this.udid, from, { x: from.x + dx, y: from.y + dy })
        return ok(action.type)
      }
      case "launchApp": {
        await this.client.launch(this.udid, this.target.bundleId)
        return ok("launchApp")
      }
      case "terminateApp": {
        await this.client.terminate(this.udid, this.target.bundleId)
        return ok("terminateApp")
      }
      case "tapPoint": {
        await this.client.tap(this.udid, action.x, action.y)
        return ok("tapPoint")
      }
      case "pressKey": {
        const count = Math.max(1, Math.min(50, action.repeat ?? 1))
        for (let i = 0; i < count; i++) {
          if (action.key.toLowerCase() === "enter") await this.client.keySequence(this.udid, [40])
          else if (action.key.toLowerCase() === "delete" || action.key.toLowerCase() === "backspace") await this.client.keySequence(this.udid, [42])
          else await this.client.text(this.udid, action.key)
        }
        return ok("pressKey")
      }
      case "wait": {
        await new Promise(r => setTimeout(r, action.ms))
        return ok("wait")
      }
      default:
        return fail("unsupported", `${action.type} is not implemented on ios`)
    }
  }

  async screenshot(): Promise<Buffer> {
    if (!this.client) {
      throw new UnsupportedCapabilityError("ios", "screenshot", "FAIL_CLOSED")
    }
    return this.client.screenshot(this.udid, "/tmp/uta_ios_shot.png")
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
