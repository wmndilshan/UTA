/**
 * Verifying records of a collection: what a detail must show, how each record's outcome is
 * classified, and what a session may claim at the end.
 *
 * A record counts as verified only when its detail was reached from the listing, the record's
 * name was asserted there, and the name was not merely the listing row still on screen. A click,
 * a page change or a screenshot verifies nothing on its own. An outcome that went wrong is
 * attributed: a record the agent could not tell apart is not an application defect.
 */

import {
  detailShowsRecord,
  isWeakIdentityValue,
  labelOf,
  resolveQuery,
  sameLocation,
  splitMergedLabel,
  textKey,
  visibleText,
  type CollectionRecord,
  type ElementQuery,
  type Observation,
  type RunReport,
  type UiCollection,
  type UiNode,
  valueShape,
} from "@uta/core"
import {
  generateCollectionCases,
  strengthenContract,
  type CollectionCasePlan,
  type DetailContract,
  type LearnedRelation,
} from "@uta/testgen"
import { actionableRecords, prepareProbes, type CollectionSite, type PlannedCollectionCase } from "./collectionInventory"

/** Why a record was not verified. Agent limitations and application defects are kept apart. */
export type CollectionFailure =
  | "DISCOVERY_FAILURE"
  | "IDENTITY_UNAVAILABLE"
  | "AMBIGUOUS_TARGET"
  | "TARGET_NOT_FOUND"
  | "NAVIGATION_FAILURE"
  | "DETAIL_MISMATCH"
  | "ASSERTION_FAILURE"
  | "DRIVER_FAILURE"
  | "BUDGET_EXHAUSTED"

export type RecordStatus = "detail_verified" | "listing_only" | "ambiguous" | "not_selected" | "failed"

export interface RecordOutcome {
  recordKey: string
  title: string
  status: RecordStatus
  failure?: CollectionFailure
  evidence: string[]
  /** Listing values asserted on the detail and found there. */
  fieldsAsserted: number
  caseKey?: string
  /**
   * The record's own way in was used and its detail still failed a check: the listing and the
   * detail may disagree, which is the application's to answer. Never set for agent limitations.
   */
  possibleApplicationDefect?: boolean
}

export interface CollectionOutcome {
  collectionKey: string
  kind: UiCollection["kind"]
  label: string
  screen: string
  /** Records on the listing observation. For a lazy list this is the rendered window only. */
  recordsObserved: number
  identifiable: number
  ambiguous: number
  /** Identifiable records that offer no read-only way to a detail. */
  withoutWayIn: number
  virtualized: boolean
  pagination: string
  enumeration?: string
  selected: number
  verified: number
  /** Verified by an earlier session of this objective and not repeated here. */
  verifiedEarlier: number
  records: RecordOutcome[]
  /** Controls on records that were not exercised: a read-only session does not press them. */
  unexercisedActions: string[]
  evidence: string[]
}

export interface VerifiedRecord {
  collectionKey: string
  recordKey: string
  title: string
  fieldsAsserted?: number
}

const MAX_UNEXERCISED = 12
/** When the stored title is still the merged card label, compare against the longest piece instead. */
function listingTitle(record: CollectionRecord): string {
  const pieces = record.segments.flatMap(splitMergedLabel)
  if (pieces.length >= 2 && textKey(record.title) === textKey(record.segments.join(", "))) {
    return pieces.reduce((best, piece) => (piece.length > best.length ? piece : best), "")
  }
  return record.title
}

const specificValue = (record: CollectionRecord, value: string | undefined): value is string => {
  const title = textKey(listingTitle(record))
  return Boolean(value) && !isWeakIdentityValue(value) && textKey(value) !== title && !title.includes(textKey(value))
}

const CONTROL_TEXT_ROLES = new Set([
  "button", "link", "tab", "menuitem", "option", "checkbox", "radio", "switch", "combobox",
  "textbox", "searchbox", "slider", "spinbutton",
])
const CHROME_ROLES = new Set(["navigation", "banner", "contentinfo", "tablist", "menu", "menubar", "toolbar"])

interface DetailText {
  /** Content the page displays: names, texts and values of non-control elements. */
  content: string[]
  /** Own labels of controls, outermost only: badges and pills as well as action buttons. */
  captions: string[]
}

/**
 * Text a person reads on the detail: content, and control captions kept apart. "Mark Online" is
 * an action caption, not the value ONLINE; "Status Active" is a badge showing a field. A
 * clickable wrapper that holds the whole page (React's root container carries an onclick
 * handler) is a page, not a control: only control roles are treated as controls here.
 */
function detailText(detailRoot: UiNode): DetailText {
  const content: string[] = []
  const captions: string[] = []
  const walk = (node: UiNode, inControl: boolean, inChrome: boolean): void => {
    const control = CONTROL_TEXT_ROLES.has(node.role)
    const chrome = inChrome || CHROME_ROLES.has(node.role)
    if (control && !inControl) {
      const label = textKey(labelOf(node))
      if (label) captions.push(label)
    }
    if (!inControl && !control && !chrome) {
      for (const value of [node.name, node.text, node.value]) {
        const text = textKey(value)
        if (text) content.push(text)
      }
    }
    for (const child of node.children) walk(child, inControl || control, chrome)
  }
  walk(detailRoot, false, false)
  return { content, captions }
}

const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")

/** The value is on the detail as a whole word or phrase, not inside a longer word. */
function showsValue(content: string[], value: string): boolean {
  const key = textKey(value)
  if (!key) return false
  const head = /^[\p{L}\p{N}]/u.test(key) ? "(?<![\\p{L}\\p{N}])" : ""
  const tail = /[\p{L}\p{N}]$/u.test(key) ? "(?![\\p{L}\\p{N}])" : ""
  const pattern = new RegExp(`${head}${escapeRegExp(key)}${tail}`, "u")
  return content.some(text => pattern.test(text))
}

/** A control's caption shows the value only when it is the value itself or the field label with
 *  it ("Status Active"); an action caption such as "Mark Online" is neither. */
function captionShows(caption: string, value: string, label: string | undefined): boolean {
  const key = textKey(value)
  if (!key) return false
  if (caption === key) return true
  const name = textKey(label)
  if (!name) return false
  return caption === `${name} ${key}` || caption === `${key} ${name}` || caption === `${name}: ${key}` || caption === `${key}: ${name}`
}

function detailShowsField(text: DetailText, value: string, label?: string): boolean {
  return showsValue(text.content, value) || text.captions.some(caption => captionShows(caption, value, label))
}

/**
 * What the detail of `record` repeats from its listing row: learned from that one detail, never
 * assumed. A value counts as repeated only when the detail shows it as content of its own — a
 * button that says "Mark Online" does not show the value ONLINE.
 */
export function learnDetailContract(record: CollectionRecord, detailRoot: UiNode): DetailContract {
  const text = detailText(detailRoot)
  const fields: string[] = []
  const relations: LearnedRelation[] = []
  for (const field of record.fields) {
    if (field.label && specificValue(record, field.value) && detailShowsField(text, field.value, field.label)) {
      fields.push(field.label)
      relations.push({ label: field.label, shape: valueShape(field.value), sample: field.value, evidence: "EXPLICIT_LABEL" })
    }
  }
  const segmentIndexes: number[] = []
  if (record.fields.length === 0) {
    record.segments.flatMap(splitMergedLabel).forEach((piece, index) => {
      if (specificValue(record, piece) && detailShowsField(text, piece)) {
        segmentIndexes.push(index)
        // A value the detail repeated is a hypothesis about shape, not about the position it
        // occupied on this one card. Positions are kept only as evidence of what was seen.
        relations.push({ shape: valueShape(piece), sample: piece, evidence: "POSITIONAL_HYPOTHESIS", position: index })
      }
    })
  }
  return { fields, segmentIndexes, relations }
}

interface ClassificationInput {
  site: CollectionSite
  record: CollectionRecord
  plan: CollectionCasePlan
  /** Which record of the plan this is (a chain opens several). */
  recordIndex: number
  report: RunReport | undefined
  stoppingReason: string
}

/** One record's outcome under the case that opened it. */
export function classifyRecordOutcome(input: ClassificationInput): RecordOutcome {
  const { site, record, plan, recordIndex, report, stoppingReason } = input
  const base: RecordOutcome = { recordKey: record.recordKey, title: record.title, status: "failed", evidence: [], fieldsAsserted: 0, caseKey: plan.caseKey }
  if (!report) {
    return {
      ...base,
      failure: "BUDGET_EXHAUSTED",
      evidence: [`the case for this record was not executed (${stoppingReason || "deferred"})`],
    }
  }
  const open = report.steps[plan.openStep[recordIndex] ?? -1]
  const verify = report.steps[plan.verifyStep[recordIndex] ?? -1]
  if (report.status === "error") return { ...base, failure: "DRIVER_FAILURE", evidence: [report.summary.slice(0, 300)] }
  if (!open || open.status !== "passed") {
    const notFound = /not_found|nothing matches|not in the current snapshot|not on screen/i.test(open?.error ?? "")
    return {
      ...base,
      failure: notFound ? "TARGET_NOT_FOUND" : "NAVIGATION_FAILURE",
      evidence: [open?.error ?? "the step that opens the record did not run", ...(open?.recoveries ?? []).slice(0, 4)].filter(Boolean),
    }
  }
  const listing = site.visit.observation
  const detail = verify?.postObservation
  const leftListing = detail
    ? !(sameLocation(detail.app.location ?? "", listing.app.location ?? "") && detail.signature === listing.signature)
    : undefined
  if (leftListing === false) {
    return { ...base, failure: "NAVIGATION_FAILURE", evidence: ["the screen after opening the record is still the listing"] }
  }
  const verifyAssertions = verify?.assertions ?? []
  const identity = verifyAssertions.find(entry => entry.assertion.kind === "textContains" && entry.assertion.provenance === "user_requirement")
  if (!identity || identity.status !== "pass") {
    const mismatch = identity?.status === "fail"
    const openedAnother = Boolean(
      detail &&
        site.collection.records.some(
          candidate => candidate.recordKey !== record.recordKey && detailShowsRecord(detail.root, candidate).shown,
        ),
    )
    if (mismatch && openedAnother) {
      return {
        ...base,
        failure: "NAVIGATION_FAILURE",
        evidence: [
          "the destination shows a different record from the same collection",
          detail ? `destination: ${detail.app.location ?? "unknown screen"}` : "detail observation unavailable",
        ],
      }
    }
    const scrolledDetail = (verify?.recoveries ?? []).some(note => /detail scroll|scrolled the detail/.test(note))
    if (mismatch && scrolledDetail) {
      return {
        ...base,
        failure: "ASSERTION_FAILURE",
        evidence: [
          identity?.detail ?? "the record's name was not asserted",
          "the detail was scrolled during verification; a name that left the viewport is an observation limit",
          detail ? `destination: ${detail.app.location ?? "unknown screen"}` : "detail observation unavailable",
        ],
      }
    }
    return {
      ...base,
      failure: mismatch ? "DETAIL_MISMATCH" : "ASSERTION_FAILURE",
      possibleApplicationDefect: mismatch,
      evidence: [
        identity?.detail ?? "the record's name was not asserted",
        detail ? `destination: ${detail.app.location ?? "unknown screen"}` : "detail observation unavailable",
        ...(detail ? visibleText(detail.root).split("\n").filter(Boolean).slice(0, 6).map(line => `shows: ${line.slice(0, 100)}`) : []),
      ],
    }
  }
  if (detail && !detailShowsRecord(detail.root, record).outsideCollection) {
    return { ...base, failure: "NAVIGATION_FAILURE", evidence: ["the record's name appears only within a listing of records, not on a detail"] }
  }
  const fields = verifyAssertions.filter(entry => entry.assertion.kind === "textContains" && entry.assertion.provenance === "model_hypothesis")
  const passed = fields.filter(entry => entry.status === "pass").length
  const missing = fields.find(entry => entry.status === "fail")
  if (missing) {
    const text = missing.assertion.kind === "textContains" ? missing.assertion.text : ""
    // A labelled field's value the probe's detail showed and another record's detail lacks may be
    // the application's inconsistency. A value learned by position from an unlabelled layout
    // (a card's discount, a distance badge) is a hypothesis about structure: not finding it on
    // a differently shaped record is the agent's assumption not holding, never a defect.
    const labelled = record.fields.some(field => Boolean(field.label) && Boolean(field.value) && textKey(field.value) === textKey(text))
    const hardAsserted = (plan.records[recordIndex]?.expectedValues ?? []).some(value => textKey(value) === textKey(text))
    const volatile = valueShape(text) === "relative-time"
    return {
      ...base,
      failure: "ASSERTION_FAILURE",
      fieldsAsserted: passed,
      possibleApplicationDefect: !volatile && (labelled || hardAsserted),
      evidence: [
        `listing value "${text}" is not on the detail${labelled || hardAsserted ? "" : " (learned from an unlabelled layout; not a labelled field of this record)"}`,
        ...(detail ? [`destination: ${detail.app.location ?? "unknown screen"}`] : []),
      ],
    }
  }
  const shown = detail ? detailShowsRecord(detail.root, record) : undefined
  return {
    ...base,
    status: "detail_verified",
    fieldsAsserted: passed,
    evidence: [
      shown ? `name shown as ${shown.where} on ${detail?.app.location ?? "the detail"}` : "name asserted on the detail (detail observation unavailable)",
      ...(passed ? [`${passed} listing value(s) asserted on the detail`] : []),
      ...(open.recoveries ?? []).slice(0, 3),
    ],
  }
}

export interface SummaryOptions {
  reports: RunReport[]
  stoppingReason: string
}

export interface CollectionRun {
  sites: CollectionSite[]
  /** Every collection case generated so far, probes first. */
  cases: PlannedCollectionCase[]
  /** The screens a case was built from: those its taps navigate through, and its listing. */
  grounding: (caseKey: string) => Observation[] | undefined
  /** After a case ran: the cases to add when it was a probe that proved the way in. */
  afterCase: (caseKey: string, report: RunReport) => PlannedCollectionCase[]
  /** What became of each record a record case opened, under the report of its run. */
  caseOutcomes: (caseKey: string, report: RunReport) => RecordOutcome[]
  /** The planned case, so a contradiction can be reproduced from the same grounded steps. */
  planned: (caseKey: string) => PlannedCollectionCase | undefined
  outcomes: (options: SummaryOptions) => CollectionOutcome[]
  /** Records whose detail was reached and asserted in this session, for the checkpoint. */
  verifiedRecords: (options: SummaryOptions) => VerifiedRecord[]
}

export interface CollectionRunOptions {
  sites: CollectionSite[]
  targetCount: number
  /** Records verified by an earlier session with this objective; they are not done again. */
  alreadyVerified?: VerifiedRecord[]
  /** Upper bound of records verified in one collection (default: the target, or 8 when spread over several). */
  maxRecordsPerCollection?: number
}

/** One case's records, in the order it opened them. A search case opens no record. */
function caseOutcomesFor(item: PlannedCollectionCase, report: RunReport | undefined): RecordOutcome[] {
  if (item.plan.kind === "filter") return []
  return item.plan.records.flatMap((planned, index) => {
    const record = item.site.collection.records.find(candidate => candidate.recordKey === planned.recordKey)
    return record ? [classifyRecordOutcome({ site: item.site, record, plan: item.plan, recordIndex: index, report, stoppingReason: "" })] : []
  })
}

/** The collection's search field, when exactly one is on its screen and resolves to one element. */
function searchQuery(site: CollectionSite): ElementQuery | undefined {
  const searches = site.collection.filters.filter(filter => filter.kind === "search")
  if (searches.length !== 1) return undefined
  const filter = searches[0]!
  const query: ElementQuery = filter.label ? { role: filter.role, name: filter.label } : { role: filter.role }
  return resolveQuery(site.visit.observation.root, query).ok ? query : undefined
}

function zip(site: CollectionSite, generated: ReturnType<typeof generateCollectionCases>): PlannedCollectionCase[] {
  return generated.cases.map((provenance, index) => ({ provenance, plan: generated.plans[index]!, site }))
}

/**
 * How many records each collection is allocated: the target spread round-robin over the
 * collections that have records left to verify, so a collection with one record takes one and
 * its unused share goes to the others instead of being lost.
 */
export function allocateRecords(sites: CollectionSite[], done: Set<string>, targetCount: number, cap: number): Map<string, number> {
  const capacity = new Map<string, number>()
  for (const site of sites) {
    const available = actionableRecords(site.collection).filter(record => !done.has(`${site.collectionKey}|${record.recordKey}`)).length
    if (available > 0) capacity.set(site.collectionKey, Math.max(1, Math.min(available, cap)))
  }
  const allocation = new Map<string, number>([...capacity.keys()].map(key => [key, 0]))
  let left = targetCount
  while (left > 0) {
    const open = [...capacity.keys()].filter(key => allocation.get(key)! < capacity.get(key)!)
    if (open.length === 0) break
    for (const key of open) {
      if (left === 0) break
      allocation.set(key, allocation.get(key)! + 1)
      left--
    }
  }
  return allocation
}

/**
 * The session's collection state. Probes are prepared at once; a probe that verifies its record
 * releases the rest of that collection's cases, learned from the detail the probe reached.
 */
export function startCollectionRun(options: CollectionRunOptions): CollectionRun {
  const { sites } = options
  const alreadyVerified = options.alreadyVerified ?? []
  const done = new Set(alreadyVerified.map(item => `${item.collectionKey}|${item.recordKey}`))
  // How many records each collection is expected to verify (the probe's record included).
  const allocation = allocateRecords(sites, done, options.targetCount, options.maxRecordsPerCollection ?? Math.max(8, options.targetCount))

  const probes = prepareProbes({ sites, alreadyVerified }).probes
  const cases: PlannedCollectionCase[] = [...probes]
  const byCollection = new Map<string, PlannedCollectionCase>()
  for (const probe of probes) byCollection.set(probe.site.collectionKey, probe)
  const contracts = new Map<string, DetailContract>()
  const released = new Set<string>()

  /** Cases for the rest of a collection, built on what the probe's detail repeated. */
  const followUps = (probe: PlannedCollectionCase, report: RunReport): PlannedCollectionCase[] => {
    const { site } = probe
    const record = site.collection.records.find(candidate => candidate.recordKey === probe.plan.records[0]?.recordKey)
    if (!record) return []
    const verify = report.steps[probe.plan.verifyStep[0] ?? -1]
    const learned = verify?.postObservation ? learnDetailContract(record, verify.postObservation.root) : { fields: [], segmentIndexes: [], relations: [] }
    const contract = strengthenContract(learned, site.collection)
    contracts.set(site.collectionKey, contract)
    released.add(site.collectionKey)
    // A live badge can be repeated on the detail and still be unsafe to assert later.
    // That is not the same as a destination that repeats nothing from the listing.
    const repeatedListing = contract.fields.length > 0 || (contract.relations ?? []).length > 0
    // A destination that repeats no listing value cannot prove fields. Keep the probe's
    // name-only verification, and give the unused share of the target to collections that can.
    if (!repeatedListing) {
      const unused = Math.max(0, (allocation.get(site.collectionKey) ?? 1) - 1)
      allocation.set(site.collectionKey, 1)
      let left = unused
      for (const other of sites) {
        if (left <= 0) break
        if (other.collectionKey === site.collectionKey) continue
        const room = Math.max(0, actionableRecords(other.collection).filter(candidate => !done.has(`${other.collectionKey}|${candidate.recordKey}`)).length - (allocation.get(other.collectionKey) ?? 0))
        const take = Math.min(room, left)
        if (take <= 0) continue
        allocation.set(other.collectionKey, (allocation.get(other.collectionKey) ?? 0) + take)
        left -= take
      }
    }
    // The probe's record counts toward the collection's share of the target.
    const limit = allocation.get(site.collectionKey) ?? 0
    const remaining = repeatedListing
      ? actionableRecords(site.collection)
          .filter(candidate => candidate.recordKey !== record.recordKey && !done.has(`${site.collectionKey}|${candidate.recordKey}`))
          .slice(0, Math.max(0, limit - 1))
      : []
    const recordsToVerify = repeatedListing ? [record, ...remaining] : remaining
    const generated = generateCollectionCases({
      platform: site.visit.observation.platform,
      collection: site.collection,
      records: recordsToVerify.length ? recordsToVerify : [record],
      openSteps: site.openSteps,
      detailContract: contract,
      // A chain returns to the listing and opens the next record by the title the observation
      // already gave it. Scroll-hunt can restore a recycled window; a weak or shared title cannot.
      includeMultiRecord: recordsToVerify.length >= 2 && recordsToVerify.every(candidate => candidate.ambiguity === "none" && candidate.title.trim().length >= 4 && !isWeakIdentityValue(candidate.title)),
      includeFilter: true,
      filterQuery: searchQuery(site),
      collectionIndex: site.collectionIndex,
    })
    // Records first: they are what the objective counts. The search comes next, the chain last
    // (it opens records the others have verified, to check the way back).
    const rank = { "record-detail": 0, filter: 1, "multi-record": 2 } as const
    return zip(site, generated)
      .filter(item => !(item.plan.kind === "record-detail" && item.plan.records.every(planned => planned.recordKey === record.recordKey && planned.expectedValues.length === 0)))
      .sort((a, b) => rank[a.plan.kind] - rank[b.plan.kind])
  }

  const caseOutcomes = (caseKey: string, report: RunReport): RecordOutcome[] => {
    const item = cases.find(entry => entry.provenance.testCase.key === caseKey)
    return item ? caseOutcomesFor(item, report) : []
  }

  const outcomes: CollectionRun["outcomes"] = ({ reports, stoppingReason }) =>
      sites.map(site => {
        const collection = site.collection
        const identifiable = collection.records.filter(record => record.ambiguity === "none")
        // The case built for one record alone accounts for it; one that asserts the values its
        // detail should repeat accounts for it over one that only checks its name; a chain
        // through several comes last.
        const selected = new Map<string, { plan: CollectionCasePlan; index: number; report: RunReport | undefined }>()
        const rankOf = (plan: CollectionCasePlan, index: number): number =>
          (plan.kind === "record-detail" ? 4 : 2) + ((plan.records[index]?.expectedValues.length ?? 0) > 0 ? 1 : 0)
        for (const item of cases.filter(entry => entry.site === site)) {
          item.plan.records.forEach((planned, index) => {
            const previous = selected.get(planned.recordKey)
            if (!previous || rankOf(item.plan, index) > rankOf(previous.plan, previous.index)) {
              selected.set(planned.recordKey, { plan: item.plan, index, report: reports.find(entry => entry.caseKey === item.provenance.testCase.key) })
            }
          })
        }
        // The collection's probe: when it did not prove the way in, the records behind it were
        // not attempted for that reason, which is not a matter of budget.
        const probe = cases.find(entry => entry.site === site && entry.plan.kind === "record-detail")
        const probeReport = probe ? reports.find(entry => entry.caseKey === probe.provenance.testCase.key) : undefined
        const probeOutcome = probe && probeReport ? caseOutcomesFor(probe, probeReport)[0] : undefined
        const probeBlocked = probeOutcome && probeOutcome.status !== "detail_verified" && probeOutcome.failure !== "BUDGET_EXHAUSTED"
        const records: RecordOutcome[] = collection.records.map(record => {
          const verifiedEarlier = done.has(`${site.collectionKey}|${record.recordKey}`)
          if (record.ambiguity !== "none") {
            return {
              recordKey: record.recordKey,
              title: record.title,
              status: "ambiguous",
              failure: "AMBIGUOUS_TARGET",
              fieldsAsserted: 0,
              evidence: [record.ambiguity === "identical_records" ? "shows exactly what another record shows" : `its name "${record.title}" is also shown by another record`],
            }
          }
          const chosen = selected.get(record.recordKey)
          if (chosen) return classifyRecordOutcome({ site, record, plan: chosen.plan, recordIndex: chosen.index, report: chosen.report, stoppingReason })
          if (!record.open) {
            return {
              recordKey: record.recordKey,
              title: record.title,
              status: "listing_only",
              fieldsAsserted: 0,
              evidence: [record.actions.length ? `only row controls were observed (${record.actions.map(action => action.label).join(", ")}); none opens the record read-only` : "no control on the record opens a detail"],
            }
          }
          return {
            recordKey: record.recordKey,
            title: record.title,
            status: "not_selected",
            failure: verifiedEarlier ? undefined : probeBlocked ? probeOutcome.failure : stoppingReason.startsWith("budget_exhausted") ? "BUDGET_EXHAUSTED" : undefined,
            fieldsAsserted: 0,
            evidence: [
              verifiedEarlier
                ? "verified by an earlier session"
                : probeBlocked
                  ? `not attempted: the way in to this collection was not proven — opening "${probeOutcome.title.slice(0, 40)}" ended in ${probeOutcome.failure}`
                  : stoppingReason.startsWith("budget_exhausted")
                    ? "not reached within this session's budget"
                    : "not selected within this session's target allocation",
            ],
          }
        })
        return {
          collectionKey: site.collectionKey,
          kind: collection.kind,
          label: collection.label,
          screen: site.visit.observation.app.location ?? site.visit.observation.app.title ?? "",
          recordsObserved: collection.records.length,
          identifiable: identifiable.length,
          ambiguous: records.length - identifiable.length,
          withoutWayIn: identifiable.filter(record => !record.open).length,
          virtualized: collection.virtualized,
          pagination: collection.pagination.kind,
          enumeration: collection.evidence.find(line => line.startsWith("enumeration ")),
          selected: selected.size,
          verified: records.filter(record => record.status === "detail_verified").length,
          /** Verified by an earlier session of this objective and not repeated here. */
          verifiedEarlier: collection.records.filter(record => done.has(`${site.collectionKey}|${record.recordKey}`)).length,
          records,
          unexercisedActions: [...new Set(collection.records.flatMap(record => record.actions.filter(action => action.kind === "control").map(action => action.label)))].slice(0, MAX_UNEXERCISED),
          evidence: [...collection.evidence, ...site.openSteps.map(step => `via ${step.action}`), ...(site.visit.scrolls ? [`${site.visit.scrolls} scroll(s) revealed the list`] : [])],
        }
      })

  return {
    sites,
    cases,
    grounding: caseKey => {
      const item = cases.find(entry => entry.provenance.testCase.key === caseKey)
      if (!item) return undefined
      // The listing is where the record's targets were read; each navigation hop was read on
      // the screen before it. All of them together are what the case is grounded on.
      return [item.site.visit.observation, ...(item.site.windowObservations ?? []), ...item.site.visit.path.map(hop => hop.screen)]
    },
    afterCase: (caseKey, report) => {
      const probe = byCollection.get(cases.find(item => item.provenance.testCase.key === caseKey)?.site.collectionKey ?? "")
      if (!probe || probe.provenance.testCase.key !== caseKey) return []
      // A probe releases its collection once, and only when it verified its record.
      byCollection.delete(probe.site.collectionKey)
      const record = probe.site.collection.records.find(candidate => candidate.recordKey === probe.plan.records[0]?.recordKey)
      if (!record) return []
      const outcome = classifyRecordOutcome({ site: probe.site, record, plan: probe.plan, recordIndex: 0, report, stoppingReason: "" })
      if (outcome.status !== "detail_verified") {
        // The probe spent a target slot without verifying. Give that slot to collections that can.
        const unused = allocation.get(probe.site.collectionKey) ?? 0
        allocation.set(probe.site.collectionKey, 0)
        let left = unused
        for (const other of sites) {
          if (left <= 0) break
          if (other.collectionKey === probe.site.collectionKey) continue
          const room = Math.max(0, actionableRecords(other.collection).filter(candidate => !done.has(`${other.collectionKey}|${candidate.recordKey}`)).length - (allocation.get(other.collectionKey) ?? 0))
          const take = Math.min(room, left)
          if (take <= 0) continue
          allocation.set(other.collectionKey, (allocation.get(other.collectionKey) ?? 0) + take)
          left -= take
        }
        const extra: PlannedCollectionCase[] = []
        for (const other of sites) {
          if (!released.has(other.collectionKey)) continue
          const contract = contracts.get(other.collectionKey)
          if (!contract) continue
          const planned = new Set(cases.filter(item => item.site === other).flatMap(item => item.plan.records.map(plannedRecord => plannedRecord.recordKey)))
          const limit = allocation.get(other.collectionKey) ?? 0
          const more = actionableRecords(other.collection)
            .filter(candidate => !planned.has(candidate.recordKey) && !done.has(`${other.collectionKey}|${candidate.recordKey}`))
            .slice(0, Math.max(0, limit - planned.size))
          if (more.length === 0) continue
          extra.push(...zip(other, generateCollectionCases({
            platform: other.visit.observation.platform,
            collection: other.collection,
            records: more,
            openSteps: other.openSteps,
            detailContract: contract,
            includeMultiRecord: false,
            includeFilter: false,
            collectionIndex: other.collectionIndex,
          })))
        }
        cases.push(...extra)
        return extra
      }
      const added = followUps(probe, report)
      const extra: PlannedCollectionCase[] = []
      for (const other of sites) {
        if (!released.has(other.collectionKey) || other.collectionKey === probe.site.collectionKey) continue
        const contract = contracts.get(other.collectionKey)
        if (!contract) continue
        const planned = new Set(cases.filter(item => item.site === other).flatMap(item => item.plan.records.map(record => record.recordKey)))
        const limit = allocation.get(other.collectionKey) ?? 0
        const more = actionableRecords(other.collection)
          .filter(candidate => !planned.has(candidate.recordKey) && !done.has(`${other.collectionKey}|${candidate.recordKey}`))
          .slice(0, Math.max(0, limit - planned.size))
        if (more.length === 0) continue
        extra.push(...zip(other, generateCollectionCases({
          platform: other.visit.observation.platform,
          collection: other.collection,
          records: more,
          openSteps: other.openSteps,
          detailContract: contract,
          includeMultiRecord: false,
          includeFilter: false,
          collectionIndex: other.collectionIndex,
        })))
      }
      cases.push(...added, ...extra)
      return [...added, ...extra]
    },
    caseOutcomes,
    planned: caseKey => cases.find(entry => entry.provenance.testCase.key === caseKey),
    outcomes,
    verifiedRecords: options =>
      // A record counts here only as this session's own outcome says: a probe that checked the
      // record's name alone does not put it down as verified when its detail has values to check.
      outcomes(options).flatMap(outcome =>
        outcome.records
          .filter(record => record.status === "detail_verified")
          .map(record => ({ collectionKey: outcome.collectionKey, recordKey: record.recordKey, title: record.title, fieldsAsserted: record.fieldsAsserted })),
      ),
  }
}
