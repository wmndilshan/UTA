/**
 * Observation-driven collection workflow configuration.
 * Never fabricates selectors — only proposes queries backed by observed UI evidence.
 *
 * The reading itself lives in core (`discoverCollections`): this adapts it to the shape the
 * list/detail workflow takes, and refuses to proceed when records cannot be told apart.
 */

import {
  detailShowsRecord,
  discoverCollections,
  textSegments,
  type CollectionRecord,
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

/** What tells one record container from another when all we have is the node. */
const longestText = (node: UiNode): string => textSegments(node).reduce((best, piece) => (piece.length > best.length ? piece : best), "")

function nodeById(root: UiNode, id: string): UiNode | undefined {
  const found = (function walk(node: UiNode): UiNode | undefined {
    if (node.id === id) return node
    for (const child of node.children) {
      const hit = walk(child)
      if (hit) return hit
    }
    return undefined
  })(root)
  return found
}

function controlQuery(node: UiNode | undefined): ElementQuery | undefined {
  if (!node) return undefined
  const label = textSegments(node)[0]
  return node.testId ? { testId: node.testId } : { role: node.role, ...(label ? { name: label } : {}) }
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
  const collections = discoverCollections(observation.root)
  const collection = collections.find(candidate => candidate.records.some(record => record.open)) ?? collections[0]
  if (!collection) {
    return {
      ok: false,
      reason: "Could not identify a collection of records on the current observation",
      needsHumanClarification: true,
      evidence: { ...evidence, warnings: ["no table, list or group of cards with several values per record was found"] },
    }
  }
  const identifiable = collection.records.filter(record => record.ambiguity === "none")
  evidence.itemEvidence = collection.evidence
  evidence.identityEvidence.push(
    `${identifiable.length} of ${collection.records.length} record(s) are told apart by ${[...new Set(identifiable.map(record => record.identity))].join(", ") || "nothing observed"}`,
    ...identifiable.slice(0, 5).map(record => record.title.slice(0, 80)),
  )
  if (identifiable.length < Math.min(2, collection.records.length)) {
    const why = collection.records.some(record => record.ambiguity === "identical_records")
      ? "the records show exactly the same text"
      : "their names are shared with other records and no other value tells them apart"
    return {
      ok: false,
      reason: `The records of this ${collection.kind} cannot be told apart: ${why}`,
      needsHumanClarification: true,
      evidence,
    }
  }

  const pagination = collection.pagination
  evidence.paginationEvidence = [pagination.evidence]
  const strategy: PaginationStrategyKind = pagination.kind === "none" ? "none" : pagination.kind === "load_more" ? "load_more" : "next_page"
  const containerOf = (record: CollectionRecord): UiNode | undefined => nodeById(observation.root, record.nodeId)
  const testIds = identifiable.map(record => containerOf(record)?.testId)
  // A test id identifies a record only when no other record carries it.
  const uniqueTestIds = new Set(testIds.filter((id, _, all): id is string => Boolean(id) && all.filter(other => other === id).length === 1))
  const records = new Map(identifiable.map(record => [record.nodeId, record]))

  // A record is recognised again by a test id of its own, else by the longest text it shows.
  const identity = (node: UiNode): string => (node.testId && uniqueTestIds.has(node.testId) ? node.testId : longestText(node))

  const extractDetail = (detail: Observation, expected: { recordId: string; listing: Observation; item: UiNode }): VerifiedRecord => {
    const record = records.get(expected.item.id)
    const title = record?.title || longestText(expected.item)
    const leftListing = !(detail.app.location === expected.listing.app.location && detail.signature === expected.listing.signature)
    const shown = detailShowsRecord(detail.root, { ...emptyRecord(), title })
    const fields: Record<string, string> = {}
    for (const field of record?.fields ?? []) if (field.label && field.value) fields[field.label] = field.value
    const destination = detail.app.location ?? ""
    if (!leftListing || !shown.shown || !shown.outsideCollection) {
      return {
        recordId: expected.recordId,
        title,
        fields,
        sourceUrl: destination,
        listingUrl: expected.listing.app.location,
        verificationStatus: "partial",
        evidence: [
          !leftListing ? "the screen is still the listing" : !shown.shown ? `the detail does not show "${title}"` : `"${title}" appears only within a listing of records`,
          destination,
        ],
      }
    }
    return {
      recordId: expected.recordId,
      title,
      fields,
      sourceUrl: destination,
      listingUrl: expected.listing.app.location,
      verificationStatus: "detail_verified",
      evidence: [`detail shows "${title}" as ${shown.where}`, destination].filter(Boolean),
    }
  }

  const rationale = [
    `${collection.kind}${collection.label ? ` "${collection.label}"` : ""}: ${collection.evidence[0] ?? ""}`,
    `itemQuery from evidence: ${JSON.stringify(collection.recordQuery)}`,
    `pagination: ${strategy}`,
    `targetCount: ${options.targetCount}`,
  ].join("; ")

  return {
    ok: true,
    itemQuery: collection.recordQuery,
    loadMoreQuery: pagination.kind === "load_more" ? controlQuery(nodeById(observation.root, pagination.nodeId ?? "")) : undefined,
    nextPageQuery: pagination.kind === "next_page" ? controlQuery(nodeById(observation.root, pagination.nodeId ?? "")) : undefined,
    paginationStrategy: strategy,
    identity,
    extractDetail,
    evidence,
    rationale,
  }
}

function emptyRecord(): CollectionRecord {
  return { nodeId: "", role: "", recordKey: "", identity: "none", title: "", segments: [], fields: [], actions: [], ambiguity: "none", confidence: 0 }
}
