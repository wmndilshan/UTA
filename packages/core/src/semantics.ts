import { flatten, labelOf, type UiNode } from "./ui"

/**
 * Text semantics shared by every platform. Labels arrive as Sinhala, English or any other
 * script, composed in either Unicode form, with hints appended on further lines; nothing here
 * may assume ASCII, a language, or a single-line label.
 */

/** Canonical Unicode form with collapsed whitespace: text that reads the same compares equal. */
export function normalizeText(value: string | undefined): string {
  return (value ?? "").normalize("NFC").replace(/[ \t\r\f\v\u00a0]+/g, " ").trim()
}

/** Case-folded matching key. Scripts without letter case are unaffected by folding. */
export function textKey(value: string | undefined): string {
  return normalizeText(value).toLowerCase()
}

export function textEquals(a: string | undefined, b: string | undefined): boolean {
  const key = textKey(a)
  return key !== "" && key === textKey(b)
}

/** Matching form that ignores all spacing, so "HNB  ·  Colombo" meets "HNB · Colombo". */
export function squashText(value: string | undefined): string {
  return (value ?? "").normalize("NFC").replace(/\s+/g, "")
}

/** The lines of a label, normalized and without empties. */
export function textLines(value: string | undefined): string[] {
  return (value ?? "")
    .normalize("NFC")
    .split(/\r?\n/)
    .map(normalizeText)
    .filter(Boolean)
}

/**
 * The name a person would give this element. A multi-line accessible label carries its name on
 * the first line and hints after it (Flutter: "ගවේෂණය\nටැබ 2කින් 4" — "Explore", "Tab 2 of 4"),
 * so only that line is the name.
 */
export function primaryLabel(node: UiNode): string {
  return textLines(labelOf(node))[0] ?? ""
}

/**
 * The distinct pieces of text a person reads inside a subtree, in reading order. A parent that
 * merely repeats its children adds nothing; a parent whose label merges its children (a joined
 * cell name, a Flutter semantics node) replaces them, so the finest useful pieces win.
 */
export function textSegments(node: UiNode): string[] {
  return segmentsOf(node)
}

function segmentsOf(node: UiNode): string[] {
  const fromChildren = node.children.flatMap(segmentsOf)
  const own = textLines([node.name, node.text, node.value].filter(Boolean).join("\n")).filter(
    (line, index, all) => all.indexOf(line) === index,
  )
  if (own.length === 0) return fromChildren
  const ownSquash = own.map(squashText).join("")
  const childSquash = fromChildren.map(squashText).join("")
  if (ownSquash && childSquash.includes(ownSquash)) return fromChildren
  if (childSquash && ownSquash.includes(childSquash)) return own
  return [...own, ...fromChildren.filter(piece => !ownSquash.includes(squashText(piece)))]
}

/** Subtree text as one string; pieces are separated by newlines. */
export function subtreeText(node: UiNode): string {
  return textSegments(node).join("\n")
}

/**
 * Splits a label that merges several values into its values. Flutter merges a card's title,
 * merchant and badge into one semantics label; lists and tables do the same with separators.
 */
export function splitMergedLabel(text: string): string[] {
  return text
    .split(/, | · |\s[|•]\s|\s—\s/)
    .map(normalizeText)
    .filter(Boolean)
}

/** Values that stand in for absent data. They identify nothing and assert nothing. */
export function isPlaceholderValue(value: string | undefined): boolean {
  const key = textKey(value)
  return key === "" || /^[-—–]+$/.test(key) || /^(n\/a|na|null|none|nil|undefined|-|\?+)$/.test(key)
}

/**
 * A message standing in for content: a loading line ("Loading merchants") or an empty-result
 * notice ("No duplicate candidates."). Never a record's title; a table showing one has no rows yet.
 */
export function isStateMessage(value: string | undefined): boolean {
  const text = normalizeText(value)
  if (!text || text.length > 80) return false
  if (/^(loading|fetching|searching|please wait|saving)\b/i.test(text)) return true
  if (/^no (data|results?|records?|items?|entries|duplicates?|candidates?|duplicate candidates?|matches)\b\.?$/i.test(text)) return true
  return /^(no|nothing|none|zero)\b[^.!?]{0,60}$/i.test(text) &&
    /\b(found|available|yet|here|match|matches|result|results|record|records|data|items|entries|duplicates?|candidates?)\b/i.test(text)
}

/** Whether a screen is still showing a loading message instead of its content. */
export function isLoadingScreen(root: UiNode): boolean {
  return flatten(root).some(node => {
    if (node.role === "progressbar") return true
    return [node.name, node.text].some(value => Boolean(value) && /^(loading|fetching|please wait)\b/i.test(normalizeText(value)))
  })
}

/**
 * Values too weak to tell one record from another even where they are technically unique:
 * a lone digit, a lone sign, or a single short token.
 */
export function isWeakIdentityValue(value: string | undefined): boolean {
  const text = normalizeText(value)
  return isPlaceholderValue(text) || text.length < 3 || /^[\d\s.,%+\-–—:/]+$/.test(text)
}
