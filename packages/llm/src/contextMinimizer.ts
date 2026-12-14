import { flatten, isInteractive, type UiNode } from "@uta/core"

export interface MinimizedElement {
  id: string
  role: string
  name?: string
  text?: string
  value?: string
  bounds?: { x: number; y: number; width: number; height: number }
  enabled?: boolean
  selected?: boolean
  score?: number
}

export interface ContextMinimizationOptions {
  /** Maximum number of elements to include in minimized output (default: 60) */
  maxElements?: number
  /** Focus objective / query string to score relevance against */
  objective?: string
  /** Include non-interactive text elements (headings, labels, alerts) */
  includeTextContent?: boolean
}

export interface MinimizedContextResult {
  elements: MinimizedElement[]
  totalNodesOriginal: number
  retainedNodesCount: number
  reductionPercentage: number
  summary: string
}

/**
 * Filters large accessibility trees into compact, high-signal element lists for LLMs.
 * Prioritizes interactive elements, form controls, active alerts/dialogs, and elements
 * matching the user's objective terms. Reduces token usage typically by 70-90%.
 */
export function selectRelevantContext(
  root: UiNode,
  options: ContextMinimizationOptions = {}
): MinimizedContextResult {
  const maxElements = options.maxElements ?? 60
  const allNodes = flatten(root)
  const totalNodesOriginal = allNodes.length

  const objectiveTerms = (options.objective ?? "")
    .toLowerCase()
    .split(/\s+/)
    .filter(t => t.length > 2)

  const candidates: MinimizedElement[] = []

  for (const node of allNodes) {
    const isInter = isInteractive(node)
    const isHeadingOrAlert = ["heading", "alert", "dialog", "status", "banner"].includes(node.role)
    const hasText = Boolean(node.name || node.text || node.value)

    if (!isInter && !isHeadingOrAlert && (!options.includeTextContent || !hasText)) {
      continue
    }

    let score = 0
    if (isInter) score += 20
    if (node.enabled) score += 10
    if (isHeadingOrAlert) score += 15

    const combinedText = [node.name, node.text, node.value, node.testId].filter(Boolean).join(" ").toLowerCase()

    for (const term of objectiveTerms) {
      if (combinedText.includes(term)) {
        score += 30
      }
    }

    candidates.push({
      id: node.id,
      role: node.role,
      name: node.name,
      text: node.text,
      value: node.value,
      bounds: node.bounds,
      enabled: node.enabled,
      selected: node.selected,
      score,
    })
  }

  // Sort descending by relevance score
  candidates.sort((a, b) => (b.score ?? 0) - (a.score ?? 0))
  const elements = candidates.slice(0, maxElements)
  const retainedNodesCount = elements.length
  const reductionPercentage = totalNodesOriginal > 0
    ? Math.round(((totalNodesOriginal - retainedNodesCount) / totalNodesOriginal) * 100)
    : 0

  const summary = `Retained ${retainedNodesCount}/${totalNodesOriginal} nodes (${reductionPercentage}% reduction)`

  return {
    elements,
    totalNodesOriginal,
    retainedNodesCount,
    reductionPercentage,
    summary,
  }
}

