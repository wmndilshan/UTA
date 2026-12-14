import {
  ACTION_TYPES,
  emptySignals,
  fail,
  ok,
  screenSignature,
  SnapshotCache,
  type Action,
  type ActionResult,
  type AppState,
  type ArtifactRef,
  type CapabilityMatrix,
  type CapabilityStatus,
  type DeviceDriver,
  type Observation,
  type UiNode,
} from "@uta/core"

type Screen = { title: string; buttons: string[]; fields?: string[]; text?: string[] }

/**
 * Scripted in-memory app: screens with buttons; tapping a button named in
 * `transitions` moves to another screen. Lets graph routes be tested without a device.
 */
export class FakeDriver implements DeviceDriver {
  readonly platform = "web" as const
  readonly performed: Action[] = []
  readonly startScreen: string
  screen: string
  values: Record<string, string> = {}
  /** Simulates a locked device. */
  blocker?: string
  private readonly snapshots = new SnapshotCache()

  constructor(
    private readonly screens: Record<string, Screen>,
    private readonly transitions: Record<string, string>,
    start: string,
  ) {
    this.startScreen = start
    this.screen = start
  }

  capabilities(): CapabilityMatrix {
    const actions = Object.fromEntries(ACTION_TYPES.map(type => [type, "LIVE_VERIFIED" as CapabilityStatus])) as CapabilityMatrix["actions"]
    actions.openDeepLink = "NOT_SUPPORTED"
    return { platform: "web", driver: "fake", actions, observe: "LIVE_VERIFIED", screenshot: "LIVE_VERIFIED", logs: "LIVE_VERIFIED" }
  }

  async start(): Promise<void> {}
  async stop(): Promise<ArtifactRef[]> { return [] }
  async screenshot(): Promise<Buffer> { return Buffer.from("") }
  async appState(): Promise<AppState> {
    return { appId: "fake", foreground: !this.blocker, location: `fake://${this.screen}`, ...(this.blocker ? { blocker: this.blocker } : {}) }
  }

  private tree(): UiNode {
    const screen = this.screens[this.screen]!
    let n = 0
    const box = () => ({ x: 0, y: n * 40, width: 320, height: 40 })
    const children: UiNode[] = [
      { id: `n${++n}`, role: "heading", name: screen.title, enabled: true, bounds: box(), children: [] },
      ...(screen.text ?? []).map(text => ({ id: `n${++n}`, role: "text", text, enabled: true, bounds: box(), children: [] })),
      ...(screen.fields ?? []).map(field => ({ id: `n${++n}`, role: "textbox", name: field, value: this.values[field], enabled: true, bounds: box(), children: [] })),
      ...screen.buttons.map(name => ({ id: `n${++n}`, role: "button", name, enabled: true, clickable: true, bounds: box(), children: [] })),
    ]
    return { id: "root", role: "document", enabled: true, children }
  }

  async observe(): Promise<Observation> {
    const root = this.tree()
    const snapshotId = this.snapshots.remember(root)
    return { snapshotId, platform: "web", capturedAt: new Date().toISOString(), app: await this.appState(), root, signature: screenSignature(root), nodeCount: root.children.length + 1, truncated: false, signals: emptySignals() }
  }

  async perform(action: Action): Promise<ActionResult> {
    const nodes = this.snapshots.check(action)
    if (!Array.isArray(nodes)) return nodes
    this.performed.push(action)
    this.snapshots.invalidate()
    const node = nodes[0]
    switch (action.type) {
      case "tap": {
        const next = this.transitions[`${this.screen}:${node!.name}`]
        if (next) this.screen = next
        return ok()
      }
      case "typeText":
        this.values[node!.name!] = action.text
        return ok()
      case "launchApp":
        this.screen = this.startScreen
        return ok()
      case "openDeepLink":
        return fail("unsupported", "no deep links")
      default:
        return ok()
    }
  }
}
