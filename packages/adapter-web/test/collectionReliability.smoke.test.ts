import { join } from "node:path"
import type { Server } from "node:http"
import type { AddressInfo } from "node:net"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { AppTarget, type ArtifactRef, type ArtifactStore } from "@uta/core"
import { runAutonomousTestingSession } from "../../control-plane/src/autonomy/autonomousSession"
import { WebDriver } from "../src"
import { startFixtureServer } from "../../../fixtures/web/server.mjs"
import { tempDir } from "../../tools/test/tempDir"

class TempArtifacts implements ArtifactStore {
  readonly dir = tempDir("uta-reliability-smoke-")
  pathFor(name: string) { return join(this.dir, name) }
  async put(name: string, data: Buffer | string, kind: ArtifactRef["kind"]): Promise<ArtifactRef> {
    const { writeFileSync } = await import("node:fs")
    writeFileSync(this.pathFor(name), data)
    return { id: name, kind, path: this.pathFor(name) }
  }
}

async function runFixture(variant: string, objective: string) {
  const server = await startFixtureServer(0)
  const { port } = server.address() as AddressInfo
  const target = AppTarget.parse({ platform: "web", baseUrl: `http://127.0.0.1:${port}/collection-reliability.html?variant=${variant}` }) as Extract<AppTarget, { platform: "web" }>
  const driver = new WebDriver(target, new TempArtifacts())
  await driver.start()
  try {
    return await runAutonomousTestingSession({
      driver,
      appId: `reliability-${variant}`,
      objective,
      artifactDir: tempDir(`uta-reliability-${variant}-`),
      budgets: { maxActions: 180, maxTestCases: 12, maxScreens: 3, maxRuntimeMs: 150_000 },
    })
  } finally {
    await driver.stop()
    server.close()
  }
}

describe("controlled collection reliability variants", () => {
  it("verifies supported fields on mixed layouts and does not invent defects from optional badges", async () => {
    const report = await runFixture("healthy", "Explore in read-only mode. Open identifiable records and verify their details.")
    const progress = report.collectionProgress!
    expect(progress.detailVerified).toBeGreaterThan(0)
    expect(report.defects).toEqual([])
    expect(progress.defectCandidates ?? []).toEqual([])
    const failedOptional = progress.collections!.flatMap(collection => collection.records).filter(record => record.failure === "ASSERTION_FAILURE")
    expect(failedOptional).toEqual([])
    expect(progress.collections!.flatMap(collection => collection.records).filter(record => record.possibleApplicationDefect)).toEqual([])
    expect(report.defects).toEqual([])
    const activity = progress.collections!.find(collection => collection.label === "Activity feed")
    expect(activity?.recordsObserved ?? 0).toBeGreaterThan(10)
    expect(activity?.enumeration ?? "").toMatch(/ENUMERATION_/)
    expect(new Set(activity?.records.map(record => record.recordKey) ?? []).size).toBe(activity?.recordsObserved)
    const verifiedBeyondFirstWindow = (activity?.records ?? []).filter(record => {
      const n = Number((record.title.match(/(\d+)\s*$/) ?? [])[1])
      return record.status === "detail_verified" && n > 4
    })
    expect(verifiedBeyondFirstWindow.length).toBeGreaterThan(0)
    expect(progress.fieldVerified ?? 0).toBeGreaterThan(0)
    const offers = progress.collections!.find(collection => collection.label === "Offer cards")
    expect(offers?.unexercisedActions).toEqual(expect.arrayContaining(["Save", "Favorite"]))
  }, 180_000)

  it("does not guess between two records that show the same values", async () => {
    const report = await runFixture("ambiguous", "Explore in read-only mode. Open identifiable records and verify their details.")
    const twins = report.collectionProgress!.collections!.find(collection => collection.label === "Twin drafts")
    expect(twins?.ambiguous).toBe(2)
    expect(twins?.verified).toBe(0)
    expect(twins?.records.filter(record => record.status === "ambiguous").every(record => record.failure === "AMBIGUOUS_TARGET")).toBe(true)
    expect(report.defects).toEqual([])
  }, 180_000)

  it("detects a genuine listing/detail contradiction on the defective variant", async () => {
    const report = await runFixture("defective", "Open identifiable records and verify their details.")
    const bad = report.collectionProgress!.collections!.flatMap(collection => collection.records).find(record => record.title === "Beta Mart weekend")
    expect(bad?.status).toBe("failed")
    expect(bad?.possibleApplicationDefect).toBe(true)
    expect(report.collectionProgress!.failureCounts?.ASSERTION_FAILURE ?? 0).toBeGreaterThan(0)
    expect(report.collectionProgress!.defectCandidates?.some(candidate => candidate.title === "Beta Mart weekend" && candidate.reproducible)).toBe(true)
    expect(report.defects.some(defect => defect.kind === "cross_view_inconsistency" && defect.evidence.targetLabel === "Beta Mart weekend")).toBe(true)
    expect(report.defects).toHaveLength(1)
  }, 240_000)
})
