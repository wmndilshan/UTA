import { describe, expect, it } from "vitest"
import { discoverCollections, type Platform, type TestStep, type UiNode } from "@uta/core"
import { compileCase } from "../src/cases"
import { discoverFeatures } from "../src/featureDiscovery"
import { generateCollectionCases, type DetailContract } from "../src/collectionCaseGenerator"
import { admitGeneratedCases, evaluateCaseQualityGate } from "../src/caseQualityGate"

let seq = 0
const el = (role: string, children: UiNode[] = [], extra: Partial<UiNode> = {}): UiNode => ({ id: `${role.slice(0, 2)}${++seq}`, role, enabled: true, children, ...extra })
const text = (value: string): UiNode => el("text", [], { text: value })
const button = (label: string): UiNode => el("button", [text(label)], { name: label, clickable: true })
const cell = (children: UiNode[], name?: string): UiNode => el("cell", children, name ? { name } : {})
const columnheader = (label: string): UiNode => el("columnheader", [text(label)], { name: label })
const row = (children: UiNode[]): UiNode => el("row", children)

function listing(): UiNode {
  return el("document", [
    el("table", [
      row(["Bank", "Title", "Merchant", "Status"].map(columnheader)),
      row([cell([text("HNB")], "HNB"), cell([button("20% off at Keells Super")], "20% off at Keells Super"), cell([text("Keells Super")], "Keells Super"), cell([text("PUBLISHED")], "PUBLISHED")]),
      row([cell([text("BOC")], "BOC"), cell([button("Up to 25% off at ODEL")], "Up to 25% off at ODEL"), cell([text("ODEL")], "ODEL"), cell([text("PUBLISHED")], "PUBLISHED")]),
      row([cell([text("NDB")], "NDB"), cell([text("30% off dining at Shangri-La")], "30% off dining at Shangri-La"), cell([button("Preview"), button("Delete")], "Preview Delete"), cell([text("sent")], "sent")]),
    ], { name: "Offer list" }),
    el("searchbox", [], { name: "Search title or merchant" }),
  ])
}

const openOffers: TestStep = { action: 'Open "Offers"', do: { type: "tap", target: { role: "link", name: "Offers" } }, expect: [{ kind: "appInForeground" }] }

describe("collection case generation", () => {
  it("gives every record that has a way in a case of its own, and reports the one that has none", () => {
    const [collection] = discoverCollections(listing())
    const result = generateCollectionCases({ platform: "web", collection: collection!, records: collection!.records, openSteps: [openOffers] })

    expect(result.cases.map(item => item.testCase.key)).toEqual(["COL-OFFER-LIST-1-R1", "COL-OFFER-LIST-1-R2", "COL-OFFER-LIST-1-MULTI"])
    expect(result.skipped.map(item => [item.record.title, item.reason])).toEqual([["30% off dining at Shangri-La", "no-way-in"]])
    expect(result.cases.every(item => item.source === "collection")).toBe(true)
  })

  it("numbers records by their place in the collection, so a probe and a follow-up never share a key", () => {
    const [collection] = discoverCollections(listing())
    const probe = generateCollectionCases({
      platform: "web",
      collection: collection!,
      records: [collection!.records[1]!],
      openSteps: [openOffers],
      includeMultiRecord: false,
      caseSuffix: "-PROBE",
    })
    const followUp = generateCollectionCases({
      platform: "web",
      collection: collection!,
      records: collection!.records,
      openSteps: [openOffers],
      includeMultiRecord: false,
    })
    expect(probe.cases.map(item => item.testCase.key)).toEqual(["COL-OFFER-LIST-1-R2-PROBE"])
    expect(followUp.cases.map(item => item.testCase.key)).toEqual(["COL-OFFER-LIST-1-R1", "COL-OFFER-LIST-1-R2"])
    expect(new Set([...probe.cases, ...followUp.cases].map(item => item.testCase.key)).size).toBe(3)
  })

  it("opens the record through the control inside its own row and asserts the record's title on the detail", () => {
    const [collection] = discoverCollections(listing())
    const result = generateCollectionCases({ platform: "web", collection: collection!, records: collection!.records, openSteps: [openOffers] })
    const first = result.cases[0]!.testCase

    expect(first.steps[0]).toEqual(openOffers)
    expect(first.steps[1]!.do).toEqual({ type: "tap", target: { role: "button", name: "20% off at Keells Super", within: { role: "row", hasText: "20% off at Keells Super" } } })
    expect(first.steps[1]!.action).toBe('Open the record "20% off at Keells Super" from "Offer list"')
    const verify = first.steps[2]!
    expect(verify.expect).toEqual([
      { kind: "appInForeground" },
      { kind: "notBlank", minNodes: 3 },
      { kind: "textContains", text: "20% off at Keells Super", provenance: "user_requirement" },
    ])
    expect(verify.evidence).toBe("screen")
    expect(first.invariants).toEqual([{ kind: "noCrash" }])
  })

  it("asserts only listing values a probe showed on a detail, never placeholders or the title again", () => {
    const [collection] = discoverCollections(listing())
    const contract: DetailContract = { fields: ["Bank", "Merchant", "Status", "Title", "Expires"], segmentIndexes: [] }
    const result = generateCollectionCases({ platform: "web", collection: collection!, records: collection!.records, detailContract: contract })
    const expected = result.plans[0]!.records[0]!.expectedValues
    // "Keells Super" is already covered by the title; the title itself and "Expires" (absent) are not asserted.
    expect(expected).toEqual(["HNB", "PUBLISHED"])
  })

  it("learns positions of values for records that state no column labels", () => {
    const cards = el("document", [
      el("scrollview", [
        el("button", [button("දීමනාව සුරකින්න")], { name: "PickMe Pass, 100% Cashback on PickMe Pass Monthly Subscription, 100% වට්ටමක්", clickable: true, bounds: { x: 32, y: 700, width: 656, height: 600 } }),
        el("button", [button("දීමනාව සුරකින්න")], { name: "Kalu’s Hideaway, Special discount on HB and FB basis, 50% වට්ටමක්", clickable: true, bounds: { x: 32, y: 1300, width: 656, height: 600 } }),
      ]),
    ])
    const [collection] = discoverCollections(cards)
    const result = generateCollectionCases({
      platform: "android",
      collection: collection!,
      records: collection!.records,
      detailContract: {
        fields: [],
        segmentIndexes: [0, 2],
        relations: [
          { shape: "text", sample: "PickMe Pass", evidence: "POSITIONAL_HYPOTHESIS", position: 0 },
          { shape: "percent", sample: "100% වට්ටමක්", evidence: "POSITIONAL_HYPOTHESIS", position: 2 },
        ],
      },
    })
    // "PickMe Pass" is already inside its record's title, so only the discount is asserted there.
    // The third plan is the multi-record case, whose first record is the first card again.
    expect(result.plans.map(plan => plan.records[0]!.expectedValues)).toEqual([
      ["100% වට්ටමක්"],
      ["Kalu’s Hideaway", "50% වට්ටමක්"],
      ["100% වට්ටමක්"],
    ])
    expect(result.cases[0]!.testCase.steps[0]!.do).toEqual({ type: "tap", target: { role: "button", hasText: "100% Cashback on PickMe Pass Monthly Subscription" } })
  })

  it("chains records with a verified return to the collection between them", () => {
    const [collection] = discoverCollections(listing())
    const result = generateCollectionCases({ platform: "web", collection: collection!, records: collection!.records, openSteps: [openOffers] })
    const multi = result.plans.find(plan => plan.kind === "multi-record")!
    expect(multi.records.map(record => record.title)).toEqual(["20% off at Keells Super", "Up to 25% off at ODEL"])
    expect(multi.openStep).toEqual([1, 4])
    expect(multi.verifyStep).toEqual([2, 5])
    expect(multi.returnStep).toEqual([3])
    const steps = result.cases.find(item => item.testCase.key === multi.caseKey)!.testCase.steps
    expect(steps[3]).toMatchObject({ action: expect.stringContaining("Go back to the collection"), do: { type: "back" } })
    expect(steps[3]!.expect).toEqual([
      { kind: "appInForeground" },
      { kind: "textContains", text: "Up to 25% off at ODEL", provenance: "model_hypothesis" },
    ])
  })

  it("does not build a case for a record it cannot tell from its neighbour", () => {
    const duplicated = el("document", [
      el("table", [
        row(["Title", "Merchant"].map(columnheader)),
        row([cell([button("20% off")], "20% off"), cell([text("Keells Super")], "Keells Super")]),
        row([cell([button("20% off")], "20% off"), cell([text("ODEL")], "ODEL")]),
      ], { name: "Offers" }),
    ])
    const [collection] = discoverCollections(duplicated)
    const result = generateCollectionCases({ platform: "web", collection: collection!, records: collection!.records })
    expect(result.cases).toEqual([])
    expect(result.skipped.map(item => item.reason)).toEqual(["ambiguous", "ambiguous"])
  })

  it("searches with a word of an identified record, in characters the platform can type", () => {
    const [collection] = discoverCollections(listing())
    const web = generateCollectionCases({ platform: "web", collection: collection!, records: collection!.records, includeFilter: true, filterQuery: { role: "searchbox" } })
    const filter = web.plans.find(plan => plan.kind === "filter")!
    const steps = web.cases.find(item => item.testCase.key === filter.caseKey)!.testCase.steps
    expect(steps[0]!.do).toMatchObject({ type: "typeText", text: "Keells" })
    expect(steps[1]!.expect).toEqual([
      { kind: "appInForeground" },
      { kind: "tableFiltered", query: { role: "row", within: { role: "table", name: "Offer list" } }, text: "Keells", minRows: 1, provenance: "model_hypothesis" },
      { kind: "searchCompleteness", query: { role: "row", within: { role: "table", name: "Offer list" } }, expectedMatches: ["20% off at Keells Super"], provenance: "model_hypothesis" },
    ])

    const sinhala = el("document", [
      el("scrollview", [
        el("button", [], { name: "කැල්ස්, දිනකට වට්ටම්, 20% වට්ටමක්", clickable: true, bounds: { x: 0, y: 0, width: 656, height: 600 } }),
        el("button", [], { name: "ඔඩෙල්, සතියේ ප්‍රමුඛ වට්ටම්, 25% වට්ටමක්", clickable: true, bounds: { x: 0, y: 600, width: 656, height: 600 } }),
      ]),
    ])
    const [cards] = discoverCollections(sinhala)
    for (const platform of ["android", "web"] as Platform[]) {
      const result = generateCollectionCases({ platform, collection: cards!, records: cards!.records, includeFilter: true, filterQuery: { role: "textbox" } })
      // adb types key events for ASCII only; no word of these titles can be typed there.
      expect(result.plans.some(plan => plan.kind === "filter")).toBe(platform === "web")
    }
  })

  it("produces cases that compile to executable steps with structured actions", () => {
    const [collection] = discoverCollections(listing())
    const result = generateCollectionCases({ platform: "web", collection: collection!, records: collection!.records, openSteps: [openOffers], includeFilter: true, filterQuery: { role: "searchbox" } })
    for (const item of result.cases) {
      const ir = compileCase(item.testCase)
      for (const step of ir.steps) expect(step.spec).toBeDefined()
    }
  })
})

describe("admitting cases grounded on another screen", () => {
  it("admits a record case against the screen its records are on, not against the start screen", () => {
    const [collection] = discoverCollections(listing())
    const { cases } = generateCollectionCases({ platform: "web", collection: collection!, records: collection!.records })
    const startScreen = { ...observation(listing(), "/"), root: el("document", [el("link", [text("Offers")], { name: "Offers", href: "/offers" })]) }
    const recordScreen = observation(listing(), "/offers")
    const testCases = cases.map(item => item.testCase)

    // Against the start screen alone the record controls are "ungrounded": they are two navigations away.
    const onStart = admitGeneratedCases(testCases, { observation: startScreen })
    expect(onStart.admitted).toHaveLength(0)
    expect(onStart.skipped[0]!.reasons.join(" ")).toMatch(/ungrounded targets do not resolve/)

    const grounded = admitGeneratedCases(testCases, { observation: startScreen, groundingFor: () => recordScreen })
    expect(grounded.admitted.map(testCase => testCase.key)).toEqual(testCases.map(testCase => testCase.key))

    const report = evaluateCaseQualityGate(testCases[0]!, { observation: startScreen, grounding: recordScreen })
    expect(report.decision).toBe("admit")
  })
})

describe("structural feature discovery", () => {
  it("finds a collection, its detail navigation and its search without an English word on screen", () => {
    const screen = observation(
      el("document", [
        el("scrollview", [
          el("button", [button("දීමනාව සුරකින්න")], { name: "PickMe Pass, 100% Cashback on PickMe Pass Monthly Subscription, 100% වට්ටමක්", clickable: true, bounds: { x: 32, y: 700, width: 656, height: 600 } }),
          el("button", [], { name: "Kalu’s Hideaway, Special discount on HB and FB basis, 50% වට්ටමක්", clickable: true, bounds: { x: 32, y: 1300, width: 656, height: 600 } }),
        ]),
        el("searchbox", [], { name: "බැංකු, වෙළඳුන් හෝ දීමනා සොයන්න" }),
      ]),
      "com.lankalk.offers/.MainActivity",
    )
    const result = discoverFeatures(screen)
    expect(result.features.map(feature => [feature.category, feature.provenance])).toEqual([
      ["search_filter", "observed"],
      ["tables", "observed"],
      ["navigation", "observed"],
      ["search_filter", "observed"],
    ])
    expect(result.features[1]!.description).toMatch(/cards with 2 record\(s\) on screen, 2 identifiable by text/)
    expect(result.objectives.some(objective => /Open identified records/.test(objective.title))).toBe(true)
  })
})

function observation(root: UiNode, location: string) {
  return {
    snapshotId: "s1",
    platform: "web" as const,
    capturedAt: new Date().toISOString(),
    app: { appId: "test", foreground: true, location },
    root,
    signature: "sig",
    nodeCount: 10,
    truncated: false,
    signals: {
      consoleErrors: [], networkErrors: [], crashes: [], anrs: [], dialogs: [], downloads: [], blockedNavigations: [], networkActivity: [], webSocketEvents: [],
    },
  }
}
