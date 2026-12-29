import { describe, expect, it } from "vitest"
import { emptySignals, type CollectionRecord, type RunReport, type UiNode } from "@uta/core"
import { attributeReplay, candidateFingerprint, candidateFromCollectionFailure, findingFromCandidate } from "../src/defects/collectionDefects"
import { defectFingerprint } from "../src/defects/defectDedupe"
import type { CollectionSite } from "../src/autonomy/collectionInventory"
import type { CollectionCasePlan } from "@uta/testgen"

const record = (extra: Partial<CollectionRecord> = {}): CollectionRecord => ({
  nodeId: "r1",
  role: "row",
  recordKey: "40% off at Colombo City Centre",
  identity: "text",
  title: "40% off at Colombo City Centre",
  segments: ["BOC", "40% off at Colombo City Centre", "APPROVED"],
  fields: [
    { label: "Bank", value: "BOC", nodeId: "c1" },
    { label: "Title", value: "40% off at Colombo City Centre", nodeId: "c2" },
  ],
  actions: [],
  open: { nodeId: "b1", role: "button", label: "40% off at Colombo City Centre", kind: "open", basis: "name-control" },
  ambiguity: "none",
  confidence: 0.9,
  ...extra,
})

const site = (item: CollectionRecord): CollectionSite => ({
  collectionKey: "offers",
  collectionIndex: 0,
  collection: {
    kind: "table",
    containerId: "t",
    containerRole: "table",
    label: "Offer list",
    columns: ["Bank", "Title"],
    records: [item],
    recordQuery: { role: "row" },
    filters: [],
    pagination: { kind: "none", evidence: "none" },
    virtualized: false,
    confidence: 0.9,
    evidence: [],
  },
  visit: {
    observation: {
      snapshotId: "s",
      platform: "web",
      capturedAt: "",
      app: { appId: "admin", foreground: true, location: "http://admin.local/offers" },
      root: { id: "root", role: "document", enabled: true, children: [] } as UiNode,
      signature: "sig",
      nodeCount: 1,
      truncated: false,
      signals: emptySignals(),
    },
    path: [],
    scrolls: 0,
  },
  openSteps: [],
})

const plan: CollectionCasePlan = {
  caseKey: "COL-OFFER-1-R2",
  kind: "record-detail",
  collectionKey: "offers",
  records: [{ recordKey: "40% off at Colombo City Centre", title: "40% off at Colombo City Centre", expectedValues: ["BOC"] }],
  openStep: [0],
  verifyStep: [1],
  returnStep: [],
}

const report = { status: "failed", summary: "failed", steps: [] } as unknown as RunReport

describe("collection defect candidates", () => {
  it("admits a labelled listing value that the detail contradicted", () => {
    const item = record()
    const candidate = candidateFromCollectionFailure({
      site: site(item),
      record: item,
      plan,
      recordIndex: 0,
      report,
      outcome: {
        recordKey: item.recordKey,
        title: item.title,
        status: "failed",
        failure: "ASSERTION_FAILURE",
        fieldsAsserted: 0,
        possibleApplicationDefect: true,
        evidence: ['listing value "BOC" is not on the detail'],
      },
    })
    expect(candidate?.expectationSource).toBe("EXPLICIT_LABEL")
    expect(candidate?.observedListingValue).toBe("BOC")
    expect(findingFromCandidate({ ...candidate!, classification: "CONFIRMED", reproducible: true }, "http://admin.local/detail")).toMatchObject({
      kind: "cross_view_inconsistency",
      status: "confirmed",
    })
  })

  it("does not admit an unsupported positional hypothesis", () => {
    const item = record({ fields: [], segments: ["Alpha Cafe", "2.8 km"] , title: "Alpha Cafe lunch", recordKey: "Alpha Cafe lunch" })
    const candidate = candidateFromCollectionFailure({
      site: site(item),
      record: item,
      plan: { ...plan, records: [{ recordKey: item.recordKey, title: item.title, expectedValues: [] }] },
      recordIndex: 0,
      report,
      outcome: {
        recordKey: item.recordKey,
        title: item.title,
        status: "failed",
        failure: "ASSERTION_FAILURE",
        fieldsAsserted: 0,
        possibleApplicationDefect: true,
        evidence: ['listing value "2.8 km" is not on the detail'],
      },
    })
    expect(candidate?.expectationSource).toBe("UNSUPPORTED")
    expect(candidate?.classification).toBe("INCONCLUSIVE")
    expect(findingFromCandidate(candidate!, "http://example")).toBeUndefined()
  })

  it("does not admit a live countdown as a product contradiction", () => {
    const item = record({
      fields: [],
      segments: ["Alpha Cafe", "දින 2ක් ඉතිරියි"],
      title: "Alpha Cafe lunch",
      recordKey: "Alpha Cafe lunch",
    })
    const candidate = candidateFromCollectionFailure({
      site: site(item),
      record: item,
      plan: { ...plan, records: [{ recordKey: item.recordKey, title: item.title, expectedValues: ["දින 2ක් ඉතිරියි"] }] },
      recordIndex: 0,
      report,
      outcome: {
        recordKey: item.recordKey,
        title: item.title,
        status: "failed",
        failure: "ASSERTION_FAILURE",
        fieldsAsserted: 0,
        possibleApplicationDefect: true,
        evidence: ['listing value "දින 2ක් ඉතිරියි" is not on the detail'],
      },
    })
    expect(candidate?.expectationSource).toBe("UNSUPPORTED")
    expect(findingFromCandidate(candidate!, "offers")).toBeUndefined()
  })

  it("does not treat an agent limitation as a candidate", () => {
    const item = record()
    expect(candidateFromCollectionFailure({
      site: site(item),
      record: item,
      plan,
      recordIndex: 0,
      report,
      outcome: {
        recordKey: item.recordKey,
        title: item.title,
        status: "failed",
        failure: "TARGET_NOT_FOUND",
        fieldsAsserted: 0,
        evidence: ["scroll-hunt missed the record"],
      },
    })).toBeUndefined()
  })

  it("fingerprints the same record and listing value once", () => {
    const item = record()
    const base = candidateFromCollectionFailure({
      site: site(item),
      record: item,
      plan,
      recordIndex: 0,
      report,
      outcome: {
        recordKey: item.recordKey,
        title: item.title,
        status: "failed",
        failure: "ASSERTION_FAILURE",
        fieldsAsserted: 1,
        possibleApplicationDefect: true,
        evidence: ['listing value "BOC" is not on the detail'],
      },
    })!
    expect(candidateFingerprint(base)).toBe(candidateFingerprint({ ...base, caseKey: "COL-OFFER-1-R2-PROBE", id: "other" }))
  })

  it("attributes a vanished contradiction, a missed target and a driver loss separately", () => {
    const item = record()
    const verified = attributeReplay({
      site: site(item),
      record: item,
      plan,
      recordIndex: 0,
      listingValue: "BOC",
      report: {
        status: "passed",
        summary: "passed",
        steps: [
          { index: 0, status: "passed", assertions: [], description: "open", approvals: [], attempts: 1, recoveries: [] },
          {
            index: 1, status: "passed", description: "verify", approvals: [], attempts: 1, recoveries: [],
            assertions: [
              { assertion: { kind: "textContains", text: item.title, provenance: "user_requirement" }, status: "pass", detail: "name" },
              { assertion: { kind: "textContains", text: "BOC", provenance: "model_hypothesis" }, status: "pass", detail: "bank" },
            ],
            postObservation: {
              snapshotId: "d", platform: "web", capturedAt: "", signature: "detail", nodeCount: 4, truncated: false, signals: emptySignals(),
              app: { appId: "admin", foreground: true, location: "http://admin.local/detail" },
              root: { id: "root", role: "document", enabled: true, children: [
                { id: "h", role: "heading", name: item.title, enabled: true, children: [] },
                { id: "b", role: "text", name: "BOC", enabled: true, children: [] },
              ] },
            },
          },
        ],
      } as unknown as RunReport,
    })
    expect(verified.classification).toBe("INCONCLUSIVE")

    const missing = attributeReplay({
      site: site(item),
      record: item,
      plan,
      recordIndex: 0,
      listingValue: "BOC",
      report: {
        status: "failed",
        summary: "failed",
        steps: [{ index: 0, status: "failed", error: "not_found", assertions: [], description: "open", approvals: [], attempts: 1, recoveries: [] }],
      } as unknown as RunReport,
    })
    expect(missing.classification).toBe("AGENT_FAILURE")

    const lost = attributeReplay({
      site: site(item),
      record: item,
      plan,
      recordIndex: 0,
      listingValue: "BOC",
      report: { status: "error", summary: "browser has been closed", steps: [] } as unknown as RunReport,
    })
    expect(lost.classification).toBe("ENVIRONMENT_FAILURE")
  })

  it("deduplicates the same collection contradiction across case keys", () => {
    const item = record()
    const candidate = candidateFromCollectionFailure({
      site: site(item),
      record: item,
      plan,
      recordIndex: 0,
      report,
      outcome: {
        recordKey: item.recordKey,
        title: item.title,
        status: "failed",
        failure: "ASSERTION_FAILURE",
        fieldsAsserted: 0,
        possibleApplicationDefect: true,
        evidence: ['listing value "BOC" is not on the detail'],
      },
    })!
    const first = findingFromCandidate({ ...candidate, classification: "CONFIRMED", reproducible: true }, "http://admin.local/detail")!
    const second = findingFromCandidate({ ...candidate, caseKey: "COL-OFFER-1-R2-PROBE", classification: "SUSPECTED", reproducible: true, id: "other" }, "http://admin.local/detail")!
    expect(defectFingerprint(first)).toBe(defectFingerprint(second))
  })
})
