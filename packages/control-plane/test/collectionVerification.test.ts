import { describe, expect, it } from "vitest"
import {
  discoverCollections,
  emptySignals,
  screenSignature,
  type Observation,
  type UiNode,
} from "@uta/core"
import { collectionSites } from "../src/autonomy/collectionInventory"
import { allocateRecords, learnDetailContract } from "../src/autonomy/collectionVerification"

let seq = 0
const el = (role: string, children: UiNode[] = [], extra: Partial<UiNode> = {}): UiNode => ({
  id: `${role}-${++seq}`,
  role,
  enabled: true,
  children,
  ...extra,
})
const text = (value: string): UiNode => el("text", [], { text: value })
const columnheader = (label: string): UiNode => el("columnheader", [text(label)], { name: label })
const cell = (children: UiNode[], name?: string): UiNode => el("cell", children, name ? { name } : {})
const titleButton = (label: string): UiNode => el("button", [text(label)], { name: label, clickable: true })
const row = (children: UiNode[]): UiNode => el("row", children)

function tableObservation(name: string, rows: Array<{ bank: string; title: string; scope: string }>): Observation {
  const root = el("document", [
    el("heading", [text(name)], { name }),
    el("table", [
      row([columnheader("Bank"), columnheader("Title"), columnheader("Scope")]),
      ...rows.map(offer =>
        row([
          cell([text(offer.bank)], offer.bank),
          cell([titleButton(offer.title)], offer.title),
          cell([text(offer.scope)], offer.scope),
        ]),
      ),
    ], { name }),
  ])
  return {
    snapshotId: "s1",
    platform: "web",
    capturedAt: "",
    app: { appId: "test", foreground: true, location: `http://test/${name}` },
    root,
    signature: screenSignature(root),
    nodeCount: 1,
    truncated: false,
    signals: emptySignals(),
  }
}

const offers = (n: number, prefix: string) =>
  Array.from({ length: n }, (_, i) => ({ bank: "HNB", title: `${prefix} offer ${i + 1}`, scope: "ONLINE" }))

describe("detail contract learning", () => {
  it("does not take a control's caption for a listing value (Mark Online is not the value ONLINE)", () => {
    const observation = tableObservation("Offers", [{ bank: "BOC", title: "Disabled sample offer", scope: "ONLINE" }])
    const record = discoverCollections(observation.root)[0]!.records[0]!
    const detail = el("document", [
      el("heading", [text("Disabled sample offer")], { name: "Disabled sample offer" }),
      el("text", [], { text: "Bank: BOC" }),
      el("text", [], { text: "Quality Check Passed" }),
      el("button", [text("Mark Online")], { name: "Mark Online", clickable: true }),
      el("button", [text("Approve")], { name: "Approve", clickable: true }),
    ])
    const contract = learnDetailContract(record, detail)
    expect(contract.fields).toContain("Bank")
    expect(contract.fields).not.toContain("Scope")
  })

  it("learns a value shown as a labelled badge (Scope Active) but not a caption mentioning it (Active jobs)", () => {
    const observation = tableObservation("Offers", [{ bank: "BOC", title: "Sample offer", scope: "Active" }])
    const record = discoverCollections(observation.root)[0]!.records[0]!
    const badge = el("document", [
      el("heading", [text("Sample offer")], { name: "Sample offer" }),
      el("button", [text("Scope Active")], { name: "Scope Active", clickable: true }),
    ])
    expect(learnDetailContract(record, badge).fields).toContain("Scope")
    const captionOnly = el("document", [
      el("heading", [text("Sample offer")], { name: "Sample offer" }),
      el("link", [text("Active jobs")], { name: "Active jobs", clickable: true }),
    ])
    expect(learnDetailContract(record, captionOnly).fields).toEqual([])
  })

  it("matches a listing value only as a whole word in the detail content", () => {
    const observation = tableObservation("Offers", [{ bank: "BOC", title: "Disabled sample offer", scope: "ONLINE" }])
    const record = discoverCollections(observation.root)[0]!.records[0]!
    const nearMiss = el("document", [el("heading", [text("Disabled sample offer")], { name: "Disabled sample offer" }), el("text", [], { text: "Bank: BOCA" })])
    expect(learnDetailContract(record, nearMiss).fields).toEqual([])
    const shown = el("document", [el("heading", [text("Disabled sample offer")], { name: "Disabled sample offer" }), el("text", [], { text: "Bank code: BOC (Colombo)" })])
    expect(learnDetailContract(record, shown).fields).toEqual(["Bank"])
  })
})

describe("collection sites", () => {
  it("tells screens of a single-activity app apart by their route and gives each site its own ordinal", () => {
    const page = (prefix: string) => tableObservation("", offers(2, prefix))
    const home = page("Home")
    const explore = page("Explore")
    // Same location and same unlabelled table shape on both screens; only the route differs.
    const exploreWithRoute = { ...explore, app: home.app }
    const sites = collectionSites([
      { observation: home, path: [], scrolls: 1 },
      { observation: exploreWithRoute, path: [{ label: "Explore", query: { role: "tab", name: "Explore" }, screen: home }], scrolls: 1 },
    ])
    expect(sites).toHaveLength(2)
    expect(new Set(sites.map(site => site.collectionKey)).size).toBe(2)
    expect(sites.map(site => site.collectionIndex).sort()).toEqual([0, 1])
  })
})

describe("target allocation across collections", () => {
  it("spreads the target so a small collection's unused share goes to the others", () => {
    const sites = collectionSites([
      { observation: tableObservation("Big list", offers(5, "Big")), path: [], scrolls: 0 },
      { observation: tableObservation("One record", offers(1, "One")), path: [], scrolls: 0 },
      { observation: tableObservation("Two records", offers(2, "Two")), path: [], scrolls: 0 },
    ])
    const allocation = allocateRecords(sites, new Set(), 6, 20)
    const values = [...allocation.values()].sort((a, b) => b - a)
    // A flat ceil(6/3)=2 per collection would read 5 records (the smallest has one); round-robin reads 6.
    expect(values).toEqual([3, 2, 1])
    expect(values.reduce((sum, value) => sum + value, 0)).toBe(6)
    // Records verified by an earlier session do not take a share of the target: 5 records remain.
    const done = new Set(sites.map(site => `${site.collectionKey}|${site.collection.records[0]!.recordKey}`))
    const after = allocateRecords(sites, done, 6, 20)
    expect([...after.values()].sort((a, b) => b - a)).toEqual([4, 1])
  })

  it("never allocates more than a collection has records to verify", () => {
    const sites = collectionSites([
      { observation: tableObservation("Small", offers(1, "Small")), path: [], scrolls: 0 },
    ])
    expect([...allocateRecords(sites, new Set(), 20, 20).values()]).toEqual([1])
  })
})
