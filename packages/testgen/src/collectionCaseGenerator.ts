/**
 * Test cases for collections of records: open an identified record, verify its detail, come
 * back to the collection, open another, and search the collection. Every target is something an
 * observation showed. A record that cannot be told from its neighbours, or that offers no
 * read-only way in, is reported rather than guessed at.
 */

import {
  TestCase,
  isWeakIdentityValue,
  normalizeText,
  recordOpenQuery,
  splitMergedLabel,
  textKey,
  valueShape,
  type Assertion,
  type CollectionRecord,
  type ElementQuery,
  type Platform,
  type TestCaseInput,
  type TestStep,
  type UiCollection,
  type ValueShape,
} from "@uta/core"
import type { ProvenancedTestCase } from "./advancedCaseBridge"

export type CollectionCaseKind = "record-detail" | "multi-record" | "filter"

export interface PlannedRecord {
  recordKey: string
  title: string
  /** Listing values the detail is expected to show, learned from a probe of this collection. */
  expectedValues: string[]
}

/** What the generator planned, so execution can be accounted record by record. */
export interface CollectionCasePlan {
  caseKey: string
  kind: CollectionCaseKind
  /** Stable across observations: the collection's kind, name and position on its screen. */
  collectionKey: string
  records: PlannedRecord[]
  /** Step that opens each record; the filter case has none. */
  openStep: number[]
  /** Step that verifies each record's detail. */
  verifyStep: number[]
  /** Steps that return to the collection between records. */
  returnStep: number[]
}

/** How strongly a learned listing/detail relationship is supported. */
export type ContractEvidence =
  | "EXPLICIT_LABEL"
  | "SEMANTIC_RELATIONSHIP"
  | "VERIFIED_REPEATED_PATTERN"
  | "POSITIONAL_HYPOTHESIS"
  | "UNSUPPORTED"

/** One listing value the probe's detail repeated, with the evidence that justified learning it. */
export interface LearnedRelation {
  label?: string
  shape: ValueShape
  sample: string
  evidence: ContractEvidence
  /** Position on the probe record; recorded, never the sole basis of an assertion. */
  position?: number
}

/** What a probe showed: which values a listing repeats on a record's detail. */
export interface DetailContract {
  /** Column labels whose cell value appeared verbatim on the probed record's detail. */
  fields: string[]
  /** Positions in an unlabelled record's value list that appeared on the detail. */
  segmentIndexes: number[]
  /** Evidence-classified relationships. Hard assertions use only the supported ones. */
  relations?: LearnedRelation[]
}

export interface CollectionCaseOptions {
  platform: Platform
  collection: UiCollection
  /** Records to cover. Ambiguous ones and ones without a way in are skipped and reported. */
  records: CollectionRecord[]
  /** Steps that open the collection's screen from the application's start. */
  openSteps?: TestStep[]
  detailContract?: DetailContract
  /** Add a case that chains records with a return to the collection between them. */
  includeMultiRecord?: boolean
  /** A search or filter input on the collection's screen, resolved to one element. */
  filterQuery?: ElementQuery
  includeFilter?: boolean
  /** Tells several collections of one screen apart in case keys. */
  collectionIndex?: number
  /**
   * Marks the case keys of this call, so a probe (identity only) and the later re-verification
   * of the same record with the learned contract never share a key.
   */
  caseSuffix?: string
}

export interface CollectionCaseResult {
  cases: ProvenancedTestCase[]
  plans: CollectionCasePlan[]
  /** Records left out, with the reason. */
  skipped: Array<{ record: CollectionRecord; reason: "ambiguous" | "no-way-in" | "ungrounded" }>
}

/** At most this many listing values are asserted on a detail; the title is asserted separately. */
const MAX_EXPECTED_VALUES = 4

export function collectionKey(collection: UiCollection, index = 0): string {
  return `collection:${collection.kind}:${normalizeText(collection.label) || collection.containerRole}:${index}`
}

/** Quoted for a step description: the scroll-hunt reads quoted labels. */
const quote = (text: string): string => normalizeText(text).replace(/"/g, "’")

function piecesOf(record: CollectionRecord): string[] {
  return record.segments.flatMap(splitMergedLabel)
}

function listingTitle(record: CollectionRecord): string {
  const pieces = record.segments.flatMap(splitMergedLabel)
  if (pieces.length >= 2 && textKey(record.title) === textKey(record.segments.join(", "))) {
    return pieces.reduce((best, piece) => (piece.length > best.length ? piece : best), "")
  }
  return record.title
}

function specificOn(record: CollectionRecord, value: string | undefined): value is string {
  const title = textKey(listingTitle(record))
  return Boolean(value) && !isWeakIdentityValue(value) && textKey(value) !== title && !title.includes(textKey(value))
}

/** Shapes every identifiable record in the collection shows. A shape missing from some records is optional. */
function stableShapes(collection: UiCollection): Set<ValueShape> {
  const records = collection.records.filter(record => record.ambiguity === "none")
  if (records.length === 0) return new Set()
  const counts = new Map<ValueShape, number>()
  for (const record of records) {
    const seen = new Set(piecesOf(record).filter(piece => specificOn(record, piece)).map(valueShape))
    for (const shape of seen) counts.set(shape, (counts.get(shape) ?? 0) + 1)
  }
  return new Set([...counts.entries()].filter(([, count]) => count === records.length).map(([shape]) => shape))
}

const HARD_EVIDENCE = new Set<ContractEvidence>(["EXPLICIT_LABEL", "SEMANTIC_RELATIONSHIP", "VERIFIED_REPEATED_PATTERN"])

/**
 * Raise a positional hypothesis to a repeated pattern when every identifiable record shows that
 * shape, and leave optional shapes as hypotheses that must not become hard assertions.
 */
export function strengthenContract(contract: DetailContract, collection: UiCollection): DetailContract {
  const stable = stableShapes(collection)
  const relations = (contract.relations ?? []).map(relation => {
    if (relation.evidence === "EXPLICIT_LABEL" || relation.evidence === "SEMANTIC_RELATIONSHIP") return relation
    if (relation.shape === "relative-time") {
      // A countdown or "time ago" badge changes while the listing is open. Its absence on a
      // later detail is not a listing/detail contradiction.
      return { ...relation, evidence: "POSITIONAL_HYPOTHESIS" as const }
    }
    if (relation.shape === "text") {
      // A merchant name is still a merchant name when one card's title absorbed it. Assert the
      // text this record actually shows; do not require every card to split its label the same way.
      return { ...relation, evidence: "VERIFIED_REPEATED_PATTERN" as const }
    }
    if (stable.has(relation.shape)) return { ...relation, evidence: "VERIFIED_REPEATED_PATTERN" as const }
    return { ...relation, evidence: "POSITIONAL_HYPOTHESIS" as const }
  })
  return { ...contract, relations }
}

/**
 * Listing values this record's detail is expected to show. Labelled columns use the labels the
 * probe's detail repeated. Unlabelled cards assert a value only when this record actually shows
 * it and the learned relationship is supported — never because it sat at the same position on
 * another card.
 */
export function expectedValues(record: CollectionRecord, contract: DetailContract | undefined, collection: UiCollection): string[] {
  if (!contract) return []
  const strengthened = strengthenContract(contract, collection)
  const values: string[] = []
  for (const field of record.fields) {
    if (field.label && strengthened.fields.includes(field.label) && specificOn(record, field.value)) values.push(field.value)
  }
  if (record.fields.length === 0) {
    const learned = new Set(
      (strengthened.relations ?? [])
        .filter(relation => HARD_EVIDENCE.has(relation.evidence))
        .map(relation => relation.shape),
    )
    for (const piece of piecesOf(record)) {
      if (!specificOn(record, piece)) continue
      if (learned.has(valueShape(piece))) values.push(piece)
    }
  }
  return [...new Set(values)].slice(0, MAX_EXPECTED_VALUES)
}

function openRecordStep(record: CollectionRecord, collection: UiCollection, where: string): TestStep {
  return {
    action: `Open the record "${quote(record.title).slice(0, 80)}" from ${where}`,
    do: { type: "tap", target: recordOpenQuery(record, collection)! },
    expect: [{ kind: "appInForeground" }],
  }
}

function verifyDetailStep(record: CollectionRecord, values: string[]): TestStep {
  const expectations: Assertion[] = [
    { kind: "appInForeground" },
    { kind: "notBlank", minNodes: 3 },
    // The record's own name must be on its detail: a click that led elsewhere verified nothing.
    { kind: "textContains", text: normalizeText(record.title), provenance: "user_requirement" },
    ...values.map(value => ({ kind: "textContains" as const, text: value, provenance: "model_hypothesis" as const })),
  ]
  return {
    action: `Verify the detail shows "${quote(record.title).slice(0, 80)}"${values.length ? ` and ${values.length} more value(s) observed on the listing` : ""}`,
    do: { type: "wait", ms: 400 },
    expect: expectations,
    evidence: "screen",
    timeoutMs: 5_000,
  }
}

function returnStep(to: CollectionRecord): TestStep {
  return {
    action: `Go back to the collection and find "${quote(to.title).slice(0, 80)}" again`,
    do: { type: "back" },
    expect: [
      { kind: "appInForeground" },
      { kind: "textContains", text: normalizeText(to.title), provenance: "model_hypothesis" },
    ],
  }
}

/** The longest word of a title that a search field can take: ASCII on Android, where typing is key events. */
function searchToken(title: string, platform: Platform): string | undefined {
  const ascii = platform === "android"
  const words = title
    .split(/\s+/)
    .map(word => word.replace(/[^\p{L}\p{N}]+/gu, ""))
    .filter(word => word.length >= 4 && /\p{L}/u.test(word) && (!ascii || /^[\x20-\x7e]+$/.test(word)))
    .sort((a, b) => b.length - a.length)
  return words[0]
}

function filterCase(options: CollectionCaseOptions, record: CollectionRecord, token: string, key: string): TestCaseInput {
  const query = options.filterQuery!
  const rows = options.collection.recordQuery
  return {
    key,
    title: `Search ${options.collection.label || "the collection"} for "${token}" and check the records shown`,
    platforms: [options.platform],
    tags: ["collection", "search", "grounded", "observation", "generated"],
    setup: { launch: true },
    steps: [
      ...(options.openSteps ?? []),
      {
        action: `Type "${token}" into the collection's search field`,
        do: { type: "typeText", target: query, text: token, clear: true, submit: false },
        expect: [{ kind: "appInForeground" }],
      },
      {
        action: `Verify every record shown contains "${token}" and that "${quote(record.title).slice(0, 60)}" is among them`,
        do: { type: "wait", ms: 800 },
        expect: [
          { kind: "appInForeground" },
          { kind: "tableFiltered", query: rows, text: token, minRows: 1, provenance: "model_hypothesis" },
          { kind: "searchCompleteness", query: rows, expectedMatches: [normalizeText(record.title)], provenance: "model_hypothesis" },
        ],
        evidence: "screen",
        timeoutMs: 5_000,
      },
    ],
    invariants: [{ kind: "noCrash" }],
    source: "heuristic",
  }
}

/**
 * Builds the cases for one collection. Each record gets a case of its own (it starts from the
 * application's start every time, so one failure never hides the next record); one further case
 * chains records with a return to the collection; one searches.
 */
export function generateCollectionCases(options: CollectionCaseOptions): CollectionCaseResult {
  const { collection, platform } = options
  const index = options.collectionIndex ?? 0
  const slug = (normalizeText(collection.label).replace(/[^A-Za-z0-9]+/g, "-").replace(/^-|-$/g, "").toUpperCase().slice(0, 24)) || `C${index + 1}`
  const where = collection.label ? `"${quote(collection.label).slice(0, 60)}"` : `the ${collection.kind}`
  const cases: ProvenancedTestCase[] = []
  const plans: CollectionCasePlan[] = []
  const skipped: CollectionCaseResult["skipped"] = []

  const actionable: CollectionRecord[] = []
  for (const record of options.records) {
    if (record.ambiguity !== "none" || !record.title) {
      skipped.push({ record, reason: "ambiguous" })
    } else if (!record.open) {
      skipped.push({ record, reason: "no-way-in" })
    } else if (!recordOpenQuery(record, collection)) {
      skipped.push({ record, reason: "ungrounded" })
    } else {
      actionable.push(record)
    }
  }

  const push = (input: TestCaseInput, plan: CollectionCasePlan, rationale: string): void => {
    cases.push({ testCase: TestCase.parse(input), source: "collection", rationale })
    plans.push(plan)
  }
  const base = { platforms: [platform], setup: { launch: true }, invariants: [{ kind: "noCrash" as const }], source: "heuristic" }
  // A record is numbered within its collection, not within the records asked for: a case for one
  // record alone and a later case for the rest must never share a key.
  const number = (record: CollectionRecord): number => {
    const position = collection.records.findIndex(candidate => candidate.nodeId === record.nodeId && candidate.recordKey === record.recordKey)
    return (position >= 0 ? position : options.records.indexOf(record)) + 1
  }

  actionable.forEach(record => {
    const values = expectedValues(record, options.detailContract, collection)
    const openStep = options.openSteps?.length ?? 0
    const key = `COL-${slug}-${index + 1}-R${number(record)}${options.caseSuffix ?? ""}`
    push(
      {
        ...base,
        key,
        title: `Open "${quote(record.title).slice(0, 70)}" from ${where} and verify its detail`,
        tags: ["collection", "detail", "grounded", "observation", "generated"],
        steps: [...(options.openSteps ?? []), openRecordStep(record, collection, where), verifyDetailStep(record, values)],
      },
      {
        caseKey: key,
        kind: "record-detail",
        collectionKey: collectionKey(collection, index),
        records: [{ recordKey: record.recordKey, title: record.title, expectedValues: values }],
        openStep: [openStep],
        verifyStep: [openStep + 1],
        returnStep: [],
      },
      `Record identified by ${record.identity}; opened through its ${record.open!.basis}`,
    )
  })

  if (options.includeMultiRecord !== false && actionable.length >= 2) {
    const chain = actionable.slice(0, 3)
    const steps: TestStep[] = [...(options.openSteps ?? [])]
    const plan: CollectionCasePlan = {
      caseKey: `COL-${slug}-${index + 1}-MULTI`,
      kind: "multi-record",
      collectionKey: collectionKey(collection, index),
      records: [],
      openStep: [],
      verifyStep: [],
      returnStep: [],
    }
    chain.forEach((record, n) => {
      if (n > 0) {
        plan.returnStep.push(steps.length)
        steps.push(returnStep(record))
      }
      const values = expectedValues(record, options.detailContract, collection)
      plan.openStep.push(steps.length)
      steps.push(openRecordStep(record, collection, where))
      plan.verifyStep.push(steps.length)
      steps.push(verifyDetailStep(record, values))
      plan.records.push({ recordKey: record.recordKey, title: record.title, expectedValues: values })
    })
    push(
      {
        ...base,
        key: plan.caseKey,
        title: `Open ${chain.length} records of ${where} one after another, verifying each detail and the return to the collection`,
        tags: ["collection", "multi-record", "detail", "grounded", "observation", "generated"],
        steps,
      },
      plan,
      "Several records in one run: each return to the collection is verified before the next is opened",
    )
  }

  if (options.includeFilter && options.filterQuery) {
    const record = actionable.find(candidate => searchToken(candidate.title, platform))
    const token = record ? searchToken(record.title, platform) : undefined
    if (record && token) {
      const key = `COL-${slug}-${index + 1}-FILTER`
      push(
        filterCase(options, record, token, key),
        { caseKey: key, kind: "filter", collectionKey: collectionKey(collection, index), records: [], openStep: [], verifyStep: [], returnStep: [] },
        `Search field observed on the collection's screen; token "${token}" taken from an identified record`,
      )
    }
  }

  return { cases, plans, skipped }
}
