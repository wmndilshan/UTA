import { describe, expect, it } from "vitest"
import {
  ACTION_TYPES,
  discoverCollections,
  emptySignals,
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
import { collectionSites } from "../src/autonomy/collectionInventory"
import { enumerateCollection, mergeEnumeratedRecords, repeatsCollection, shouldEnumerate } from "../src/autonomy/collectionEnumeration"

class RecycledCards implements DeviceDriver {
  readonly platform = "android" as const
  top = 0
  private readonly snapshots = new SnapshotCache()
  constructor(private readonly titles: string[], private readonly window = 2) {}
  capabilities(): CapabilityMatrix {
    const actions = Object.fromEntries(ACTION_TYPES.map(type => [type, "LIVE_VERIFIED" as CapabilityStatus])) as CapabilityMatrix["actions"]
    return { platform: "android", driver: "recycled-cards", actions, observe: "LIVE_VERIFIED", screenshot: "LIVE_VERIFIED", logs: "LIVE_VERIFIED" }
  }
  async start(): Promise<void> {}
  async stop(): Promise<ArtifactRef[]> { return [] }
  async screenshot(): Promise<Buffer> { return Buffer.from("") }
  async appState(): Promise<AppState> { return { appId: "offers", foreground: true, location: "app://list" } }
  async observe(): Promise<Observation> {
    const cards: UiNode[] = this.titles.slice(this.top, this.top + this.window).map((title, i) => ({
      id: `c${this.top + i}`,
      role: "button",
      name: `${title}, 10% off`,
      clickable: true,
      enabled: true,
      bounds: { x: 0, y: i * 200, width: 700, height: 180 },
      children: [],
    }))
    const root: UiNode = { id: "root", role: "document", enabled: true, children: [{ id: "list", role: "scrollview", enabled: true, children: cards }] }
    const snapshotId = this.snapshots.remember(root)
    return { snapshotId, platform: "android", capturedAt: "", app: await this.appState(), root, signature: screenSignature(root), nodeCount: 8, truncated: false, signals: emptySignals() }
  }
  async perform(action: Action): Promise<ActionResult> {
    const nodes = this.snapshots.check(action)
    if (!Array.isArray(nodes)) return nodes
    this.snapshots.invalidate()
    if (action.type === "scroll") {
      this.top = action.direction === "down"
        ? Math.min(Math.max(0, this.titles.length - this.window), this.top + 1)
        : Math.max(0, this.top - 1)
    }
    if (action.type === "launchApp") this.top = 0
    return ok()
  }
}

describe("virtualized collection enumeration", () => {
  it("unions distinct records across recycled windows and does not count repeats", async () => {
    const titles = ["Alpha Cafe offer", "Beta Mart offer", "Gamma Deli offer", "Delta Shop offer", "Echo Kitchen offer"]
    const driver = new RecycledCards(titles)
    await driver.start()
    const observation = await driver.observe()
    const [site] = collectionSites([{ observation, path: [], scrolls: 0 }])
    expect(site).toBeDefined()
    expect(site!.collection.records).toHaveLength(2)
    const result = await enumerateCollection(driver, site!, { maxSteps: 12, maxRecords: 20, maxMs: 10_000, maxActions: 40 })
    expect(result.records.map(record => record.title).sort()).toEqual([...titles].sort())
    expect(result.duplicateSightings).toBeGreaterThan(0)
    expect(["ENUMERATION_COMPLETE", "ENUMERATION_PARTIAL", "END_NOT_OBSERVED"]).toContain(result.status)
    const merged = mergeEnumeratedRecords(site!, result)
    expect(merged.collection.records).toHaveLength(5)
    expect(new Set(merged.collection.records.map(record => record.recordKey)).size).toBe(5)
    expect(result.observations.length).toBe(result.windows)
    expect(merged.windowObservations?.length).toBe(result.windows)
  })

  it("stops at the step bound instead of scrolling forever", async () => {
    const titles = Array.from({ length: 40 }, (_, i) => `Offer number ${i + 1} title`)
    const driver = new RecycledCards(titles, 2)
    const observation = await driver.observe()
    const [site] = collectionSites([{ observation, path: [], scrolls: 0 }])
    const result = await enumerateCollection(driver, site!, { maxSteps: 3, maxRecords: 80, maxMs: 10_000, maxActions: 20 })
    expect(result.records.length).toBeLessThan(40)
    expect(result.scrolls).toBeLessThanOrEqual(3)
    expect(["BUDGET_EXHAUSTED", "ENUMERATION_PARTIAL", "END_NOT_OBSERVED"]).toContain(result.status)
  })

  it("does not treat the visible window size as the collection size", async () => {
    const observation = await new RecycledCards(["One offer title here", "Two offer title here", "Three offer title xx"]).observe()
    expect(discoverCollections(observation.root)[0]!.records).toHaveLength(2)
  })

  it("enumerates a windowed list and leaves a fully rendered card group alone", async () => {
    const windowed = await new RecycledCards(["Alpha Cafe offer", "Beta Mart offer", "Gamma Deli offer"]).observe()
    const [site] = collectionSites([{ observation: windowed, path: [], scrolls: 0 }])
    expect(shouldEnumerate(site!)).toBe(true)
    const cards: UiNode[] = ["Alpha Cafe lunch", "Beta Mart weekend"].map((title, i) => ({
      id: `c${i}`, role: "article", name: title, clickable: true, enabled: true,
      bounds: { x: 0, y: i * 160, width: 320, height: 140 },
      children: [{ id: `t${i}`, role: "heading", name: title, enabled: true, children: [] }, { id: `m${i}`, role: "text", text: "Colombo merchant", enabled: true, children: [] }],
    }))
    const root: UiNode = { id: "root", role: "document", enabled: true, children: cards }
    const observation: Observation = { snapshotId: "s", platform: "web", capturedAt: "", app: { appId: "shop", foreground: true }, root, signature: screenSignature(root), nodeCount: 8, truncated: false, signals: emptySignals() }
    const [staticSite] = collectionSites([{ observation, path: [], scrolls: 0 }])
    expect(staticSite?.collection.virtualized).toBe(false)
    expect(shouldEnumerate(staticSite!)).toBe(false)
  })

  it("recognises the same list reached another way, but not a list with a record of its own", async () => {
    const siteOf = async (titles: string[]) => collectionSites([{ observation: await new RecycledCards(titles).observe(), path: [], scrolls: 0 }])[0]!
    const home = await siteOf(["Alpha Cafe offer", "Beta Mart offer"])
    expect(repeatsCollection(await siteOf(["Alpha Cafe offer", "Beta Mart offer"]), [home])).toBe(true)
    expect(repeatsCollection(await siteOf(["Beta Mart offer", "Gamma Deli offer"]), [home])).toBe(false)
    expect(repeatsCollection(home, [])).toBe(false)
  })
})
