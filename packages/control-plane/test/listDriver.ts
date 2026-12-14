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

/**
 * Scripted paginated list: `pageSize` items per "Load More", each with a
 * "View More" button that opens a detail dialog with a Close button.
 * `noticeAfterObservations` makes a covering notice appear late (like a site banner).
 */
export class ListDriver implements DeviceDriver {
  readonly platform = "web" as const
  loaded: number
  open?: number
  notice = false
  observations = 0
  readonly performed: Action[] = []
  private readonly snapshots = new SnapshotCache()

  constructor(
    private readonly total: number,
    private readonly pageSize: number,
    private readonly options: { noticeAfterObservations?: number; brokenItem?: number } = {},
  ) {
    this.loaded = Math.min(pageSize, total)
  }

  capabilities(): CapabilityMatrix {
    const actions = Object.fromEntries(ACTION_TYPES.map(type => [type, "LIVE_VERIFIED" as CapabilityStatus])) as CapabilityMatrix["actions"]
    return { platform: "web", driver: "list-fake", actions, observe: "LIVE_VERIFIED", screenshot: "LIVE_VERIFIED", logs: "LIVE_VERIFIED" }
  }

  async start(): Promise<void> { }
  async stop(): Promise<ArtifactRef[]> { return [] }
  async screenshot(): Promise<Buffer> { return Buffer.from("") }
  async appState(): Promise<AppState> { return { appId: "list", foreground: true, location: "fake://offers" } }

  private tree(): UiNode {
    let n = 0
    const node = (role: string, name: string, children: UiNode[] = [], clickable = false): UiNode =>
      ({ id: `n${++n}`, role, name, enabled: true, clickable, bounds: { x: 0, y: n * 30, width: 300, height: 30 }, children })
    const cards = Array.from({ length: this.loaded }, (_, i) =>
      node("listitem", "", [node("heading", `Offer ${i + 1}`), node("text", `Valid Until 2026-12-${String(i + 1).padStart(2, "0")}`), node("button", "View More", [], true)]))
    const children: UiNode[] = [node("heading", "Card Promotions"), node("list", "", cards)]
    if (this.loaded < this.total) children.push(node("button", "Load More", [], true))
    if (this.open !== undefined) {
      const broken = this.open + 1 === this.options.brokenItem
      children.push(node("dialog", "", [
        node("heading", `Offer ${this.open + 1}`),
        ...(broken ? [] : [node("text", "Merchant:"), node("text", `Shop ${this.open + 1}`), node("text", "Period:"), node("text", "31st December 2026")]),
        node("button", "Close", [], true),
      ]))
    }
    if (this.notice) children.push(node("dialog", "", [node("heading", "Special notice"), node("button", "Close popup", [], true)]))
    return { id: "root", role: "document", enabled: true, children }
  }

  async observe(): Promise<Observation> {
    this.observations++
    if (this.options.noticeAfterObservations && this.observations === this.options.noticeAfterObservations) this.notice = true
    let root = this.tree()
    // A covering notice hides everything else, like aria-hidden backgrounds on real sites.
    if (this.notice) root = { ...root, children: root.children.filter(child => child.role === "dialog" && child.children[0]?.name === "Special notice") }
    const snapshotId = this.snapshots.remember(root)
    return { snapshotId, platform: "web", capturedAt: new Date().toISOString(), app: await this.appState(), root, signature: screenSignature(root), nodeCount: 40, truncated: false, signals: emptySignals() }
  }

  async perform(action: Action): Promise<ActionResult> {
    const nodes = this.snapshots.check(action)
    if (!Array.isArray(nodes)) return nodes
    this.performed.push(action)
    this.snapshots.invalidate()
    if (action.type === "dismissOverlay") {
      if (this.notice) { this.notice = false; return ok("closed overlay via Close popup") }
      if (this.open !== undefined) { this.open = undefined; return ok("closed overlay via Close") }
      return ok(action.escape ? "no close control found; pressed Escape" : "no overlay to close")
    }
    if (action.type !== "tap") return ok()
    const name = nodes[0]!.name
    if (name === "Load More") this.loaded = Math.min(this.total, this.loaded + this.pageSize)
    else if (name === "View More") {
      // Which card: count View More buttons before this one in the current tree.
      const ids: string[] = []
      const walk = (n: UiNode) => { if (n.name === "View More") ids.push(n.id); n.children.forEach(walk) }
      walk(this.tree())
      this.open = ids.indexOf(nodes[0]!.id)
    } else if (name === "Close" || name === "Close popup") return this.perform({ type: "dismissOverlay", escape: false })
    else return fail("element_not_found", `nothing happens for ${name}`)
    return ok()
  }
}
