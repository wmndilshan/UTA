import { describe, expect, it } from "vitest"
import {
  collectionScrollHost,
  detailShowsRecord,
  discoverCollections,
  matchRecord,
  recordContainerQuery,
  recordOpenQuery,
  type CollectionRecord,
  type UiCollection,
} from "../src/collections"
import { queryAll, resolveQuery, type ElementQuery } from "../src/query"
import type { UiNode } from "../src/ui"

/**
 * Trees are modelled on real observations: a Cloudscape admin table (rows of cells, a title
 * button inside its cell, a selection checkbox in a labelled wrapper), a Flutter card list
 * (merged semantics labels, lazily rendered), and plain HTML lists and cards.
 */

let seq = 0
const nextId = (prefix: string): string => `${prefix}${++seq}`

function el(role: string, children: UiNode[] = [], extra: Partial<UiNode> = {}): UiNode {
  return { id: nextId(role.slice(0, 2)), role, enabled: true, children, ...extra }
}
const text = (value: string): UiNode => el("text", [], { text: value })
const generic = (children: UiNode[], extra: Partial<UiNode> = {}): UiNode => el("generic", children, extra)
const button = (label: string, extra: Partial<UiNode> = {}): UiNode => el("button", [text(label)], { name: label, clickable: true, ...extra })
const link = (label: string, href?: string): UiNode => el("link", [text(label)], { name: label, href, clickable: true })
const cell = (children: UiNode[], name?: string): UiNode => el("cell", children, name ? { name } : {})
const columnheader = (label: string): UiNode => el("columnheader", label ? [generic([], { text: label })] : [], label ? { name: label } : {})
const row = (children: UiNode[], extra: Partial<UiNode> = {}): UiNode => el("row", children, extra)

/** A checkbox inside clickable label wrappers, as a selection column renders it. */
const checkboxCell = (): UiNode =>
  cell([generic([el("text", [generic([el("text", [generic([el("checkbox", [], { value: "on", clickable: true })])])])], { clickable: true })])])

interface OfferRow {
  bank: string
  title: string
  merchant: string
  status: string
  /** Control captions in the last cell; the title cell gets a title button by default. */
  actions?: string[]
  titleButton?: boolean
}

function offerTable(name: string, rows: OfferRow[], headers = ["", "Bank", "Title", "Merchant", "Status", "Actions"]): UiNode {
  return el("table", [
    row(headers.map(columnheader)),
    ...rows.map(offer =>
      row([
        checkboxCell(),
        cell([generic([], { text: offer.bank })], offer.bank),
        cell(offer.titleButton === false ? [generic([], { text: offer.title })] : [button(offer.title)], offer.title),
        cell([generic([], { text: offer.merchant })], offer.merchant),
        cell([generic([], { text: offer.status })], offer.status),
        ...(offer.actions ? [cell(offer.actions.map(caption => button(caption)), offer.actions.join(" "))] : []),
      ]),
    ),
  ], { name })
}

/** A Flutter card: one clickable semantics node whose label merges the record's values, plus controls. */
function flutterCard(label: string, y: number, height: number, withSave = true): UiNode {
  return el("button", [...(withSave ? [el("img", [], { name: "" }), button("දීමනාව සුරකින්න")] : [])], {
    name: label,
    clickable: true,
    bounds: { x: 32, y, width: 656, height },
  })
}

const document = (children: UiNode[]): UiNode => el("document", children)

describe("table collections", () => {
  const root = document([
    offerTable("Offer list", [
      { bank: "BOC", title: "Disabled sample offer", merchant: "Disabled Store", status: "DISABLED" },
      { bank: "HNB", title: "20% off at Keells Super", merchant: "Keells Super", status: "PUBLISHED" },
      { bank: "NDB", title: "30% off dining at Shangri-La", merchant: "Shangri-La Colombo", status: "PUBLISHED" },
    ]),
  ])

  it("finds the table, its columns and one identifiable record per row without any test id", () => {
    const collections = discoverCollections(root)
    expect(collections).toHaveLength(1)
    const table = collections[0]!
    expect(table).toMatchObject({ kind: "table", label: "Offer list", virtualized: false })
    expect(table.columns).toEqual(["", "Bank", "Title", "Merchant", "Status", "Actions"])
    expect(table.records.map(record => record.title)).toEqual([
      "Disabled sample offer",
      "20% off at Keells Super",
      "30% off dining at Shangri-La",
    ])
    for (const record of table.records) {
      expect(record.identity).toBe("text")
      expect(record.ambiguity).toBe("none")
      expect(record.recordKey).toBe(record.title)
    }
  })

  it("maps cells to their column headers and leaves the checkbox value out", () => {
    const [first] = discoverCollections(root)[0]!.records
    expect(first!.fields).toEqual([
      { label: "Bank", value: "BOC", nodeId: expect.any(String) },
      { label: "Title", value: "Disabled sample offer", nodeId: expect.any(String) },
      { label: "Merchant", value: "Disabled Store", nodeId: expect.any(String) },
      { label: "Status", value: "DISABLED", nodeId: expect.any(String) },
    ])
    expect(first!.segments).not.toContain("on")
  })

  it("opens a record through the control that carries its title, never through a row action", () => {
    const table = discoverCollections(root)[0]!
    for (const record of table.records) {
      expect(record.open).toMatchObject({ kind: "open", basis: "name-control", label: record.title })
    }
  })

  it("grounds the open action to exactly one element on a fresh observation", () => {
    const [table] = discoverCollections(root)
    for (const record of table!.records) {
      const query = recordOpenQuery(record, table!)!
      const resolved = resolveQuery(root, query)
      expect(resolved.ok).toBe(true)
      if (resolved.ok) expect(resolved.node.name).toBe(record.title)
    }
  })
})

describe("row actions", () => {
  it("lists Preview and Delete as controls, flags Delete, and finds no way in when none is the record's name", () => {
    const root = document([
      offerTable(
        "Campaign history",
        [
          { bank: "Weekend flash deals are live", title: "/offers", merchant: "All users", status: "sent", actions: ["Preview", "Delete"], titleButton: false },
          { bank: "New supermarket offers", title: "/offers", merchant: "banks: hnb", status: "draft", actions: ["Preview", "Edit", "Send", "Delete"], titleButton: false },
        ],
        ["Notification", "Target", "Audience", "Status", "Actions"],
      ),
    ])
    const [table] = discoverCollections(root)
    expect(table!.records.map(record => record.title)).toEqual(["Weekend flash deals are live", "New supermarket offers"])
    for (const record of table!.records) {
      expect(record.open).toBeUndefined()
      expect(record.actions.every(action => action.kind === "control")).toBe(true)
      expect(record.actions.find(action => action.label === "Delete")).toMatchObject({ kind: "control", destructive: true })
    }
  })

  it("never treats a destructive control as a way in even when it is the record's only text", () => {
    const root = document([el("table", [row([cell([button("Delete")], "Delete")]), row([cell([button("Delete")], "Delete")])], { name: "Odd" })])
    for (const record of discoverCollections(root)[0]!.records) expect(record.open).toBeUndefined()
  })

  it("opens a record through a link whose address differs on every record, not through one shared by all", () => {
    const card = (title: string, href: string | undefined): UiNode =>
      generic([el("heading", [text(title)], { name: title }), text("Colombo"), link("View details", href)], { bounds: { x: 0, y: 0, width: 300, height: 90 } })
    const withRecordLinks = document([generic([card("Alpha", "/a"), card("Beta", "/b"), card("Gamma", "/c")])])
    for (const record of discoverCollections(withRecordLinks)[0]!.records) {
      expect(record.open).toMatchObject({ kind: "open", basis: "record-link", label: "View details" })
    }
    const withSharedLink = document([generic([card("Alpha", "/all"), card("Beta", "/all"), card("Gamma", "/all")])])
    // One address for every record leads away from the records; it is not a way into any of them.
    for (const record of discoverCollections(withSharedLink)[0]!.records) {
      expect(record.open).toBeUndefined()
      expect(record.actions.find(action => action.label === "View details")).toMatchObject({ kind: "control" })
    }
  })
})

describe("identity precedence", () => {
  const card = (title: string, place: string, y: number, extra: Partial<UiNode> = {}): UiNode =>
    generic([el("heading", [text(title)], { name: title }), text(place)], { bounds: { x: 0, y, width: 200, height: 60 }, clickable: true, ...extra })

  it("prefers a test id that is unique to the record over its text", () => {
    const root = document([generic([card("Alpha", "Colombo", 0, { testId: "record-1" }), card("Beta", "Kandy", 60, { testId: "record-2" })])])
    const records = discoverCollections(root)[0]!.records
    expect(records.map(record => [record.identity, record.recordKey])).toEqual([
      ["testId", "record-1"],
      ["testId", "record-2"],
    ])
    expect(records.every(record => record.confidence === 1)).toBe(true)
  })

  it("ignores a test id every record shares and falls back to the title", () => {
    const root = document([
      generic([
        el("button", [], { name: "Alpha\nColombo", clickable: true, testId: "record-card", bounds: { x: 0, y: 0, width: 300, height: 80 } }),
        el("button", [], { name: "Beta\nKandy", clickable: true, testId: "record-card", bounds: { x: 0, y: 80, width: 300, height: 80 } }),
      ]),
    ])
    for (const record of discoverCollections(root)[0]!.records) expect(record.identity).toBe("text")
  })

  it("uses the address of a link card as its identity", () => {
    const root = document([
      generic([
        el("link", [text("Alpha")], { name: "Alpha\nColombo", href: "/items/1", clickable: true, bounds: { x: 0, y: 0, width: 300, height: 80 } }),
        el("link", [text("Beta")], { name: "Beta\nKandy", href: "/items/2", clickable: true, bounds: { x: 0, y: 80, width: 300, height: 80 } }),
      ]),
    ])
    expect(discoverCollections(root)[0]!.records.map(record => record.identity)).toEqual(["href", "href"])
  })
})

describe("ambiguous records", () => {
  const sharedTitle = (): UiNode =>
    document([
      offerTable("Offers", [
        { bank: "HNB", title: "20% off", merchant: "Keells Super", status: "PUBLISHED" },
        { bank: "BOC", title: "20% off", merchant: "ODEL", status: "PUBLISHED" },
        { bank: "NDB", title: "30% off dining", merchant: "Shangri-La", status: "PUBLISHED" },
      ]),
    ])
  const root0 = sharedTitle()

  it("reports a title shared by two records as ambiguous and does not pick one at random", () => {
    const [keells, odel, unique] = discoverCollections(sharedTitle())[0]!.records as [CollectionRecord, CollectionRecord, CollectionRecord]
    expect(keells.ambiguity).toBe("duplicate_title")
    expect(odel.ambiguity).toBe("duplicate_title")
    expect(unique.ambiguity).toBe("none")
    expect(keells.recordKey).not.toBe(odel.recordKey)
    expect(keells.identity).toBe("composite")
  })

  it("still grounds each ambiguous record to exactly one row using a second observed value", () => {
    const table = discoverCollections(sharedTitle())[0]!
    const [keells, odel] = table.records as [CollectionRecord, CollectionRecord]
    const keellsQuery = recordContainerQuery(keells, table)
    const odelQuery = recordContainerQuery(odel, table)
    // The title plus the first value the other record does not show (its bank)
    expect(keellsQuery.hasText).toEqual(["20% off", "HNB"])
    expect(odelQuery.hasText).toEqual(["20% off", "BOC"])
    const keellsRow = resolveQuery(root0, keellsQuery)
    const odelRow = resolveQuery(root0, odelQuery)
    expect(keellsRow.ok && odelRow.ok && keellsRow.node.id !== odelRow.node.id).toBe(true)
    const opened = [keells, odel].map(record => {
      const resolved = resolveQuery(root0, recordOpenQuery(record, table)!)
      return resolved.ok ? resolved.node.name : `failed: ${resolved.reason}`
    })
    expect(opened).toEqual(["20% off", "20% off"])
    expect(recordOpenQuery(keells, table)).toEqual({ role: "button", name: "20% off", within: { role: "row", hasText: ["20% off", "HNB"] } })
  })

  it("tells records that show exactly the same text apart only as unidentified", () => {
    const twin = (): UiNode => el("button", [], { name: "Same, Offer, Colombo", clickable: true, bounds: { x: 0, y: 0, width: 300, height: 80 } })
    const records = discoverCollections(document([generic([twin(), { ...twin(), bounds: { x: 0, y: 80, width: 300, height: 80 } }])]))[0]!.records
    for (const record of records) {
      expect(record.ambiguity).toBe("identical_records")
      expect(record.identity).toBe("none")
      expect(record.confidence).toBeLessThan(0.5)
    }
  })
})

describe("lists and cards", () => {
  it("reads a Flutter card list: merged labels identify records, the save button is a control, the card is the way in", () => {
    const root = document([
      el("scrollview", [
        flutterCard("The Other Corner Habarana, Special discount on HB & FB basis, 100% වට්ටමක්, වලංගු දිනය 2027", 807, 655),
        flutterCard("PickMe Pass, 100% Cashback on PickMe Pass Monthly Subscription, 100% වට්ටමක්", 1462, 655),
      ]),
    ])
    const [list] = discoverCollections(root)
    expect(list).toMatchObject({ kind: "cards", virtualized: true, containerRole: "scrollview" })
    expect(list!.records.map(record => record.title)).toEqual([
      "Special discount on HB & FB basis",
      "100% Cashback on PickMe Pass Monthly Subscription",
    ])
    for (const record of list!.records) {
      expect(record.identity).toBe("text")
      expect(record.open).toMatchObject({ kind: "open", basis: "clickable-container" })
      expect(record.actions.find(action => action.label === "දීමනාව සුරකින්න")).toMatchObject({ kind: "control" })
      expect(resolveQuery(root, recordOpenQuery(record, list!)!).ok).toBe(true)
    }
  })

  it("treats a list inside an overflow host as virtualized even when a spacer sits between them", () => {
    const card = (title: string, y: number): UiNode =>
      el("button", [text(title), text("10% off")], { name: `${title}, 10% off`, clickable: true, bounds: { x: 0, y, width: 320, height: 64 } })
    const root = document([
      el("list", [generic([card("Alpha Cafe lunch", 0), card("Beta Mart weekend", 64), card("Gamma Deli special", 128)])], {
        name: "Activity feed",
        scrollable: true,
      }),
    ])
    const [list] = discoverCollections(root)
    expect(list).toMatchObject({ kind: "list", virtualized: true })
    expect(collectionScrollHost(root, list!)?.name).toBe("Activity feed")
  })

  it("keeps a card clipped at the edge of the list in the same collection as a full one", () => {
    const root = document([
      el("scrollview", [
        flutterCard("D.S. Jayasinghe Opticians, Up to 20% off on Selected items + Up to 06 months 0%", 680, 224, false),
        flutterCard("Access Natural Water (Pvt) Ltd, 10% off on dispensers or new bottle deposit charge", 904, 558),
      ]),
    ])
    expect(discoverCollections(root)[0]?.records).toHaveLength(2)
  })

  it("reads HTML cards with a heading link and keeps a nested Save button as a control", () => {
    const card = (title: string, y: number): UiNode =>
      el("article", [el("heading", [link(title, `/offers/${y}`)], { name: title }), text("Colombo · Online"), button("Save")], { bounds: { x: 0, y, width: 320, height: 140 } })
    const root = document([generic([card("Alpha", 0), card("Beta", 140), card("Gamma", 280)])])
    const [cards] = discoverCollections(root)
    expect(cards!.kind).toBe("cards")
    for (const record of cards!.records) {
      expect(record.title).toMatch(/^(Alpha|Beta|Gamma)$/)
      expect(record.open).toMatchObject({ basis: "name-control", role: "link" })
      expect(record.actions.find(action => action.label === "Save")).toMatchObject({ kind: "control" })
      expect(record.segments).not.toContain("Save")
    }
  })

  it("does not mistake navigation, tabs, filter chips or plain link lists for records", () => {
    const root = document([
      el("navigation", [el("list", [el("listitem", [link("Overview")]), el("listitem", [link("Offers")]), el("listitem", [link("Merchants")])])]),
      generic([
        el("button", [], { name: "මුල් පිටුව\nටැබ 1කින් 4", clickable: true, selected: true, bounds: { x: 0, y: 1464, width: 180, height: 136 } }),
        el("button", [], { name: "ගවේෂණය\nටැබ 2කින් 4", clickable: true, bounds: { x: 180, y: 1464, width: 180, height: 136 } }),
        el("button", [], { name: "සුරැකි\nටැබ 3කින් 4", clickable: true, bounds: { x: 360, y: 1464, width: 180, height: 136 } }),
        el("button", [], { name: "සැකසුම්\nටැබ 4කින් 4", clickable: true, bounds: { x: 540, y: 1464, width: 180, height: 136 } }),
      ]),
      el("scrollview", [
        el("button", [], { name: "සියලුම දීමනා", clickable: true, selected: true, bounds: { x: 32, y: 316, width: 289, height: 72 } }),
        el("button", [], { name: "HNB · 502", clickable: true, bounds: { x: 337, y: 316, width: 139, height: 72 } }),
        el("button", [], { name: "BOC · 14", clickable: true, bounds: { x: 492, y: 316, width: 140, height: 72 } }),
      ]),
      el("list", [el("listitem", [link("Docs")]), el("listitem", [link("Pricing")]), el("listitem", [link("Blog")])]),
    ])
    expect(discoverCollections(root)).toEqual([])
  })

  it("does not take a page header, a toolbar or the content area for records", () => {
    const root = document([
      generic([
        generic([el("navigation", [link("Lanka Offers Admin")]), button("Switch to light")], { bounds: { x: 0, y: 0, width: 1280, height: 57 } }),
        generic([text("Offers (15)"), button("Refresh"), button("Reconcile expired"), button("Review queue")], { bounds: { x: 0, y: 57, width: 1280, height: 60 } }),
        generic([button("Approve (0)"), button("Unpublish (0)"), button("Disable (0)"), button("Reject (0)")], { bounds: { x: 0, y: 117, width: 1280, height: 35 } }),
      ]),
    ])
    expect(discoverCollections(root)).toEqual([])
  })

  it("ignores a stack of labelled facts on a detail page: nothing to open, not three values each", () => {
    const root = document([
      el("scrollview", [
        generic([text("මෙය අදාළ වන්නේ කොතැනටද"), text("මාර්ගගතව ලබා ගත හැක")], { bounds: { x: 0, y: 0, width: 656, height: 90 } }),
        generic([text("වලංගු වන්නේ"), text("වලංගු දිනය 2026 · දින 3ක් ඉතිරියි")], { bounds: { x: 0, y: 90, width: 656, height: 90 } }),
        generic([text("සුදුසුකම් ලත් කාඩ්පත්"), text("Credit Cards"), text("Credit Card")], { bounds: { x: 0, y: 180, width: 656, height: 120 } }),
      ]),
    ])
    expect(discoverCollections(root)).toEqual([])
  })
})

describe("finding a record again and checking a detail", () => {
  const listing = (): UiNode =>
    document([
      generic([
        flutterCard("The Other Corner Habarana, Special discount on HB & FB basis", 900, 600),
        flutterCard("PickMe Pass, 100% Cashback on PickMe Pass Monthly Subscription", 1500, 600),
      ]),
    ])

  it("finds the same record after a re-render changed every node id and position", () => {
    const [before] = discoverCollections(listing())
    const target = before!.records[1]!
    const after = discoverCollections(listing())
    const again = matchRecord(after, target)
    expect(again?.title).toBe(target.title)
    expect(again?.nodeId).not.toBe(target.nodeId)
  })

  it("does not match a record whose title now belongs to two records", () => {
    const [before] = discoverCollections(listing())
    const target = before!.records[1]!
    const doubled = document([
      generic([
        flutterCard("PickMe Pass, 100% Cashback on PickMe Pass Monthly Subscription", 900, 600),
        flutterCard("PickMe Pass, 100% Cashback on PickMe Pass Monthly Subscription", 1500, 600),
      ]),
    ])
    const collections: UiCollection[] = discoverCollections(doubled)
    // recordKey of the target is its title; identical records now share a composite key, so only a unique title may match
    expect(matchRecord(collections, target)).toBeUndefined()
  })

  it("counts the title on a detail page, not the listing row still showing behind a drawer", () => {
    const [before] = discoverCollections(listing())
    const target = before!.records[1]!
    const detail = document([
      el("heading", [text("100% Cashback on PickMe Pass Monthly Subscription")], { name: "100% Cashback on PickMe Pass Monthly Subscription" }),
      text("PickMe Pass"),
      text("100% වට්ටමක්"),
    ])
    expect(detailShowsRecord(detail, target)).toEqual({ shown: true, where: "heading", outsideCollection: true })
    const listingOnly = listing()
    expect(detailShowsRecord(listingOnly, target)).toEqual({ shown: true, where: "text", outsideCollection: false })
    expect(detailShowsRecord(document([text("Something else")]), target).shown).toBe(false)
  })
})

describe("queries by contained text", () => {
  const tree = document([
    offerTable("Offer list", [
      { bank: "HNB", title: "20% off at Keells Super", merchant: "Keells Super", status: "PUBLISHED" },
      { bank: "BOC", title: "Up to 25% off at ODEL", merchant: "ODEL", status: "DISABLED" },
    ]),
  ])

  it("matches a container by the text it shows, alone or combined, whatever the spacing or case", () => {
    expect(queryAll(tree, { role: "row", hasText: "Keells" }).map(node => node.id)).toHaveLength(1)
    expect(queryAll(tree, { role: "row", hasText: ["Keells", "HNB"] })).toHaveLength(1)
    expect(queryAll(tree, { role: "row", hasText: ["Keells", "ODEL"] })).toHaveLength(0)
    expect(queryAll(tree, { role: "row", hasText: "keells   SUPER" })).toHaveLength(1)
    expect(queryAll(tree, { role: "row", hasText: "published" }).length).toBeLessThan(queryAll(tree, { role: "row" }).length)
  })

  it("scopes a control to the one record that shows a value", () => {
    const scoped: ElementQuery = { role: "button", within: { role: "row", hasText: "ODEL" } }
    const resolved = resolveQuery(tree, scoped)
    expect(resolved.ok && resolved.node.name).toBe("Up to 25% off at ODEL")
    expect(queryAll(tree, { role: "button", within: { role: "row", hasText: "Keells" } }).map(node => node.name)).toEqual(["20% off at Keells Super"])
    expect(queryAll(tree, { role: "button", within: { role: "row", hasText: ["Keells", "ODEL"] } })).toEqual([])
  })

  it("does not treat a numeric title as a prefix of a longer numbered title", () => {
    const feed = document([
      el("list", [
        button("Activity item 1, 1 min ago"),
        button("Activity item 11, 11 min ago"),
      ], { name: "Activity feed" }),
    ])
    expect(queryAll(feed, { role: "button", hasText: "Activity item 1" }).map(node => node.name)).toEqual(["Activity item 1, 1 min ago"])
    expect(queryAll(feed, { role: "button", hasText: "Activity item 11" }).map(node => node.name)).toEqual(["Activity item 11, 11 min ago"])
  })

  it("does not invent a longer numbered title by gluing neighbouring text pieces", () => {
    const feed = document([
      el("list", [
        el("button", [text("Activity item 1"), text("1 min ago")], { name: "Activity item 1, 1 min ago", clickable: true }),
        el("button", [text("Activity item 2"), text("2 min ago")], { name: "Activity item 2, 2 min ago", clickable: true }),
      ], { name: "Activity feed" }),
    ])
    expect(queryAll(feed, { role: "button", hasText: "Activity item 1" }).map(node => node.name)).toEqual(["Activity item 1, 1 min ago"])
    expect(queryAll(feed, { role: "button", hasText: "Activity item 11" })).toEqual([])
    expect(resolveQuery(feed, { role: "button", hasText: "Activity item 11" }).ok).toBe(false)
  })

  it("returns the innermost element for an unscoped contained-text query", () => {
    const found = queryAll(tree, { hasText: "Keells Super" })
    expect(found.length).toBeGreaterThan(0)
    expect(found.some(node => node.role === "document" || node.role === "table")).toBe(false)
  })
})

describe("rows standing in for content and page chrome", () => {
  const stateTable = (message: string) =>
    document([
      el("table", [
        row(["Bank", "Title", "Status"].map(columnheader)),
        row([cell([generic([], { text: message })])]),
      ], { name: "Offer list" }),
    ])

  it("does not read a loading or empty-result notice as a record", () => {
    expect(discoverCollections(stateTable("Loading merchants"))).toEqual([])
    expect(discoverCollections(stateTable("No duplicate candidates."))).toEqual([])
    // A one-row table whose row has the table's cells is a real record.
    const real = document([
      el("table", [
        row(["Bank", "Title", "Status"].map(columnheader)),
        row([cell([generic([], { text: "HNB" })], "HNB"), cell([generic([], { text: "20% off at Keells Super" })], "20% off at Keells Super"), cell([generic([], { text: "PUBLISHED" })], "PUBLISHED")]),
      ], { name: "Recent runs" }),
    ])
    expect(discoverCollections(real)[0]?.records).toHaveLength(1)
  })

  it("does not let a navigation entry named like the record stand for its detail", () => {
    const listing = document([offerTable("Offer list", [{ bank: "HNB", title: "Merchants", merchant: "Store", status: "PUBLISHED" }])])
    const [real] = discoverCollections(listing)[0]!.records
    const detailWithSidebar = document([
      el("navigation", [el("list", [el("listitem", [link("Merchants")])])]),
      el("heading", [text("Something else")], { name: "Something else" }),
      text("Bank: HNB"),
    ])
    // The sidebar links to "Merchants" on every page; that is not this record's detail.
    expect(detailShowsRecord(detailWithSidebar, real!).shown).toBe(false)
  })
})
