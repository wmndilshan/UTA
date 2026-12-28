import { describe, expect, it } from "vitest"
import {
  isPlaceholderValue,
  isWeakIdentityValue,
  normalizeText,
  primaryLabel,
  splitMergedLabel,
  textEquals,
  textKey,
  textLines,
  textSegments,
} from "../src/semantics"
import type { UiNode } from "../src/ui"

const leaf = (id: string, role: string, text?: string): UiNode => ({ id, role, name: text, enabled: true, children: [] })
const node = (id: string, role: string, children: UiNode[], extra: Partial<UiNode> = {}): UiNode => ({ id, role, enabled: true, children, ...extra })

describe("text semantics", () => {
  it("compares text that reads the same whatever its Unicode form or spacing", () => {
    // "ක්" written as one precomposed character or as base + sign
    const precomposed = "\u0D9A\u0DCA\u0D91"
    expect(textEquals(precomposed, precomposed)).toBe(true)
    expect(textKey("  HNB   ·\tColombo ")).toBe("hnb · colombo")
    expect(normalizeText("  PickMe\u00a0Pass ")).toBe("PickMe Pass")
    expect(textEquals("", "")).toBe(false)
  })

  it("keeps Sinhala and other scripts intact", () => {
    expect(textKey("ගවේෂණය")).toBe("ගවේෂණය")
    expect(textKey("KalU’s Hideaway")).toBe("kalu’s hideaway")
  })

  it("reads a multi-line accessible name by its first line and keeps the rest as hints", () => {
    expect(textLines("මුල් පිටුව\nටැබ 1කින් 4")).toEqual(["මුල් පිටුව", "ටැබ 1කින් 4"])
    expect(primaryLabel(leaf("t", "button", "ගවේෂණය\nටැබ 2කින් 4"))).toBe("ගවේෂණය")
    expect(primaryLabel(leaf("b", "button", "Save"))).toBe("Save")
    expect(primaryLabel(leaf("e", "button"))).toBe("")
  })

  it("collects the pieces of text in reading order without a parent repeating a child", () => {
    const cell = node("td", "cell", [leaf("s", "text", "Disabled sample offer")], { name: "Disabled sample offer" })
    expect(textSegments(cell)).toEqual(["Disabled sample offer"])
    const row = node("tr", "row", [
      cell,
      node("td2", "cell", [leaf("s2", "text", "Disabled Store")], { name: "Disabled Store" }),
    ])
    expect(textSegments(row)).toEqual(["Disabled sample offer", "Disabled Store"])
  })

  it("keeps finer pieces when a name merely joins its children", () => {
    const cell = node("td", "cell", [leaf("a", "text", "Weekend flash deals are live"), leaf("b", "text", "30% off dining more.")], {
      name: "Weekend flash deals are live 30% off dining more.",
    })
    expect(textSegments(cell)).toEqual(["Weekend flash deals are live", "30% off dining more."])
  })

  it("splits a merged semantics label into its values", () => {
    expect(splitMergedLabel("PickMe Pass, 100% Cashback on PickMe Pass, 100% වට්ටමක්")).toEqual([
      "PickMe Pass",
      "100% Cashback on PickMe Pass",
      "100% වට්ටමක්",
    ])
    expect(splitMergedLabel("වලංගු දිනය 2026 දෙසැ 31 · දින 3ක් ඉතිරියි")).toEqual(["වලංගු දිනය 2026 දෙසැ 31", "දින 3ක් ඉතිරියි"])
    expect(splitMergedLabel("Up to 20% off on Selected items")).toEqual(["Up to 20% off on Selected items"])
  })

  it("recognises placeholders and values too weak to identify a record", () => {
    for (const value of ["", "—", "-", "–", "N/A", "n/a", "none", "null"]) expect(isPlaceholderValue(value)).toBe(true)
    for (const value of ["BOC", "0", "5"]) expect(isPlaceholderValue(value)).toBe(false)
    for (const value of ["—", "1", "12%", "5", "ab", "2026/01/02"]) expect(isWeakIdentityValue(value)).toBe(true)
    for (const value of ["BOC", "Keells Super", "HNB"]) expect(isWeakIdentityValue(value)).toBe(false)
  })
})

describe("state messages", () => {
  it("separates loading and empty-result notices from record titles", async () => {
    const { isStateMessage, isLoadingScreen } = await import("../src/semantics")
    for (const message of ["Loading merchants", "Loading banners…", "No duplicate candidates.", "No records found", "No results yet"]) {
      expect(isStateMessage(message)).toBe(true)
    }
    for (const title of ["20% off at Keells Super", "Merchants", "No Brand Cola 10% off", "Keells Super"]) {
      expect(isStateMessage(title)).toBe(false)
    }
    const loading = { id: "r", role: "document", enabled: true, children: [{ id: "t", role: "text", enabled: true, text: "Loading merchants", children: [] }] }
    const loaded = { id: "r", role: "document", enabled: true, children: [{ id: "t", role: "text", enabled: true, text: "Merchants", children: [] }] }
    expect(isLoadingScreen(loading)).toBe(true)
    expect(isLoadingScreen(loaded)).toBe(false)
  })
})
