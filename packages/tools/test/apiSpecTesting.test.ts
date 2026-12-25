import { join, resolve } from "node:path"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { startDefectiveApi } from "../../api-testing-agent/fixtures/defective-api/server"
import type { FixtureHandle } from "../../api-testing-agent/fixtures/lib/fixtureServer"
import type { AgentEvent } from "api-testing-agent"
import { QAToolRegistry } from "../src/registry"
import type { ApiSpecRunData } from "../src/api/specApiTesting"
import type { ToolExecutionContext } from "../src/types"
import { tempDir } from "./tempDir"

const API_PACKAGE = resolve(import.meta.dirname, "../../api-testing-agent")
const SPECIFICATION = join(API_PACKAGE, "fixtures/defective-api/openapi.yaml")

let api: FixtureHandle
let ctx: ToolExecutionContext
let registry: QAToolRegistry

beforeAll(async () => {
  api = await startDefectiveApi()
  const dir = tempDir("uta-api-spec-tools-")
  ctx = { workspaceRoot: API_PACKAGE, stateDir: dir, runsDir: dir }
  registry = new QAToolRegistry()
})

afterAll(async () => {
  await api.close()
})

describe("specification-driven API tools", () => {
  it("discovers an OpenAPI contract through the existing route tool", async () => {
    const result = await registry.call("api_discover_routes", { specification: SPECIFICATION }, ctx)
    expect(result.status).toBe("success")
    expect(result.data).toMatchObject({ engine: "api-testing-agent", count: 12 })
  })

  it("runs, persists, reports and replays real API regressions", async () => {
    const events: AgentEvent[] = []
    const outputDir = join(ctx.runsDir!, "artifacts")
    const run = await registry.call("api_run_tests", {
      baseUrl: api.url,
      specification: SPECIFICATION,
      environment: "test",
      includeMutations: true,
      seed: 42,
      budgets: { maxRequests: 500, maxTestCases: 300 },
      outputDir,
    }, { ...ctx, onApiEvent: event => events.push(event) })
    expect(run.status).toBe("success")
    const data = run.data as ApiSpecRunData
    expect(data.status).toBe("completed")
    expect(data.confirmed).toBeGreaterThan(0)
    expect(data.artifacts.dir).toBe(join(outputDir, data.runId))
    expect(events.some(event => event.type === "run.completed")).toBe(true)

    const report = await registry.call("api_get_report", { runId: data.runId, outputDir }, ctx)
    expect(report.status).toBe("success")
    expect(report.data).toMatchObject({ runId: data.runId, schemaVersion: "1.0" })

    const replay = await registry.call("api_replay", {
      runId: data.runId,
      baseUrl: api.url,
      includeMutations: true,
      outputDir,
    }, ctx)
    expect(replay.status).toBe("success")
    expect(replay.data).toMatchObject({ runId: data.runId, status: "RED" })
  }, 120_000)

  it("refuses production mutations and specs outside the authorized workspace", async () => {
    const production = await registry.call("api_run_tests", {
      baseUrl: api.url,
      specification: SPECIFICATION,
      environment: "production",
      includeMutations: true,
    }, ctx)
    expect(production.status).toBe("failed")
    expect(production.error?.code).toBe("CONFIG_ERROR")

    const escaped = await registry.call("api_discover_routes", { specification: "../tools/package.json" }, ctx)
    expect(escaped.status).toBe("failed")
    expect(escaped.error?.message).toContain("escapes authorized workspace")
  })
})
