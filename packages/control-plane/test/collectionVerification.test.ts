import { describe, expect, it } from "vitest"
import {
  discoverCollections,
  emptySignals,
  screenSignature,
  type Observation,
  type RunReport,
  type UiNode,
} from "@uta/core"
import { collectionSites } from "../src/autonomy/collectionInventory"
import { allocateRecords, learnDetailContract, startCollectionRun } from "../src/autonomy/collectionVerification"
import { generateCollectionCases } from "@uta/testgen"
import { valueShape } from "@uta/core"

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

describe("optional unlabelled fields", () => {
  const card = (id: string, label: string, y: number): UiNode => ({
    id, role: "button", clickable: true, enabled: true, name: label, children: [], bounds: { x: 0, y, width: 700, height: 180 },
  })

  it("does not assert a distance badge that only some cards show", () => {
    const listing = el("document", [el("scrollview", [
      card("a", "Alpha Cafe, 20% off, 2.8 km", 0),
      card("b", "Beta Mart, 15% off", 200),
    ])])
    const collection = discoverCollections(listing)[0]!
    const probe = collection.records[0]!
    const detail = el("document", [
      el("heading", [text(probe.title)], { name: probe.title }),
      el("text", [], { text: "Alpha Cafe" }),
      el("text", [], { text: "20% off" }),
      el("text", [], { text: "2.8 km" }),
    ])
    const contract = learnDetailContract(probe, detail)
    expect((contract.relations ?? []).map(relation => relation.sample)).toEqual(expect.arrayContaining(["2.8 km"]))
    expect(contract.segmentIndexes.length).toBeGreaterThan(0)
    const generated = generateCollectionCases({
      platform: "android",
      collection,
      records: collection.records,
      detailContract: contract,
      includeMultiRecord: false,
    })
    const beta = generated.plans.find(plan => plan.records[0]?.title.includes("15% off") || plan.records[0]?.expectedValues.includes("15% off"))
    const betaRecord = collection.records.find(record => record.segments.join(" ").includes("Beta Mart"))!
    const betaPlan = generated.plans.find(plan => plan.records[0]?.recordKey === betaRecord.recordKey)!
    expect(betaPlan.records[0]!.expectedValues).not.toContain("2.8 km")
    expect(betaPlan.records[0]!.expectedValues.some(value => valueShape(value) === "distance")).toBe(false)
    expect(betaPlan.records[0]!.expectedValues.some(value => /15%/.test(value))).toBe(true)
    expect(beta).toBeDefined()
  })

  it("still asserts a labelled field that the detail contradicts", () => {
    const observation = tableObservation("Offers", [{ bank: "BOC", title: "City Centre dining", scope: "ONLINE" }])
    const record = discoverCollections(observation.root)[0]!.records[0]!
    const detail = el("document", [
      el("heading", [text("City Centre dining")], { name: "City Centre dining" }),
      el("text", [], { text: "Bank: HNB" }),
    ])
    expect(learnDetailContract(record, detail).fields).not.toContain("Bank")
  })

  it("does not assert a live countdown badge as a listing/detail contradiction", () => {
    const listing = el("document", [el("generic", [
      card("a", "Alpha Cafe, 20% off, දින 2ක් ඉතිරියි", 0),
      card("b", "Beta Mart, 15% off, දින 5ක් ඉතිරියි", 200),
    ])])
    const collection = discoverCollections(listing)[0]!
    const probe = collection.records[0]!
    const detail = el("document", [
      el("heading", [text(probe.title)], { name: probe.title }),
      el("text", [], { text: "Alpha Cafe" }),
      el("text", [], { text: "20% off" }),
      el("text", [], { text: "දින 2ක් ඉතිරියි" }),
    ])
    const generated = generateCollectionCases({
      platform: "android",
      collection,
      records: collection.records,
      detailContract: learnDetailContract(probe, detail),
      includeMultiRecord: false,
    })
    const beta = collection.records.find(record => record.segments.join(" ").includes("Beta Mart"))!
    const betaPlan = generated.plans.find(plan => plan.records[0]?.recordKey === beta.recordKey)!
    expect(betaPlan.records[0]!.expectedValues).toContain("15% off")
    expect(betaPlan.records[0]!.expectedValues.some(value => /ඉතිරියි/.test(value))).toBe(false)
  })

  it("asserts a distance only when every identifiable card shows that shape", () => {
    const listing = el("document", [el("generic", [
      card("a", "Alpha Cafe, 20% off, 2.8 km", 0),
      card("b", "Beta Mart, 15% off, 700 m", 200),
    ])])
    const collection = discoverCollections(listing)[0]!
    const probe = collection.records[0]!
    const detail = el("document", [
      el("heading", [text(probe.title)], { name: probe.title }),
      el("text", [], { text: "Alpha Cafe" }),
      el("text", [], { text: "20% off" }),
      el("text", [], { text: "2.8 km" }),
    ])
    const generated = generateCollectionCases({
      platform: "android",
      collection,
      records: collection.records,
      detailContract: learnDetailContract(probe, detail),
      includeMultiRecord: false,
    })
    const beta = collection.records.find(record => record.segments.join(" ").includes("Beta Mart"))!
    const betaPlan = generated.plans.find(plan => plan.records[0]?.recordKey === beta.recordKey)!
    expect(betaPlan.records[0]!.expectedValues).toEqual(expect.arrayContaining(["15% off", "700 m"]))
    expect(betaPlan.records[0]!.expectedValues.some(value => valueShape(value) === "distance")).toBe(true)
  })

  it("keeps supported values when cards reorder their badges and mix Sinhala with English", () => {
    const listing = el("document", [el("generic", [
      card("a", "Alpha Cafe, Alpha Cafe, 20% off, 2.8 km", 0),
      card("b", "කැෆේ කොළඹ, 25% වට්ටමක්, Colombo dining", 200),
    ])])
    const collection = discoverCollections(listing)[0]!
    const probe = collection.records[0]!
    const detail = el("document", [
      el("heading", [text(probe.title)], { name: probe.title }),
      el("text", [], { text: "Alpha Cafe" }),
      el("text", [], { text: "20% off" }),
      el("text", [], { text: "2.8 km" }),
    ])
    const generated = generateCollectionCases({
      platform: "web",
      collection,
      records: collection.records,
      detailContract: learnDetailContract(probe, detail),
      includeMultiRecord: false,
    })
    const cafe = collection.records.find(record => record.segments.join(" ").includes("කැෆේ"))!
    const plan = generated.plans.find(item => item.records[0]?.recordKey === cafe.recordKey)!
    expect(plan.records[0]!.expectedValues).toContain("25% වට්ටමක්")
    expect(plan.records[0]!.expectedValues.some(value => valueShape(value) === "distance")).toBe(false)
    expect(new Set(plan.records[0]!.expectedValues).size).toBe(plan.records[0]!.expectedValues.length)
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

describe("follow-ups for a list that renders a window", () => {
  const card = (id: string, label: string): UiNode => ({
    id, role: "button", clickable: true, enabled: true, name: label, children: [], bounds: { x: 32, y: 0, width: 656, height: 558 },
  })
  const view = (root: UiNode, location = "app://main"): Observation => ({
    snapshotId: "s", platform: "android", capturedAt: "", app: { appId: "app", foreground: true, location },
    root, signature: screenSignature(root), nodeCount: 1, truncated: false, signals: emptySignals(),
  })
  const detail = el("document", [
    el("heading", [text("20% off on coffee")], { name: "20% off on coffee" }),
    el("text", [], { text: "Alpha Shop" }),
  ])
  const followUpsFor = (listingRoot: UiNode) => {
    const sites = collectionSites([{ observation: view(listingRoot), path: [], scrolls: 0 }])
    expect(sites).toHaveLength(1)
    const suite = startCollectionRun({ sites, targetCount: 2 })
    const probe = suite.cases[0]!
    const verifyIndex = probe.plan.verifyStep[0]!
    const report = {
      caseKey: probe.provenance.testCase.key,
      status: "passed",
      steps: probe.provenance.testCase.steps.map((_, index) =>
        index === verifyIndex
          ? {
              index,
              status: "passed",
              assertions: [{ assertion: { kind: "textContains", text: "20% off on coffee", provenance: "user_requirement" }, status: "pass", by: "deterministic", detail: "ok" }],
              postObservation: view(detail, "app://main/detail"),
            }
          : { index, status: "passed" },
      ),
    } as unknown as RunReport
    return suite.afterCase(probe.provenance.testCase.key, report)
  }

  it("keeps opening a windowed list whose only extra badge is a live relative time", () => {
    const feed = el("document", [el("scrollview", [
      card("a", "Activity item 1, 1 min ago"),
      card("b", "Activity item 2, 2 min ago"),
      card("c", "Activity item 3, 3 min ago"),
    ])])
    const sites = collectionSites([{ observation: view(feed), path: [], scrolls: 0 }])
    const suite = startCollectionRun({ sites, targetCount: 3 })
    const probe = suite.cases[0]!
    const verifyIndex = probe.plan.verifyStep[0]!
    const detail = el("document", [
      el("heading", [text("Activity item 1")], { name: "Activity item 1" }),
      el("text", [], { text: "1 min ago" }),
    ])
    const report = {
      caseKey: probe.provenance.testCase.key,
      status: "passed",
      steps: probe.provenance.testCase.steps.map((_, index) =>
        index === verifyIndex
          ? {
              index,
              status: "passed",
              assertions: [{ assertion: { kind: "textContains", text: "Activity item 1", provenance: "user_requirement" }, status: "pass", by: "deterministic", detail: "ok" }],
              postObservation: view(detail, "app://main/detail"),
            }
          : { index, status: "passed" },
      ),
    } as unknown as RunReport
    const added = suite.afterCase(probe.provenance.testCase.key, report)
    expect(added.some(item => item.plan.kind === "record-detail" && item.plan.records[0]!.title.includes("Activity item 2"))).toBe(true)
    expect(added.flatMap(item => item.plan.records.flatMap(record => record.expectedValues)).some(value => /min ago/.test(value))).toBe(false)
  })

  it("chains records in a virtualized (scrollview) list when every title is unambiguous", () => {
    const virtualized = el("document", [el("scrollview", [card("a", "Alpha Shop, 20% off on coffee"), card("b", "Beta Shop, 15% off on tea")])])
    const added = followUpsFor(virtualized)
    expect(added.length).toBeGreaterThan(0)
    expect(added.some(item => item.plan.kind === "multi-record")).toBe(true)
    expect(added.some(item => item.plan.kind === "record-detail" && item.plan.records[0]!.expectedValues.includes("Alpha Shop"))).toBe(true)
  })

  it("does not treat a name lost after a detail scroll as an application defect", () => {
    const plain = el("document", [el("generic", [card("a", "Alpha Shop, 20% off on coffee"), card("b", "Beta Shop, 15% off on tea")])])
    const sites = collectionSites([{ observation: view(plain), path: [], scrolls: 0 }])
    const suite = startCollectionRun({ sites, targetCount: 2 })
    const probe = suite.cases[0]!
    const verifyIndex = probe.plan.verifyStep[0]!
    const passed = {
      caseKey: probe.provenance.testCase.key,
      status: "passed",
      steps: probe.provenance.testCase.steps.map((_, index) =>
        index === verifyIndex
          ? {
              index,
              status: "passed",
              assertions: [{ assertion: { kind: "textContains", text: "20% off on coffee", provenance: "user_requirement" }, status: "pass", by: "deterministic", detail: "ok" }],
              postObservation: view(detail, "app://main/detail"),
            }
          : { index, status: "passed" },
      ),
    } as unknown as RunReport
    const added = suite.afterCase(probe.provenance.testCase.key, passed)
    const recordCase = added.find(item => item.plan.kind === "record-detail")!
    const recordVerify = recordCase.plan.verifyStep[0]!
    const title = recordCase.plan.records[0]!.title
    const scrolled = {
      caseKey: recordCase.provenance.testCase.key,
      status: "failed",
      steps: recordCase.provenance.testCase.steps.map((_, index) =>
        index === recordVerify
          ? {
              index,
              status: "failed",
              recoveries: ["scrolled the detail and found Galle Road"],
              assertions: [{ assertion: { kind: "textContains", text: title, provenance: "user_requirement" }, status: "fail", by: "deterministic", detail: `text "${title}" not on screen` }],
              postObservation: view(el("document", [el("text", [], { text: "Galle Road, Colombo 06" })]), "app://main/detail"),
            }
          : { index, status: "passed" },
      ),
    } as unknown as RunReport
    const outcome = suite.caseOutcomes(recordCase.provenance.testCase.key, scrolled)[0]!
    expect(outcome.failure).toBe("ASSERTION_FAILURE")
    expect(outcome.possibleApplicationDefect).not.toBe(true)
  })

  it("does not read a value learned from an unlabelled layout as an application defect", () => {
    const plain = el("document", [el("generic", [card("a", "Alpha Shop, 20% off on coffee"), card("b", "Beta Shop, 15% off on tea")])])
    const sites = collectionSites([{ observation: view(plain), path: [], scrolls: 0 }])
    const suite = startCollectionRun({ sites, targetCount: 2 })
    const probe = suite.cases[0]!
    const verifyIndex = probe.plan.verifyStep[0]!
    const failed = {
      caseKey: probe.provenance.testCase.key,
      status: "failed",
      steps: probe.provenance.testCase.steps.map((_, index) =>
        index === verifyIndex
          ? {
              index,
              status: "failed",
              assertions: [
                { assertion: { kind: "textContains", text: "20% off on coffee", provenance: "user_requirement" }, status: "pass", by: "deterministic", detail: "ok" },
                { assertion: { kind: "textContains", text: "Alpha Shop", provenance: "model_hypothesis" }, status: "fail", by: "deterministic", detail: "missing" },
              ],
              postObservation: view(detail, "app://main/detail"),
            }
          : { index, status: "passed" },
      ),
    } as unknown as RunReport
    const outcome = suite.caseOutcomes(probe.provenance.testCase.key, failed)[0]!
    expect(outcome.status).toBe("failed")
    expect(outcome.failure).toBe("ASSERTION_FAILURE")
    // Cards carry no labelled fields: the value was a positional guess, so not an app contradiction.
    expect(outcome.possibleApplicationDefect).toBe(false)
  })

  it("still chains records in a plain repeated group", () => {
    const plain = el("document", [el("generic", [card("a", "Alpha Shop, 20% off on coffee"), card("b", "Beta Shop, 15% off on tea")])])
    const added = followUpsFor(plain)
    expect(added.some(item => item.plan.kind === "multi-record")).toBe(true)
  })

  it("blames the agent, not the application, when a chain cannot return to its list", () => {
    const plain = el("document", [el("generic", [card("a", "Alpha Shop, 20% off on coffee"), card("b", "Beta Shop, 15% off on tea")])])
    const sites = collectionSites([{ observation: view(plain), path: [], scrolls: 0 }])
    const suite = startCollectionRun({ sites, targetCount: 2 })
    const probe = suite.cases[0]!
    const verifyIndex = probe.plan.verifyStep[0]!
    const passed = {
      caseKey: probe.provenance.testCase.key,
      status: "passed",
      steps: probe.provenance.testCase.steps.map((_, index) =>
        index === verifyIndex
          ? {
              index,
              status: "passed",
              assertions: [{ assertion: { kind: "textContains", text: "20% off on coffee", provenance: "user_requirement" }, status: "pass", by: "deterministic", detail: "ok" }],
              postObservation: view(detail, "app://main/detail"),
            }
          : { index, status: "passed" },
      ),
    } as unknown as RunReport
    const added = suite.afterCase(probe.provenance.testCase.key, passed)
    const chain = added.find(item => item.plan.kind === "multi-record")!
    const returnIndex = chain.plan.returnStep[0]!
    const firstVerify = chain.plan.verifyStep[0]!
    const failed = {
      caseKey: chain.provenance.testCase.key,
      status: "failed",
      steps: chain.provenance.testCase.steps.map((_, index) =>
        index < returnIndex
          ? index === firstVerify
            ? {
                index,
                status: "passed",
                assertions: [{ assertion: { kind: "textContains", text: "20% off on coffee", provenance: "user_requirement" }, status: "pass", by: "deterministic", detail: "ok" }],
                postObservation: view(detail, "app://main/detail"),
              }
            : { index, status: "passed" }
          : { index, status: "skipped" },
      ),
    } as unknown as RunReport
    const outcomes = suite.caseOutcomes(chain.provenance.testCase.key, failed)
    expect(outcomes).toHaveLength(2)
    // The first record's detail was reached and asserted; the second was never opened: the
    // agent could not get back to it, which is not evidence against the application.
    expect(outcomes[0]!.status).toBe("detail_verified")
    expect(outcomes[1]!.status).toBe("failed")
    expect(outcomes[1]!.failure).not.toBe("DETAIL_MISMATCH")
    expect(outcomes.every(outcome => !outcome.possibleApplicationDefect)).toBe(true)
  })
})
