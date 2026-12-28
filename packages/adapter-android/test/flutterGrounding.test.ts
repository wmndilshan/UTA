import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"
import {
  detailShowsRecord,
  discoverCollections,
  flatten,
  recordContainerQuery,
  recordOpenQuery,
  resolveQuery,
} from "@uta/core"
import { HIERARCHY_FALLBACK_PATH, parseUiAutomatorDump, readUiHierarchy } from "../src"

const fixture = (name: string): string => readFileSync(fileURLToPath(new URL(`../../../fixtures/android/${name}`, import.meta.url)), "utf8")

describe("Flutter list grounding (semantics trees as a device dumps them)", () => {
  const offers = parseUiAutomatorDump(fixture("flutter-offers-dump.txt"))
  const detail = parseUiAutomatorDump(fixture("flutter-offer-detail-dump.txt"))

  it("keeps Sinhala labels and multi-line tab names exactly as the device reports them", () => {
    const names = flatten(offers.root).map(node => node.name ?? "")
    expect(names).toContain("ගවේෂණය")
    expect(names).toContain("දීමනා 1084")
    // The bottom navigation tab label is two lines, composed as the accessibility node carries it.
    expect(names).toContain("මුල් පිටුව\nටැබ 1කින් 4")
    expect(names.every(name => name === name.normalize("NFC"))).toBe(true)
  })

  it("finds the offer cards, not the filter chips, sort button or bottom tabs", () => {
    const collections = discoverCollections(offers.root)
    expect(collections).toHaveLength(1)
    const cards = collections[0]!
    expect(cards.kind).toBe("cards")
    expect(cards.virtualized).toBe(true)
    expect(cards.records.map(record => record.title)).toEqual([
      "Up to 20% off on Selected items +",
      "Access Natural Water (Pvt) Ltd",
      "කීල්ස් සුපර් ශාඛාවල 15% දක්වා වට්ටම්",
      "Up to 25% off on fashion",
    ])
    expect(cards.records.every(record => record.ambiguity === "none")).toBe(true)
    // The save button nested in a card is a control on that record, never a record of its own.
    const withSave = cards.records.find(record => record.title === "Access Natural Water (Pvt) Ltd")!
    expect(withSave.actions.some(action => action.kind === "control" && action.label === "දීමනාව සුරකින්න")).toBe(true)
    expect(withSave.open).toMatchObject({ kind: "open", basis: "clickable-container" })
    expect(cards.records.some(record => record.title.includes("HNB") || record.title.includes("මුල් පිටුව"))).toBe(false)
  })

  it("opens each card by what it shows, on a fresh observation with different node ids", () => {
    const cards = discoverCollections(offers.root)[0]!
    for (const record of cards.records) {
      const open = recordOpenQuery(record, cards)
      expect(open).toBeDefined()
      const hit = resolveQuery(offers.root, open!)
      expect(hit.ok).toBe(true)
      if (hit.ok) {
        expect(hit.node.role).toBe("button")
        expect(hit.node.name).toContain(record.title)
      }
      expect(resolveQuery(offers.root, recordContainerQuery(record, cards)).ok).toBe(true)
    }
    // The query names the values, not a node id: the same query resolves on a re-parsed dump.
    const reparsed = parseUiAutomatorDump(fixture("flutter-offers-dump.txt"))
    expect(resolveQuery(reparsed.root, recordOpenQuery(cards.records[1]!, cards)!).ok).toBe(true)
  })

  it("recognises the record's detail screen and that it is not the listing", () => {
    const cards = discoverCollections(offers.root)[0]!
    const record = cards.records.find(candidate => candidate.title === "Access Natural Water (Pvt) Ltd")!
    expect(discoverCollections(detail.root)).toEqual([])
    expect(detailShowsRecord(detail.root, record)).toEqual({ shown: true, where: "text", outsideCollection: true })
    const absent = cards.records.find(candidate => candidate.title === "Up to 25% off on fashion")!
    expect(detailShowsRecord(detail.root, absent).shown).toBe(false)
  })
})

describe("resilient hierarchy reads", () => {
  const good = fixture("flutter-offers-dump.txt")
  const refused = "ERROR: could not get idle state."

  it("falls back to a file dump when the tty dump is refused", async () => {
    const calls: string[] = []
    const parsed = await readUiHierarchy({
      toTty: async () => {
        calls.push("tty")
        return refused
      },
      toFile: async path => {
        calls.push(`file:${path}`)
        return good
      },
    }, { sleep: async () => undefined })
    expect(calls).toEqual(["tty", `file:${HIERARCHY_FALLBACK_PATH}`])
    expect(flatten(parsed.root).some(node => node.name === "ගවේෂණය")).toBe(true)
  })

  it("retries with growing backoff and reports each failed try", async () => {
    let ttyCalls = 0
    const sleeps: number[] = []
    const retries: number[] = []
    const parsed = await readUiHierarchy({
      toTty: async () => {
        ttyCalls++
        return ttyCalls === 1 ? "" : good
      },
      toFile: async () => "",
    }, {
      baseDelayMs: 300,
      sleep: async ms => { sleeps.push(ms) },
      onRetry: attempt => { retries.push(attempt) },
    })
    expect(parsed.nodeCount).toBeGreaterThan(10)
    expect(sleeps).toEqual([300])
    expect(retries).toEqual([1])
  })

  it("fails as a driver problem, naming the attempts, when every dump is refused", async () => {
    const calls: string[] = []
    const sleeps: number[] = []
    await expect(readUiHierarchy({
      toTty: async () => { calls.push("tty"); return refused },
      toFile: async () => { calls.push("file"); return refused },
    }, {
      attempts: 3,
      baseDelayMs: 250,
      sleep: async ms => { sleeps.push(ms) },
    })).rejects.toThrow(/hierarchy unavailable after 3 attempt/i)
    expect(calls).toEqual(["tty", "file", "tty", "file", "tty", "file"])
    expect(sleeps).toEqual([250, 500])
  })
})
