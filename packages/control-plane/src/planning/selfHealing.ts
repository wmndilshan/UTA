import {
  describeQuery,
  flatten,
  isDestructiveLabel,
  isInteractive,
  labelOf,
  queryAll,
  scoreCandidate,
  type ElementQuery,
  type Observation,
  type UiNode,
} from "@uta/core"

export type HealingStrategy =
  | "same_container"
  | "semantic_role_proximity"
  | "normalized_text"
  | "fuzzy_similarity"
  | "fuzzy_text"

export interface SelfHealingAuditEntry {
  originalQuery: ElementQuery
  healedQuery: ElementQuery
  strategy: HealingStrategy
  confidence: number
  rationale: string
  healedNodeId: string
  verified: boolean
}

export type FalseHealingGate =
  | "gate_1_destructive_intent"
  | "gate_2_role_conflict"
  | "gate_3_ambiguity"

export interface FalseHealingDecision {
  allowed: boolean
  gate?: FalseHealingGate
  reason?: string
}

export type SelfHealingStatus = "healed" | "rejected" | "not_found"

export interface SelfHealingResult {
  status: SelfHealingStatus
  healed: boolean
  node?: UiNode
  healedNode?: UiNode
  healedQuery?: ElementQuery
  confidence?: number
  auditEntry?: SelfHealingAuditEntry
  audit?: SelfHealingAuditEntry
  gate?: FalseHealingGate
  reason?: string
}

/**
 * Validates a potential healing candidate against strict safety gates:
 * - Gate 1: Opposing Destructive Intent (cannot heal non-destructive target to destructive button)
 * - Gate 2: Semantic Role Conflict (cannot heal across incompatible widget roles)
 * - Gate 3: Ambiguity Check (cannot heal when competing candidates have similar scores)
 */
export function preventFalseHealing(
  targetLabel: string,
  targetRole: string | undefined,
  candidates: { node: UiNode; score: number }[]
): FalseHealingDecision {
  if (candidates.length === 0) {
    return { allowed: false, reason: "No candidates to evaluate" }
  }

  const best = candidates[0]!

  // Gate 1: Opposing Destructive Intent
  const originalWasDestructive = isDestructiveLabel(targetLabel)
  const candidateIsDestructive = isDestructiveLabel(labelOf(best.node))
  if (!originalWasDestructive && candidateIsDestructive) {
    return {
      allowed: false,
      gate: "gate_1_destructive_intent",
      reason: `False healing rejected: candidate "${labelOf(best.node)}" is destructive but original target was not`,
    }
  }

  // Gate 2: Semantic Role Conflict
  if (targetRole && best.node.role !== targetRole) {
    const compatibleButtons = ["button", "link", "menuitem"].includes(targetRole) && ["button", "link", "menuitem"].includes(best.node.role)
    const compatibleInputs = ["textbox", "combobox", "searchbox"].includes(targetRole) && ["textbox", "combobox", "searchbox"].includes(best.node.role)
    if (!compatibleButtons && !compatibleInputs) {
      return {
        allowed: false,
        gate: "gate_2_role_conflict",
        reason: `False healing rejected: role mismatch (${targetRole} != ${best.node.role})`,
      }
    }
  }

  // Gate 3: Ambiguity Check
  if (candidates.length > 1) {
    const second = candidates[1]!
    if (Math.abs(best.score - second.score) < 0.08) {
      return {
        allowed: false,
        gate: "gate_3_ambiguity",
        reason: `False healing rejected: ambiguous candidates "${labelOf(best.node)}" (${Math.round(best.score * 100)}%) vs "${labelOf(second.node)}" (${Math.round(second.score * 100)}%)`,
      }
    }
  }

  return { allowed: true }
}

function stringSimilarity(s1: string, s2: string): number {
  const a = s1.toLowerCase().trim()
  const b = s2.toLowerCase().trim()
  if (a === b) return 1.0
  if (a.includes(b) || b.includes(a)) {
    return Math.min(a.length, b.length) / Math.max(a.length, b.length)
  }
  // Levenshtein distance
  const matrix: number[][] = []
  for (let i = 0; i <= b.length; i++) matrix[i] = [i]
  for (let j = 0; j <= a.length; j++) matrix[0]![j] = j
  for (let i = 1; i <= b.length; i++) {
    for (let j = 1; j <= a.length; j++) {
      if (b.charAt(i - 1) === a.charAt(j - 1)) {
        matrix[i]![j] = matrix[i - 1]![j - 1]!
      } else {
        matrix[i]![j] = Math.min(
          matrix[i - 1]![j - 1]! + 1,
          matrix[i]![j - 1]! + 1,
          matrix[i - 1]![j]! + 1
        )
      }
    }
  }
  const dist = matrix[b.length]![a.length]!
  return Math.max(0, 1 - dist / Math.max(a.length, b.length))
}

/**
 * Attempts self-healing for an element query that failed normal resolution.
 * Applies multi-tier recovery strategies while strictly preventing false healing:
 * - Refuses healing to conflicting or opposing semantic roles.
 * - Refuses healing non-destructive targets to destructive buttons.
 * - Refuses healing when ambiguous competing candidates exist.
 */
export function attemptSelfHealing(
  query: ElementQuery,
  observation: Observation,
  expectedRole?: string
): SelfHealingResult {
  const root = observation.root
  const allNodes = flatten(root).filter(n => !n.bounds || (n.bounds.width > 0 && n.bounds.height > 0))
  const targetLabel = (query.name || query.text || query.testId || "").toLowerCase().trim()

  if (!targetLabel) {
    return { status: "not_found", healed: false, reason: "Query contains no label or text to heal" }
  }

  // A query scoped to one record (by the text it shows, or to a container) names one specific
  // thing. A merely similar label there is a different record, not this one under a new name,
  // so only an exact match inside the same scope may heal it.
  const scoped = Boolean(query.within || query.hasText)
  const scope = query.within ? new Set(queryAll(root, query.within).flatMap(node => flatten(node).map(part => part.id))) : undefined
  const inScope = (node: UiNode): boolean => !scope || scope.has(node.id)

  const role = query.role ?? expectedRole
  const candidates: { node: UiNode; score: number; strategy: SelfHealingAuditEntry["strategy"]; rationale: string }[] = []

  // 1. Normalized Text Matching (stripping badges, whitespace, punctuation)
  const normalizedTarget = targetLabel.replace(/[\d\W_]+/g, "")
  if (normalizedTarget.length >= 3) {
    for (const node of allNodes) {
      if (!inScope(node)) continue
      if (!isInteractive(node) && node.role !== "button" && node.role !== "link") continue
      const nodeLabel = labelOf(node).toLowerCase().trim()
      const normNodeLabel = nodeLabel.replace(/[\d\W_]+/g, "")
      if (normNodeLabel === normalizedTarget) {
        candidates.push({
          node,
          score: 0.9,
          strategy: "normalized_text",
          rationale: `Normalized text match "${nodeLabel}" ≈ "${targetLabel}" (ignored badges/punctuation)`,
        })
      }
    }
  }

  // 2. Semantic Role + Proximity / Substring Search
  if (!scoped && candidates.length === 0 && role) {
    for (const node of allNodes) {
      if (node.role !== role) continue
      const nodeLabel = labelOf(node).toLowerCase().trim()
      if (nodeLabel && (nodeLabel.includes(targetLabel) || targetLabel.includes(nodeLabel))) {
        candidates.push({
          node,
          score: 0.85,
          strategy: "semantic_role_proximity",
          rationale: `Matching role "${role}" with substring label "${nodeLabel}"`,
        })
      }
    }
  }

  // 3. High-Threshold Fuzzy Similarity
  if (!scoped && candidates.length === 0) {
    for (const node of allNodes) {
      if (!isInteractive(node) && node.role !== "button" && node.role !== "link" && node.role !== "textbox") continue
      const nodeLabel = labelOf(node).toLowerCase().trim()
      if (!nodeLabel) continue
      const sim = stringSimilarity(nodeLabel, targetLabel)
      if (sim >= 0.75) {
        candidates.push({
          node,
          score: sim,
          strategy: "fuzzy_similarity",
          rationale: `Fuzzy string similarity ${Math.round(sim * 100)}% between "${nodeLabel}" and "${targetLabel}"`,
        })
      }
    }
  }

  if (candidates.length === 0) {
    return { status: "not_found", healed: false, reason: `No self-healing candidates found for ${describeQuery(query)}` }
  }

  // Sort descending by score
  candidates.sort((a, b) => b.score - a.score)
  const best = candidates[0]!

  // --- FALSE HEALING PREVENTION GATES ---
  const decision = preventFalseHealing(targetLabel, role, candidates)
  if (!decision.allowed) {
    return {
      status: "rejected",
      healed: false,
      gate: decision.gate,
      reason: decision.reason,
      node: best.node,
      healedNode: best.node,
    }
  }

  const healedQuery: ElementQuery = best.node.testId
    ? { testId: best.node.testId }
    : { role: best.node.role, name: labelOf(best.node) }

  const auditEntry: SelfHealingAuditEntry = {
    originalQuery: query,
    healedQuery,
    strategy: best.strategy,
    confidence: best.score,
    rationale: best.rationale,
    healedNodeId: best.node.id,
    verified: false,
  }

  return {
    status: "healed",
    healed: true,
    node: best.node,
    healedNode: best.node,
    healedQuery,
    confidence: best.score,
    auditEntry,
    audit: auditEntry,
  }
}
