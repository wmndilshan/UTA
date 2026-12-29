/**
 * Collection contradictions enter the existing defect pipeline only after the listing value,
 * the record identity and a fresh reproduction all agree. A record-level flag is a candidate,
 * not a finding.
 */

import { randomUUID } from "node:crypto"
import {
  textKey,
  valueShape,
  visibleText,
  type CollectionRecord,
  type DeviceDriver,
  type RunReport,
  type TestCase,
} from "@uta/core"
import { compileCase, exportToPlaywrightScript, type CollectionCasePlan } from "@uta/testgen"
import { runCase } from "../runner"
import type { CollectionSite } from "../autonomy/collectionInventory"
import { classifyRecordOutcome, type RecordOutcome } from "../autonomy/collectionVerification"
import type { DiscoveredDefect } from "./defectDiscovery"
import type { DefectConfidenceClass } from "./defectDedupe"
import type { DefectReport } from "./defectInvestigation"

export interface CollectionDefectCandidate {
  id: string
  collectionKey: string
  collectionLabel: string
  recordKey: string
  title: string
  caseKey: string
  failure: string
  failedAssertion: string
  observedListingValue?: string
  observedDetailValue?: string
  expectationSource: "EXPLICIT_LABEL" | "SEMANTIC_RELATIONSHIP" | "VERIFIED_REPEATED_PATTERN" | "UNSUPPORTED"
  evidence: string[]
  classification: DefectConfidenceClass
  reproducible?: boolean
  reproductionAttempts: number
  successfulReproductions: number
  findingId?: string
  regressionKey?: string
}

const HARD = new Set(["EXPLICIT_LABEL", "SEMANTIC_RELATIONSHIP", "VERIFIED_REPEATED_PATTERN"])

function listingValueOf(outcome: RecordOutcome, record: CollectionRecord): string | undefined {
  const quoted = outcome.evidence[0]?.match(/listing value "([^"]+)"/)
  if (quoted?.[1]) return quoted[1]
  if (outcome.failure === "DETAIL_MISMATCH") return record.title
  return undefined
}

function expectationSource(record: CollectionRecord, value: string, plan: CollectionCasePlan, recordIndex: number): CollectionDefectCandidate["expectationSource"] {
  const labelled = record.fields.some(field => field.label && textKey(field.value) === textKey(value))
  if (valueShape(value) === "relative-time") return "UNSUPPORTED"
  if (labelled) return "EXPLICIT_LABEL"
  const expected = plan.records[recordIndex]?.expectedValues ?? []
  if (expected.some(item => textKey(item) === textKey(value))) return "VERIFIED_REPEATED_PATTERN"
  if (outcomeIsIdentity(value, record)) return "EXPLICIT_LABEL"
  return "UNSUPPORTED"
}

function outcomeIsIdentity(value: string, record: CollectionRecord): boolean {
  return textKey(value) === textKey(record.title)
}

function detailContradiction(detailText: string, listingValue: string): string | undefined {
  const shape = valueShape(listingValue)
  if (shape === "text") return undefined
  const pieces = detailText.split(/\n+/).map(line => line.replace(/^[^:]{1,40}:\s*/, "").trim()).filter(Boolean)
  const rivals = [...new Set(pieces.filter(piece => valueShape(piece) === shape && textKey(piece) !== textKey(listingValue)))]
  return rivals.length === 1 ? rivals[0] : undefined
}

/** A supported contradiction becomes a candidate. Agent limitations and weak hypotheses do not. */
export function candidateFromCollectionFailure(input: {
  site: CollectionSite
  record: CollectionRecord
  plan: CollectionCasePlan
  recordIndex: number
  outcome: RecordOutcome
  report: RunReport
}): CollectionDefectCandidate | undefined {
  const { site, record, plan, recordIndex, outcome, report } = input
  if (!outcome.possibleApplicationDefect) return undefined
  if (outcome.failure !== "ASSERTION_FAILURE" && outcome.failure !== "DETAIL_MISMATCH") return undefined
  if (record.ambiguity !== "none" || !record.recordKey) return undefined
  const listingValue = listingValueOf(outcome, record)
  if (!listingValue) return undefined
  const source = expectationSource(record, listingValue, plan, recordIndex)
  const verify = report.steps[plan.verifyStep[recordIndex] ?? -1]
  const detail = verify?.postObservation
  const detailText = detail ? visibleText(detail.root) : ""
  const candidate: CollectionDefectCandidate = {
    id: randomUUID(),
    collectionKey: site.collectionKey,
    collectionLabel: site.collection.label || site.collection.kind,
    recordKey: record.recordKey,
    title: record.title,
    caseKey: plan.caseKey,
    failure: outcome.failure,
    failedAssertion: listingValue,
    observedListingValue: listingValue,
    observedDetailValue: detailText ? detailContradiction(detailText, listingValue) : undefined,
    expectationSource: source,
    evidence: [
      `record ${record.recordKey} identified as ${record.identity}`,
      `listing value "${listingValue}" from ${source}`,
      ...outcome.evidence,
      detail ? `detail signature ${detail.signature}` : "detail observation unavailable",
      `case ${plan.caseKey}`,
    ],
    classification: HARD.has(source) ? "SUSPECTED" : "INCONCLUSIVE",
    reproductionAttempts: 0,
    successfulReproductions: 0,
  }
  if (!HARD.has(source)) {
    candidate.evidence.push("the expected value was not backed by a labelled field or a repeated supported pattern")
  }
  return candidate
}

export function attributeReplay(input: {
  site: CollectionSite
  record: CollectionRecord
  plan: CollectionCasePlan
  recordIndex: number
  report: RunReport
  listingValue: string
}): { classification: DefectConfidenceClass; reproduced: boolean; reason: string; outcome: RecordOutcome } {
  const outcome = classifyRecordOutcome({
    site: input.site,
    record: input.record,
    plan: input.plan,
    recordIndex: input.recordIndex,
    report: input.report,
    stoppingReason: "",
  })
  if (input.report.status === "error" || /driver|browser has been closed|not started/i.test(input.report.summary)) {
    return { classification: "ENVIRONMENT_FAILURE", reproduced: false, reason: input.report.summary, outcome }
  }
  if (outcome.failure === "DRIVER_FAILURE") {
    return { classification: "ENVIRONMENT_FAILURE", reproduced: false, reason: outcome.evidence[0] ?? "driver failure", outcome }
  }
  if (outcome.failure === "NAVIGATION_FAILURE" || outcome.failure === "TARGET_NOT_FOUND" || outcome.failure === "AMBIGUOUS_TARGET") {
    return { classification: "AGENT_FAILURE", reproduced: false, reason: outcome.evidence[0] ?? outcome.failure, outcome }
  }
  if (outcome.status === "detail_verified") {
    return { classification: "INCONCLUSIVE", reproduced: false, reason: "the fresh observation no longer contradicted the listing", outcome }
  }
  const replayValue = listingValueOf(outcome, input.record)
  if (outcome.possibleApplicationDefect && replayValue && textKey(replayValue) === textKey(input.listingValue)) {
    return { classification: "SUSPECTED", reproduced: true, reason: `reproduced: listing value "${input.listingValue}" is still absent from the detail`, outcome }
  }
  return { classification: "INCONCLUSIVE", reproduced: false, reason: outcome.evidence[0] ?? "the replay did not reobserve the same contradiction", outcome }
}

export async function reproduceCollectionCandidate(input: {
  candidate: CollectionDefectCandidate
  testCase: TestCase
  site: CollectionSite
  record: CollectionRecord
  plan: CollectionCasePlan
  recordIndex: number
  driver: DeviceDriver
  appId: string
  readOnly: boolean
  attempts?: number
}): Promise<CollectionDefectCandidate> {
  const attempts = Math.max(1, Math.min(input.attempts ?? 2, 2))
  let candidate = { ...input.candidate }
  if (!HARD.has(candidate.expectationSource) || !candidate.observedListingValue) {
    return { ...candidate, classification: "INCONCLUSIVE", reproducible: false }
  }
  for (let attempt = 1; attempt <= attempts; attempt++) {
    candidate.reproductionAttempts++
    try {
      const report = await runCase({
        ir: compileCase(input.testCase),
        driver: input.driver,
        appId: input.appId,
        mode: "auto",
        allowDestructive: false,
        readOnly: input.readOnly,
        screenshots: false,
        verifyTimeoutMs: 4_000,
        maxAttempts: 2,
        externalDriver: true,
      })
      const attributed = attributeReplay({
        site: input.site,
        record: input.record,
        plan: input.plan,
        recordIndex: input.recordIndex,
        report,
        listingValue: candidate.observedListingValue,
      })
      candidate.evidence.push(`reproduction ${attempt}: ${attributed.reason}`)
      if (attributed.classification === "AGENT_FAILURE" || attributed.classification === "ENVIRONMENT_FAILURE") {
        return { ...candidate, classification: attributed.classification, reproducible: false }
      }
      if (attributed.reproduced) candidate.successfulReproductions++
      else return { ...candidate, classification: "INCONCLUSIVE", reproducible: false }
    } catch (error) {
      candidate.evidence.push(`reproduction ${attempt}: ${String(error)}`)
      return { ...candidate, classification: "ENVIRONMENT_FAILURE", reproducible: false }
    }
  }
  const confirmed = candidate.successfulReproductions === candidate.reproductionAttempts && candidate.reproductionAttempts >= 2
  return {
    ...candidate,
    reproducible: candidate.successfulReproductions > 0,
    classification: confirmed ? "CONFIRMED" : candidate.successfulReproductions > 0 ? "SUSPECTED" : "INCONCLUSIVE",
  }
}

export function findingFromCandidate(candidate: CollectionDefectCandidate, location: string): DiscoveredDefect | undefined {
  if (candidate.classification !== "CONFIRMED" && candidate.classification !== "SUSPECTED") return undefined
  if (!candidate.reproducible || !HARD.has(candidate.expectationSource)) return undefined
  const value = candidate.observedListingValue ?? candidate.failedAssertion
  return {
    id: candidate.findingId ?? candidate.id,
    kind: "cross_view_inconsistency",
    status: candidate.classification === "CONFIRMED" ? "confirmed" : "suspected",
    title: `Listing and detail disagree for "${candidate.title.slice(0, 60)}"`,
    severity: "high",
    confidence: candidate.classification === "CONFIRMED" ? 0.86 : 0.62,
    description: candidate.observedDetailValue
      ? `The listing shows "${value}" and the detail shows "${candidate.observedDetailValue}".`
      : `The listing shows "${value}", and the detail of the same record does not.`,
    evidence: {
      action: `open ${candidate.title}`,
      location,
      targetLabel: candidate.title,
      context: [
        `collection=${candidate.collectionKey}`,
        `record=${candidate.recordKey}`,
        `value=${value}`,
        `source=${candidate.expectationSource}`,
        `case=${candidate.caseKey}`,
        candidate.evidence.slice(0, 4).join(" | "),
      ].join("; "),
    },
  }
}

export function investigationFromCandidate(input: {
  candidate: CollectionDefectCandidate
  testCase: TestCase
  baseUrl: string
  platform: TestCase["platforms"][number]
}): DefectReport {
  const { candidate, testCase } = input
  const regressionCase: TestCase = {
    ...testCase,
    key: `REG-${testCase.key}`,
    title: `Regression: ${testCase.title}`,
    tags: [...new Set([...testCase.tags, "regression", "defect", "collection"])],
  }
  const confidence = candidate.classification === "CONFIRMED"
    ? "confirmed"
    : candidate.classification === "SUSPECTED"
      ? "suspected"
      : "unreproducible"
  const category = candidate.classification === "AGENT_FAILURE"
    ? "agent_planning_error"
    : candidate.classification === "ENVIRONMENT_FAILURE"
      ? "environment_failure"
      : candidate.classification === "INCONCLUSIVE"
        ? "unknown"
        : "application_defect"
  return {
    id: `DEFECT-${candidate.id.slice(0, 8).toUpperCase()}`,
    title: `[${category.toUpperCase()}] ${candidate.title} contradicted its listing`,
    category,
    severity: "major",
    confidence,
    preconditions: [`Collection: ${candidate.collectionLabel}`, `Record: ${candidate.recordKey}`],
    reproductionSteps: testCase.steps.map((step, index) => `Step ${index + 1}: ${step.action}`),
    expectedBehavior: `The detail of "${candidate.title}" shows the listing value "${candidate.observedListingValue ?? candidate.failedAssertion}".`,
    actualBehavior: candidate.observedDetailValue
      ? `The detail showed "${candidate.observedDetailValue}".`
      : `The detail did not show "${candidate.observedListingValue ?? candidate.failedAssertion}".`,
    violatedAssertion: candidate.failedAssertion,
    reproductionAttempts: candidate.reproductionAttempts,
    successfulReproductions: candidate.successfulReproductions,
    signals: { crashes: [], consoleErrors: [], networkErrors: [] },
    regressionCase,
    playwrightScript: exportToPlaywrightScript(regressionCase, { baseUrl: input.baseUrl }),
    createdAt: new Date().toISOString(),
  }
}

export function candidateFingerprint(candidate: CollectionDefectCandidate): string {
  return `collection|${candidate.collectionKey}|${candidate.recordKey}|${textKey(candidate.observedListingValue ?? candidate.failedAssertion)}`
}
