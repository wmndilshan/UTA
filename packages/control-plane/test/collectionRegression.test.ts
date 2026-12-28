import { describe, expect, it } from "vitest"
import {
  ACTION_TYPES,
  discoverCollections,
  emptySignals,
  ok,
  screenSignature,
  SnapshotCache,
  TestCase,
  type Action,
  type ActionResult,
  type AppState,
  type ArtifactRef,
  type CapabilityMatrix,
  type CapabilityStatus,
  type DeviceDriver,
  type Observation,
  type UiNode,
} from "@uta/core"
import { compileCase, generateCollectionCases } from "@uta/testgen"
import { runCase } from "../src/runner"
import { learnDetailContract } from "../src/autonomy/collectionVerification"

let seq = 0
const el = (role: string, children: UiNode[] = [], extra: Partial<UiNode> = {}): UiNode => ({
  id: `${role}-${++seq}`,
  role,
  enabled: true,
  children,
  ...extra,
})
const text = (value: string): UiNode => el("text", [], { text: value })

class OfferDetailDriver implements DeviceDriver {
  readonly platform = "web" as const
  listing = true
  private readonly snapshots = new SnapshotCache()
  constructor(public detailBank: string) {}
  capabilities(): CapabilityMatrix {
    const actions = Object.fromEntries(ACTION_TYPES.map(type => [type, "LIVE_VERIFIED" as CapabilityStatus])) as CapabilityMatrix["actions"]
    return { platform: "web", driver: "offer-detail", actions, observe: "LIVE_VERIFIED", screenshot: "LIVE_VERIFIED", logs: "LIVE_VERIFIED" }
  }
  async start(): Promise<void> {}
  async stop(): Promise<ArtifactRef[]> { return [] }
  async screenshot(): Promise<Buffer> { return Buffer.from("") }
  async appState(): Promise<AppState> {
    return { appId: "offers", foreground: true, location: this.listing ? "http://offers.local/list" : "http://offers.local/detail" }
  }
  async observe(): Promise<Observation> {
    const root: UiNode = this.listing
      ? el("document", [
          el("table", [
            el("row", [el("columnheader", [text("Bank")], { name: "Bank" }), el("columnheader", [text("Title")], { name: "Title" })]),
            el("row", [
              el("cell", [text("BOC")], { name: "BOC" }),
              el("cell", [el("button", [text("40% off at Colombo City Centre")], { name: "40% off at Colombo City Centre", clickable: true })], { name: "40% off at Colombo City Centre" }),
            ]),
          ], { name: "Offer list" }),
        ])
      : el("document", [
          el("heading", [text("40% off at Colombo City Centre")], { name: "40% off at Colombo City Centre" }),
          text(`Bank: ${this.detailBank}`),
        ])
    const snapshotId = this.snapshots.remember(root)
    return { snapshotId, platform: "web", capturedAt: "", app: await this.appState(), root, signature: screenSignature(root), nodeCount: 8, truncated: false, signals: emptySignals() }
  }
  async perform(action: Action): Promise<ActionResult> {
    const nodes = this.snapshots.check(action)
    if (!Array.isArray(nodes)) return nodes
    this.snapshots.invalidate()
    if (action.type === "tap") this.listing = false
    if (action.type === "launchApp" || action.type === "back") this.listing = true
    return ok()
  }
}

describe("listing/detail contradiction stays RED until the application is corrected", () => {
  it("fails the same assertions on a defective detail and passes after the listing value is restored", async () => {
    const listing = await new OfferDetailDriver("BOC").observe()
    const collection = discoverCollections(listing.root)[0]!
    const record = collection.records[0]!
    const detail = el("document", [
      el("heading", [text(record.title)], { name: record.title }),
      text("Bank: BOC"),
    ])
    const generated = generateCollectionCases({
      platform: "web",
      collection,
      records: [record],
      detailContract: learnDetailContract(record, detail),
      includeMultiRecord: false,
    })
    const testCase = generated.cases[0]!.testCase
    const expected = [...generated.plans[0]!.records[0]!.expectedValues]
    expect(expected).toContain("BOC")

    const defective = new OfferDetailDriver("WRONG BANK")
    const red = await runCase({ ir: compileCase(TestCase.parse(testCase)), driver: defective, appId: "offers", screenshots: false, mode: "auto", maxAttempts: 1, verifyTimeoutMs: 200 })
    expect(red.status).toBe("failed")
    expect(red.steps.at(-1)?.assertions.some(entry => entry.status === "fail" && entry.assertion.kind === "textContains" && entry.assertion.text === "BOC")).toBe(true)

    const corrected = new OfferDetailDriver("BOC")
    const green = await runCase({ ir: compileCase(TestCase.parse(testCase)), driver: corrected, appId: "offers", screenshots: false, mode: "auto", maxAttempts: 1, verifyTimeoutMs: 200 })
    expect(green.status).toBe("passed")
    expect(generated.plans[0]!.records[0]!.expectedValues).toEqual(expected)
    expect(testCase.steps.at(-1)?.expect?.some(assertion => assertion.kind === "textContains" && assertion.text === "BOC")).toBe(true)
  })
})
