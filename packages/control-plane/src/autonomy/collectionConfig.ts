/**
 * Observation-driven collection workflow configuration.
 * Never fabricates selectors — only proposes queries backed by observed UI evidence.
 */

import {
  flatten,
  labelOf,
  queryAll,
  type ElementQuery,
  type Observation,
  type UiNode,
} from "@uta/core"
import type { CollectionWorkflowOptions, VerifiedRecord } from "./collectionWorkflow"

export type PaginationStrategyKind = "load_more" | "next_page" | "infinite_scroll" | "none"

export interface CollectionConfigEvidence {
  itemEvidence: string[]
  paginationEvidence: string[]
  identityEvidence: string[]
  warnings: string[]
}

export interface BuiltCollectionConfig {
  ok: true
  itemQuery: ElementQuery
  loadMoreQuery?: ElementQuery
  nextPageQuery?: ElementQuery
  paginationStrategy: PaginationStrategyKind
  identity: (node: UiNode) => string
  extractDetail: CollectionWorkflowOptions["extractDetail"]
  evidence: CollectionConfigEvidence
  /** Human-readable summary of how config was derived. */
  rationale: string
}

export interface CollectionConfigFailure {
  ok: false
  reason: string
  needsHumanClarification: boolean
  evidence: CollectionConfigEvidence
}

export type CollectionConfigResult = BuiltCollectionConfig | CollectionConfigFailure

function nodeText(node: UiNode): string {
  return (node.name ?? node.text ?? node.value ?? "").replace(/\s+/g, " ").trim()
}

function scoreItemCandidate(nodes: UiNode[]): { query: ElementQuery; sample: UiNode[]; evidence: string[] } | undefined {
  const flat = nodes
  // Prefer shared testId across multiple cards.
  const byTestId = new Map<string, UiNode[]>()
  for (const node of flat) {
    if (!node.testId || !node.enabled) continue
    const list = byTestId.get(node.testId) ?? []
    list.push(node)
    byTestId.set(node.testId, list)
  }
  let bestTestId: { id: string; nodes: UiNode[] } | undefined
  for (const [id, group] of byTestId) {
    if (group.length < 2) continue
    if (!bestTestId || group.length > bestTestId.nodes.length) bestTestId = { id, nodes: group }
  }
  if (bestTestId) {
    return {
      query: { testId: bestTestId.id },
      sample: bestTestId.nodes.slice(0, 5),
      evidence: [`${bestTestId.nodes.length} nodes share testId="${bestTestId.id}"`],
    }
  }

  // Repeated role=button/link/article/listitem with similar naming.
  const interactive = flat.filter(
    n =>
      n.enabled &&
      (n.role === "button" || n.role === "link" || n.role === "listitem" || n.role === "article" || n.clickable),
  )
  const byRole = new Map<string, UiNode[]>()
  for (const node of interactive) {
    const key = node.role
    const list = byRole.get(key) ?? []
    list.push(node)
    byRole.set(key, list)
  }
  let bestRole: { role: string; nodes: UiNode[] } | undefined
  for (const [role, group] of byRole) {
    if (group.length < 3) continue
    // Prefer groups that look like records (dataset-ish labels / hrefs / test ids on children).
    const recordish = group.filter(
      n =>
        Boolean(n.href) ||
        /record|item|offer|card|product|row/i.test(nodeText(n) + (n.testId ?? "")) ||
        n.children.some(c => /record|merchant|price|title/i.test(nodeText(c) + (c.testId ?? ""))),
    )
    const scored = recordish.length >= 2 ? recordish : group
    if (!bestRole || scored.length > bestRole.nodes.length) bestRole = { role, nodes: scored }
  }
  if (bestRole && bestRole.nodes.length >= 3) {
    return {
      query: { role: bestRole.role },
      sample: bestRole.nodes.slice(0, 5),
      evidence: [`${bestRole.nodes.length} repeated role="${bestRole.role}" candidates`],
    }
  }
  return undefined
}

function findPagination(root: UiNode): {
  loadMore?: ElementQuery
  nextPage?: ElementQuery
  strategy: PaginationStrategyKind
  evidence: string[]
} {
  const evidence: string[] = []
  const flat = flatten(root)
  const loadMoreNode = flat.find(
    n =>
      n.enabled &&
      (n.role === "button" || n.role === "link") &&
      /load\s*more|show\s*more|see\s*more/i.test(labelOf(n) + " " + (n.testId ?? "")),
  )
  const nextNode = flat.find(
    n =>
      n.enabled &&
      (n.role === "button" || n.role === "link") &&
      (/^next(\s+page)?$/i.test(labelOf(n)) || /next[-_]?page/i.test(n.testId ?? "")),
  )
  const sentinel = flat.find(
    n => /infinite|scroll[-_]?sentinel|load[-_]?sentinel/i.test((n.testId ?? "") + " " + labelOf(n)),
  )

  if (loadMoreNode) {
    const q: ElementQuery = loadMoreNode.testId
      ? { testId: loadMoreNode.testId }
      : { role: loadMoreNode.role, name: labelOf(loadMoreNode) || undefined }
    evidence.push(`Load More control: ${labelOf(loadMoreNode) || loadMoreNode.testId}`)
    return { loadMore: q, nextPage: nextNode ? { role: nextNode.role, name: labelOf(nextNode) || undefined } : undefined, strategy: "load_more", evidence }
  }
  if (nextNode) {
    const q: ElementQuery = nextNode.testId
      ? { testId: nextNode.testId }
      : { role: nextNode.role, name: labelOf(nextNode) || undefined }
    evidence.push(`Next page control: ${labelOf(nextNode) || nextNode.testId}`)
    return { nextPage: q, strategy: "next_page", evidence }
  }
  if (sentinel) {
    evidence.push(`Infinite-scroll sentinel: ${sentinel.testId ?? labelOf(sentinel)}`)
    return { strategy: "infinite_scroll", evidence }
  }
  evidence.push("No pagination control observed; will only process currently visible items")
  return { strategy: "none", evidence }
}

function identityFor(node: UiNode): string {
  if (node.testId && /record|item|offer|card|product/i.test(node.testId) && nodeText(node)) {
    // Prefer data-bound ids when present in label/text.
    const fromLabel = nodeText(node).match(/\b(record-\d+|offer-\d+|item-\d+)\b/i)
    if (fromLabel) return fromLabel[1]!
  }
  const fromText = nodeText(node).match(/\b(record-\d+|offer-\d+|item-\d+)\b/i)
  if (fromText) return fromText[1]!
  if (node.href) {
    try {
      const u = new URL(node.href, "http://local.invalid")
      const id = u.searchParams.get("id")
      if (id) return id.startsWith("record-") || id.includes("-") ? id : `record-${id}`
    } catch {
      /* ignore */
    }
  }
  return node.testId ?? node.resourceId ?? node.href ?? `${node.role}:${nodeText(node)}`
}

function defaultExtractDetail(
  detail: Observation,
  expected: { recordId: string; listing: Observation; item: UiNode },
): VerifiedRecord {
  const flat = flatten(detail.root)
  const idNode = flat.find(n => n.testId === "record-id") || flat.find(n => /\brecord-\d+\b/i.test(nodeText(n)))
  const foundId =
    (idNode && (nodeText(idNode).match(/\b(record-\d+|offer-\d+|item-\d+)\b/i)?.[1] || nodeText(idNode))) ||
    detail.app.location?.match(/[?&]id=([^&]+)/)?.[1]
  const title =
    flat.find(n => n.role === "heading")?.name ||
    flat.find(n => n.role === "heading")?.text ||
    nodeText(expected.item) ||
    expected.recordId
  const fields: Record<string, string | number | boolean | null> = {}
  for (const node of flat) {
    if (node.testId && node.testId !== "record-id" && nodeText(node)) {
      fields[node.testId] = nodeText(node)
    }
  }
  const ok = foundId === expected.recordId || detail.app.location?.includes(expected.recordId)
  if (!ok) {
    return {
      recordId: foundId || expected.recordId,
      title,
      fields,
      sourceUrl: detail.app.location ?? "",
      listingUrl: expected.listing.app.location,
      verificationStatus: "partial",
      evidence: [`expected ${expected.recordId}, detail showed ${foundId ?? "unknown"}`],
    }
  }
  return {
    recordId: expected.recordId,
    title,
    fields,
    sourceUrl: detail.app.location ?? "",
    listingUrl: expected.listing.app.location,
    verificationStatus: "detail_verified",
    evidence: [`detail verified for ${expected.recordId}`, detail.app.location ?? ""].filter(Boolean),
  }
}

/**
 * Build a collection workflow config from a live observation.
 * Returns needsHumanClarification when evidence is insufficient.
 */
export function buildCollectionConfigFromObservation(
  observation: Observation,
  options: { targetCount: number; objective: string } = { targetCount: 20, objective: "inspect collection" },
): CollectionConfigResult {
  const evidence: CollectionConfigEvidence = {
    itemEvidence: [],
    paginationEvidence: [],
    identityEvidence: [],
    warnings: [],
  }

  const item = scoreItemCandidate(flatten(observation.root))
  if (!item) {
    return {
      ok: false,
      reason: "Could not identify a repeated record container from the current observation",
      needsHumanClarification: true,
      evidence: { ...evidence, warnings: ["No shared testId group (≥2) or repeated interactive role group (≥3) found"] },
    }
  }
  evidence.itemEvidence = item.evidence

  // Validate identity uniqueness on sample.
  const ids = item.sample.map(identityFor)
  const unique = new Set(ids)
  if (unique.size < Math.min(2, item.sample.length)) {
    evidence.warnings.push("Identity collision on sample; identities may be unstable")
  }
  evidence.identityEvidence.push(
    `Sample identities: ${ids.slice(0, 5).join(", ")}`,
    unique.size === ids.length ? "Sample identities are unique" : "Some sample identities collide",
  )

  const pagination = findPagination(observation.root)
  evidence.paginationEvidence = pagination.evidence

  // Sanity: query must match ≥2 visible items now.
  const matched = queryAll(observation.root, item.query).filter(n => n.enabled)
  if (matched.length < 2) {
    return {
      ok: false,
      reason: `Derived itemQuery matched only ${matched.length} enabled node(s)`,
      needsHumanClarification: true,
      evidence,
    }
  }

  const rationale = [
    `itemQuery from evidence: ${JSON.stringify(item.query)} (${matched.length} matches)`,
    `pagination: ${pagination.strategy}`,
    `targetCount: ${options.targetCount}`,
  ].join("; ")

  return {
    ok: true,
    itemQuery: item.query,
    loadMoreQuery: pagination.loadMore,
    nextPageQuery: pagination.nextPage,
    paginationStrategy: pagination.strategy,
    identity: identityFor,
    extractDetail: defaultExtractDetail,
    evidence,
    rationale,
  }
}
