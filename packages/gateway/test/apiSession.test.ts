import { readFile, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { it, expect } from "vitest"
import { startHealthyApi } from "../../api-testing-agent/fixtures/healthy-api/server"
import { tempDir } from "../../tools/test/tempDir"
import { Gateway } from "../src/gateway"

it("runs autonomous contract checks without a UI driver and fails closed on empty execution", async () => {
  const root = tempDir("uta-contract")
  const gateway = new Gateway({
    workspaceRoot: root, casesDir: root, stateDir: root, runsDir: root,
    createDriver: () => { throw new Error("unexpected driver") },
  })
  await writeFile(join(root, "spec.json"), JSON.stringify({
    openapi: "3.0.3", info: { title: "Catalog", version: "1" },
    paths: { "/api/items": { get: { responses: { "200": { description: "OK", content: { "application/json": { schema: { type: "object" } } } } } } } },
  }))
  const api = await startHealthyApi()
  try {
    const target = { platform: "api", baseUrl: api.url, specification: "spec.json" }
    const objective = "Verify the API contract"
    const report = await gateway.call("autonomous_test", { target, objective }) as { sessionId: string }
    expect(report).toMatchObject({ status: "PASSED", objectiveCompleted: true, objective, api: { mode: "read-only" } })
    const stored = await readFile(join(root, "api", report.sessionId, "autonomous-report.json"), "utf8")
    expect(JSON.parse(stored)).toEqual(report)
    expect(await gateway.call("autonomous_test", { target, objective, maxActions: 0 })).toMatchObject({
      status: "INCOMPLETE", objectiveCompleted: false, api: { counters: { requests: 0 } },
    })
    await expect(gateway.call("autonomous_test", {
      target: { ...target, environment: "production" }, includeApiMutations: true,
    })).rejects.toThrow(/production/i)
  } finally {
    await api.close()
  }
})
