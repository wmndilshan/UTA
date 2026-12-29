import { createHash } from "node:crypto"
import { readFileSync, symlinkSync, writeFileSync } from "node:fs"
import { execFile } from "node:child_process"
import { promisify } from "node:util"
import { basename, join, resolve } from "node:path"
import type { AddressInfo } from "node:net"
import { describe, expect, it } from "vitest"
import { AppTarget, type ArtifactRef, type ArtifactStore } from "@uta/core"
import { runAutonomousTestingSession } from "../../control-plane/src/autonomy/autonomousSession"
import { WebDriver } from "../src"
import { startFixtureServer } from "../../../fixtures/web/server.mjs"
import { tempDir } from "../../tools/test/tempDir"
import { TICKET_DESK_LABELS } from "./ticketDesk.labels"

const execFileAsync = promisify(execFile)

class TempArtifacts implements ArtifactStore {
  readonly dir = tempDir("uta-ticket-smoke-")
  pathFor(name: string) { return join(this.dir, name) }
  async put(name: string, data: Buffer | string, kind: ArtifactRef["kind"]): Promise<ArtifactRef> {
    writeFileSync(this.pathFor(name), data)
    return { id: name, kind, path: this.pathFor(name) }
  }
}

async function runDesk(variant: "healthy" | "defective") {
  const server = await startFixtureServer(0)
  const { port } = server.address() as AddressInfo
  const baseUrl = `http://127.0.0.1:${port}/ticket-desk.html?variant=${variant}`
  const artifactDir = tempDir(`uta-ticket-${variant}-`)
  const driver = new WebDriver(AppTarget.parse({ platform: "web", baseUrl }) as Extract<AppTarget, { platform: "web" }>, new TempArtifacts())
  await driver.start()
  try {
    const report = await runAutonomousTestingSession({
      driver,
      appId: `ticket-desk-${variant}`,
      target: AppTarget.parse({ platform: "web", baseUrl }),
      objective: "Explore in read-only mode. Open identifiable records and verify their details.",
      artifactDir,
      budgets: { maxActions: 160, maxTestCases: 12, maxScreens: 3, maxRuntimeMs: 150_000 },
    })
    return { report, artifactDir }
  } finally {
    await driver.stop()
    server.close()
  }
}

describe("ticket desk holdout", () => {
  it("reports no product defect on the healthy desk", async () => {
    const { report } = await runDesk("healthy")
    expect(report.defects).toEqual([])
    expect(report.collectionProgress?.defectCandidates ?? []).toEqual([])
    expect(TICKET_DESK_LABELS.healthy.defects).toEqual([])
    expect(report.collectionProgress?.detailVerified ?? 0).toBeGreaterThan(0)
    expect(report.collectionProgress?.fieldVerified ?? 0).toBeGreaterThan(0)
    const optionalOnly = report.collectionProgress!.collections!.flatMap(collection => collection.records)
      .filter(record => record.title === "Badge reader offline" && record.status === "failed")
    expect(optionalOnly).toEqual([])
  }, 180_000)

  it("admits the seeded owner contradiction and replays one regression RED then GREEN", async () => {
    const defective = await runDesk("defective")
    const finding = defective.report.defects.find(defect => defect.kind === "cross_view_inconsistency")
    expect(finding?.evidence.context).toMatch(/T-118|Badge reader offline/)
    expect(finding?.evidence.targetLabel).toMatch(/Badge reader offline/)
    expect(TICKET_DESK_LABELS.defective.defects).toEqual(["T-118"])
    expect(defective.report.defects).toHaveLength(1)
    const investigation = defective.report.investigations.find(item => item.playwrightScript)
    expect(investigation?.playwrightScript).toBeTruthy()
    const scriptPath = join(defective.artifactDir, "regressions", `${investigation!.regressionCase!.key}.spec.ts`)
    const script = readFileSync(scriptPath, "utf8")
    expect(script).toBe(investigation!.playwrightScript)
    expect(script).toContain("Asha Fernando")
    const hash = createHash("sha256").update(script).digest("hex")

    const runnerDir = tempDir("uta-ticket-regression-")
    symlinkSync(resolve(__dirname, "../node_modules"), resolve(runnerDir, "node_modules"), "junction")
    const replayPath = resolve(runnerDir, basename(scriptPath))
    writeFileSync(replayPath, script)
    const runner = resolve(__dirname, "../node_modules/playwright/cli.js")
    const server = await startFixtureServer(0)
    const { port } = server.address() as AddressInfo
    const runScript = async (variant: "defective" | "healthy") => {
      try {
        const result = await execFileAsync(process.execPath, [runner, "test", basename(replayPath), "--reporter=line"], {
          cwd: runnerDir,
          encoding: "utf8",
          env: { ...process.env, CI: "1", AUT_BASE_URL: `http://127.0.0.1:${port}/ticket-desk.html?variant=${variant}` },
          timeout: 60_000,
        })
        return { passed: true, output: `${result.stdout}${result.stderr}` }
      } catch (error) {
        const err = error as { stdout?: string; stderr?: string }
        return { passed: false, output: `${err.stdout ?? ""}${err.stderr ?? ""}` }
      }
    }
    try {
      const red = await runScript("defective")
      const green = await runScript("healthy")
      expect(red.output).not.toMatch(/No tests found|browserType\.launch|ECONNREFUSED/i)
      expect(red.passed).toBe(false)
      expect(red.output).toMatch(/Asha Fernando/)
      expect(green.output).not.toMatch(/No tests found|browserType\.launch|ECONNREFUSED/i)
      expect(green.passed).toBe(true)
      expect(createHash("sha256").update(readFileSync(replayPath)).digest("hex")).toBe(hash)
      expect(createHash("sha256").update(readFileSync(scriptPath)).digest("hex")).toBe(hash)
    } finally {
      server.close()
    }
  }, 240_000)
})
