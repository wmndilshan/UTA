import { z } from "zod"
import { flatten, labelOf, type UiNode } from "./ui"
import { containsBounded, primaryLabel, squashText, textKey } from "./semantics"

/**
 * Platform-neutral way to name an element. Test cases and the planner speak in
 * queries; the control plane resolves them against a fresh snapshot into an
 * ElementRef before anything reaches a driver.
 */
export interface ElementQuery {
  testId?: string
  resourceId?: string
  role?: string
  /** Accessible name, case-insensitive. A multi-line name matches by its first line. */
  name?: string
  /** Substring match over the element's own name, text and value, case-insensitive. */
  text?: string
  /**
   * Substring match over everything readable inside the element, case-insensitive and
   * spacing-insensitive; several strings must all be present. This is how a record container
   * (a table row, a card) is told from its neighbours by the values it shows.
   */
  hasText?: string | string[]
  /** Pick the nth match (0-based) when several elements match. */
  index?: number
  within?: ElementQuery
}

export const ElementQuerySchema: z.ZodType<ElementQuery> = z.lazy(() =>
  z.object({
    testId: z.string().optional(),
    resourceId: z.string().optional(),
    role: z.string().optional(),
    name: z.string().optional(),
    text: z.string().optional(),
    hasText: z.union([z.string().min(1), z.array(z.string().min(1)).min(1)]).optional(),
    index: z.number().int().min(0).optional(),
    within: ElementQuerySchema.optional(),
  }).refine(
    query => Boolean(query.testId || query.resourceId || query.role || query.name || query.text || query.hasText),
    { message: "an element query needs at least one of testId, resourceId, role, name, text or hasText" },
  ),
)

export const ElementRef = z.object({
  snapshotId: z.string(),
  elementId: z.string(),
})
export type ElementRef = z.infer<typeof ElementRef>

/** Unicode-normalised, case-folded, whitespace-collapsed: text that reads the same compares equal. */
const norm = (value: string | undefined): string => textKey(value).replace(/\s+/g, " ")

function testIdMatches(node: UiNode, wanted: string): boolean {
  const id = node.testId ?? ""
  // Android resource ids are "pkg:id/name"; accept the short name too.
  return id === wanted || id.endsWith(`:id/${wanted}`)
}

/**
 * Piece boundary inside a subtree haystack. Squashing removes spaces, so two neighbouring
 * values must not be glued: "Activity item 1" next to "1 min ago" would otherwise read as
 * "Activity item 11".
 */
const TEXT_PIECE = "\u0001"

function hasTextMatches(haystack: string, wanted: string | string[]): boolean {
  const needles = (Array.isArray(wanted) ? wanted : [wanted]).map(needle => squashText(needle).toLowerCase())
  return needles.every(needle => containsBounded(haystack, needle))
}

const subtreeKey = (node: UiNode): string => squashText([node.name, node.text, node.value].filter(Boolean).join(" ")).toLowerCase()

export function nodeMatches(node: UiNode, query: ElementQuery, subtree?: string): boolean {
  if (query.testId && !testIdMatches(node, query.testId)) return false
  if (query.resourceId && node.resourceId !== query.resourceId && !(node.resourceId ?? "").endsWith(`/${query.resourceId}`)) return false
  if (query.role && norm(node.role) !== norm(query.role)) return false
  if (query.name) {
    const wanted = norm(query.name)
    if (norm(node.name) !== wanted && norm(labelOf(node)) !== wanted && norm(primaryLabel(node)) !== wanted) return false
  }
  if (query.text) {
    const haystack = norm([node.name, node.text, node.value, node.placeholder].filter(Boolean).join(" "))
    if (!containsBounded(haystack, norm(query.text))) return false
  }
  if (query.hasText && !hasTextMatches(subtree ?? subtreeKey(node), query.hasText)) return false
  return true
}

function descendants(node: UiNode): UiNode[] {
  return flatten(node).slice(1)
}

/**
 * Readable text inside every element, computed once per query: matching by contained text
 * would otherwise walk each subtree for every node on screen.
 */
function subtreeIndex(nodes: UiNode[]): Map<string, string> {
  const index = new Map<string, string>()
  const walk = (node: UiNode): string => {
    const pieces = [subtreeKey(node), ...node.children.map(walk)].filter(Boolean)
    const whole = pieces.join(TEXT_PIECE)
    index.set(node.id, whole)
    return whole
  }
  for (const node of nodes) walk(node)
  return index
}

/**
 * Returns every node matching the query, deepest-first for text queries so a
 * button wins over the container that merely contains its label.
 */
export function queryAll(root: UiNode, query: ElementQuery): UiNode[] {
  const scopes = query.within ? queryAll(root, query.within) : [root]
  const seen = new Set<string>()
  const matches: UiNode[] = []
  const subtrees = query.hasText ? subtreeIndex(scopes) : undefined
  for (const scope of scopes) {
    const pool = query.within ? descendants(scope) : flatten(scope)
    for (const node of pool) {
      if (!seen.has(node.id) && nodeMatches(node, query, subtrees?.get(node.id))) {
        seen.add(node.id)
        matches.push(node)
      }
    }
  }
  if ((query.text || query.hasText) && !query.role && !query.testId) {
    // Drop ancestors whose only reason to match is a matching descendant.
    return matches.filter(candidate => !matches.some(other => other !== candidate && descendants(candidate).includes(other)))
  }
  return matches
}

export interface CandidateScore {
  node: UiNode
  score: number
  reasons: string[]
}

export function scoreCandidate(node: UiNode, query: ElementQuery): CandidateScore {
  let score = 0
  const reasons: string[] = []

  // 1. Exact ID
  if (query.testId && node.testId === query.testId) {
    score += 100
    reasons.push("exact testId")
  } else if (query.testId && testIdMatches(node, query.testId)) {
    score += 80
    reasons.push("suffix testId")
  }

  if (query.resourceId && node.resourceId === query.resourceId) {
    score += 100
    reasons.push("exact resourceId")
  }

  // 2. Role agreement
  if (query.role && norm(node.role) === norm(query.role)) {
    score += 40
    reasons.push("role match")
  }

  // 3. Name & Label
  if (query.name) {
    if (norm(node.name) === norm(query.name)) {
      score += 50
      reasons.push("exact name")
    } else if (norm(labelOf(node)) === norm(query.name)) {
      score += 40
      reasons.push("exact label")
    } else if (norm(labelOf(node)).includes(norm(query.name))) {
      score += 20
      reasons.push("partial name")
    }
  }

  if (query.text) {
    if (norm(labelOf(node)) === norm(query.text)) {
      score += 45
      reasons.push("exact text")
    } else if (node.text && norm(node.text) === norm(query.text)) {
      score += 40
      reasons.push("node text match")
    } else if (node.placeholder && norm(node.placeholder) === norm(query.text)) {
      score += 30
      reasons.push("placeholder match")
    } else {
      score += 15
      reasons.push("substring text")
    }
  }

  if (query.hasText) {
    const whole = subtreeKey(node)
    const needles = Array.isArray(query.hasText) ? query.hasText : [query.hasText]
    // The element shows exactly the wanted values, not they among others.
    if (needles.every(needle => whole === squashText(needle))) {
      score += 45
      reasons.push("exact contained text")
    } else {
      score += 15
      reasons.push("contains text")
    }
  }

  // 4. Actionability & Visibility
  const isAction = node.clickable || ["button", "link", "textbox", "checkbox", "radio", "switch", "tab", "menuitem", "searchbox", "combobox"].includes(node.role)
  if (isAction) {
    score += 25
    reasons.push("actionable")
  }

  if (node.enabled) {
    score += 10
  } else {
    score -= 40
    reasons.push("disabled penalty")
  }

  if (node.bounds && node.bounds.width > 0 && node.bounds.height > 0) {
    score += 15
  } else if (node.bounds && (node.bounds.width === 0 || node.bounds.height === 0)) {
    score -= 30
    reasons.push("zero size penalty")
  }

  return { node, score, reasons }
}

export type QueryResolution =
  | { ok: true; node: UiNode; candidates: number; score?: number; confidence?: "high" | "medium" }
  | { ok: false; reason: "not_found" | "ambiguous"; candidates: UiNode[]; topScores?: { id: string; score: number }[] }

export function resolveQuery(root: UiNode, query: ElementQuery): QueryResolution {
  const matches = queryAll(root, query)
  if (query.index !== undefined) {
    const node = matches[query.index]
    return node ? { ok: true, node, candidates: matches.length } : { ok: false, reason: "not_found", candidates: matches }
  }
  if (matches.length === 0) return { ok: false, reason: "not_found", candidates: [] }
  if (matches.length === 1) return { ok: true, node: matches[0]!, candidates: 1, confidence: "high" }

  // Several matches: evaluate candidate ranking scores
  const scored = matches.map(m => scoreCandidate(m, query)).sort((a, b) => b.score - a.score)
  if (scored.length > 1 && (scored[0]!.score - scored[1]!.score >= 25)) {
    return { ok: true, node: scored[0]!.node, candidates: matches.length, score: scored[0]!.score, confidence: "high" }
  }

  // Prefer an exact test id, then an exact label, then a single interactive one.
  const exact = query.testId ? matches.filter(node => node.testId === query.testId) : []
  if (exact.length === 1) return { ok: true, node: exact[0]!, candidates: matches.length, confidence: "high" }
  if (query.text) {
    const exactLabel = matches.filter(node => norm(labelOf(node)) === norm(query.text))
    if (exactLabel.length === 1) return { ok: true, node: exactLabel[0]!, candidates: matches.length, confidence: "high" }
  }
  const isAction = (node: UiNode) => node.clickable || ["button", "link", "textbox", "checkbox", "radio", "switch", "tab", "menuitem", "searchbox", "combobox"].includes(node.role)
  const interactive = matches.filter(isAction)
  if (interactive.length === 1) return { ok: true, node: interactive[0]!, candidates: matches.length, confidence: "medium" }
  // <button><span>Label</span></button>: the span repeats the button's label; act on the button.
  const outermost = interactive.filter(node => !interactive.some(other => other !== node && descendants(other).includes(node)))
  if (outermost.length === 1) return { ok: true, node: outermost[0]!, candidates: matches.length, confidence: "medium" }

  return {
    ok: false,
    reason: "ambiguous",
    candidates: matches,
    topScores: scored.slice(0, 5).map(s => ({ id: s.node.id, score: s.score })),
  }
}

export function describeQuery(query: ElementQuery): string {
  const parts: string[] = []
  if (query.testId) parts.push(`testId=${query.testId}`)
  if (query.resourceId) parts.push(`resourceId=${query.resourceId}`)
  if (query.role) parts.push(`role=${query.role}`)
  if (query.name) parts.push(`name="${query.name}"`)
  if (query.text) parts.push(`text~"${query.text}"`)
  if (query.hasText) {
    const needles = Array.isArray(query.hasText) ? query.hasText : [query.hasText]
    parts.push(`hasText~"${needles[0]}"${needles.length > 1 ? ` (+${needles.length - 1})` : ""}`)
  }
  if (query.index !== undefined) parts.push(`#${query.index}`)
  const self = parts.join(" ")
  return query.within ? `${self} within (${describeQuery(query.within)})` : self
}
