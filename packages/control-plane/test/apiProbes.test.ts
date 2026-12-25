import { execFile } from "node:child_process"
import { createServer } from "node:http"
import { join } from "node:path"
import { writeFileSync } from "node:fs"
import { promisify } from "node:util"
import { describe, expect, it } from "vitest"
import { executeApiTests, generateApiTests, type ApiTestResult } from "@uta/tools"
import { apiResultsToFindings } from "../src/api/crossLayer"
import { synthesizePlaywrightFromFindings } from "../src/api/playwrightApiRegression"
import { tempDir } from "../../tools/test/tempDir"

/**
 * Phase 19: the API tester against a small real API on loopback. Each defect class is switched on
 * separately, so every probe is shown to stay quiet for correct behaviour and to report exactly
 * its own class — nothing else — for the defective one.
 */

type Widget = { id: string; name: string; price: number; status: string }
/** What a create answers: the widget plus a total the server works out itself. */
const withTotal = (widget: Widget) => ({ ...widget, total: widget.price * 2 })
type Behaviour = { unknownIdCrashes?: boolean; createNotStored?: boolean; actionStateNotStored?: boolean; negativePriceAccepted?: boolean }

function widgetApi(behaviour: Behaviour): Promise<{ baseUrl: string; close: () => Promise<void> }> {
  const widgets: Widget[] = [{ id: "w1", name: "Bolt", price: 1.5, status: "draft" }]
  let next = 2
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1")
    const reply = (status: number, body: unknown) => {
      res.writeHead(status, { "content-type": "application/json" })
      res.end(JSON.stringify(body))
    }
    const readBody = () =>
      new Promise<Record<string, unknown>>(resolve => {
        let raw = ""
        req.on("data", (chunk: Buffer) => {
          raw += chunk
        })
        req.on("end", () => {
          try {
            resolve(JSON.parse(raw || "{}"))
          } catch {
            resolve({})
          }
        })
      })
    const parts = url.pathname.split("/").filter(Boolean)
    void (async () => {
      if (parts[0] !== "api" || parts[1] !== "widgets") return reply(404, { error: "Route not found" })
      if (req.method === "GET" && parts.length === 2) return reply(200, widgets.map(withTotal))
      if (req.method === "GET" && parts.length === 3) {
        const found = widgets.find(widget => widget.id === parts[2])
        if (!found) return behaviour.unknownIdCrashes ? reply(500, { error: "Server error" }) : reply(404, { error: "Widget not found" })
        return reply(200, found)
      }
      if (req.method === "POST" && parts.length === 2) {
        const body = await readBody()
        if (typeof body.name !== "string" || body.name.length === 0) return reply(400, { error: "name is required" })
        if (typeof body.price !== "number" || Number.isNaN(body.price)) return reply(400, { error: "price must be a number" })
        if (body.price < 0 && !behaviour.negativePriceAccepted) return reply(400, { error: "price must be 0 or more" })
        if (widgets.some(widget => widget.name === body.name)) return reply(409, { error: "A widget with this name already exists" })
        const widget: Widget = { id: `w${next++}`, name: body.name, price: body.price, status: "draft" }
        if (!behaviour.createNotStored) widgets.push(widget)
        return reply(201, withTotal(widget))
      }
      if (req.method === "POST" && parts.length === 4 && parts[3] === "publish") {
        const found = widgets.find(widget => widget.id === parts[2])
        if (!found) return reply(404, { error: "Widget not found" })
        if (found.status === "published") return reply(409, { error: "Widget is already published" })
        if (!behaviour.actionStateNotStored) found.status = "published"
        return reply(200, { ...found, status: "published" })
      }
      return reply(404, { error: "Route not found" })
    })()
  })
  return new Promise(resolve => {
    server.listen(0, "127.0.0.1", () => {
      const address = server.address()
      const port = typeof address === "object" && address ? address.port : 0
      resolve({
        baseUrl: `http://127.0.0.1:${port}`,
        close: () => new Promise((done, fail) => server.close(error => (error ? fail(error) : done()))),
      })
    })
  })
}

const routes: Parameters<typeof generateApiTests>[0] = [
  { path: "/api/widgets", method: "GET", platform: "web", component: "list", file: "src/widgets.mjs", line: 1, dynamic: false },
  { path: "/api/widgets/:id", method: "GET", platform: "web", component: "one", file: "src/widgets.mjs", line: 2, dynamic: true },
  { path: "/api/widgets", method: "POST", platform: "web", component: "create", file: "src/widgets.mjs", line: 3, dynamic: false },
  { path: "/api/widgets/:id/publish", method: "POST", platform: "web", component: "publish", file: "src/widgets.mjs", line: 4, dynamic: true },
]
const ctx = { workspaceRoot: process.cwd(), stateDir: "/tmp/uta-phase19-api-probes" }

async function probe(baseUrl: string): Promise<ApiTestResult[]> {
  const cases = generateApiTests(routes, { includeMutations: true })
  const result = await executeApiTests(ctx, { baseUrl, routes, includeMutations: true, cases })
  expect(result.status).toBe("success")
  return result.data!.results
}

const failed = (results: ApiTestResult[]) => results.filter(result => result.status === "failed")

describe("API probes against a small real API", () => {
  it("reports nothing for correct behaviour", async () => {
    const api = await widgetApi({})
    try {
      const results = await probe(api.baseUrl)
      expect(failed(results)).toEqual([])
      expect(results.filter(result => result.status === "incomplete").map(result => result.test.businessRule)).toEqual([])
      const passedRules = results.filter(result => result.status === "passed").map(result => result.test.businessRule)
      expect(passedRules).toEqual(expect.arrayContaining(["persistence", "record_state", "numeric_boundary", "required_field", "not_found"]))
      // A field the server computes itself is not an input: negating it is no violation.
      const numeric = results.find(result => result.test.businessRule === "numeric_boundary")
      expect(numeric?.detail).toMatch(/^rejected a negative value in price \(not input: total \(stored as 3\)\)/)
      // Two probes that both create a uniquely named record do not compete for one name.
      expect(results.find(result => result.test.businessRule === "persistence")?.status).toBe("passed")
    } finally {
      await api.close()
    }
  })

  it("reports an unknown id that crashes once, under the not-found rule, on the route it belongs to", async () => {
    const api = await widgetApi({ unknownIdCrashes: true })
    try {
      const [finding, ...rest] = failed(await probe(api.baseUrl))
      expect(rest).toEqual([])
      expect(finding?.test.businessRule).toBe("not_found")
      // Reported against the route it belongs to, and requested once.
      expect(finding?.requests).toEqual([{ method: "GET", path: "/api/widgets/999999" }])
      expect(apiResultsToFindings([finding!])[0]?.request).toEqual({ method: "GET", path: "/api/widgets/999999" })
    } finally {
      await api.close()
    }
  })

  it("does not test an action on a record that does not exist, nor ask it to reject a body it does not take", async () => {
    const cases = generateApiTests(routes, { includeMutations: true })
    const onAction = cases.filter(test => test.path === "/api/widgets/:id/publish")
    expect(onAction.map(test => test.businessRule)).toEqual(["record_state"])
    // The before-fix probe: an empty body posted to "/api/widgets/1/publish" was held to reject
    // it, and the application's correct "404 unknown widget" was reported as a missing validation.
    expect(cases.some(test => test.businessRule === "required_field" && /publish/.test(test.path))).toBe(false)
  })

  it("reports a create whose record cannot be read back, under the persistence rule", async () => {
    const api = await widgetApi({ createNotStored: true })
    try {
      const [finding, ...rest] = failed(await probe(api.baseUrl))
      expect(rest).toEqual([])
      expect(finding?.test.businessRule).toBe("persistence")
      expect(finding?.confidence).toBe("CONFIRMED")
      expect(finding?.detail).toMatch(/created record w2 is absent after a 201/)
      expect(finding?.requests?.map(request => `${request.method} ${request.path}`)).toEqual(["POST /api/widgets", "GET /api/widgets/w2", "GET /api/widgets"])
    } finally {
      await api.close()
    }
  })

  it("reports an action whose reported state is not the stored state", async () => {
    const api = await widgetApi({ actionStateNotStored: true })
    try {
      const [finding, ...rest] = failed(await probe(api.baseUrl))
      expect(rest).toEqual([])
      expect(finding?.test.businessRule).toBe("record_state")
      expect(finding?.confidence).toBe("CONFIRMED")
      expect(finding?.detail).toMatch(/status reported="published" stored="draft"/)
      expect(finding?.requests?.map(request => `${request.method} ${request.path}`)).toEqual(["POST /api/widgets/w1/publish", "GET /api/widgets/w1"])
    } finally {
      await api.close()
    }
  })

  it("reports, as suspected, a negative value accepted for a numeric field", async () => {
    const api = await widgetApi({ negativePriceAccepted: true })
    try {
      const [finding, ...rest] = failed(await probe(api.baseUrl))
      expect(rest).toEqual([])
      expect(finding?.test.businessRule).toBe("numeric_boundary")
      expect(finding?.confidence).toBe("SUSPECTED")
      expect(finding?.detail).toMatch(/^accepted a negative value for price: /)
      expect(finding?.check).toEqual({ kind: "statusIn", request: 0, statuses: [400, 422] })
    } finally {
      await api.close()
    }
  })

  it("does not probe a stateful rule when there is no stored record to model it on", async () => {
    const server = createServer((req, res) => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1")
      if (url.pathname === "/api/widgets" && req.method === "GET") {
        res.writeHead(200, { "content-type": "application/json" })
        res.end("[]")
        return
      }
      if (url.pathname === "/api/widgets" && req.method === "POST") {
        res.writeHead(400, { "content-type": "application/json" })
        res.end(JSON.stringify({ error: "name is required" }))
        return
      }
      res.writeHead(404)
      res.end("{}")
    })
    const baseUrl = await new Promise<string>(resolve => {
      server.listen(0, "127.0.0.1", () => {
        const address = server.address()
        resolve(`http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`)
      })
    })
    try {
      const results = await probe(baseUrl)
      expect(failed(results)).toEqual([])
      const inconclusive = results.filter(result => result.status === "incomplete")
      expect(inconclusive.map(result => result.test.businessRule).sort()).toEqual(["numeric_boundary", "persistence", "record_state"])
      expect(inconclusive.every(result => /no stored record|no existing record/.test(result.detail))).toBe(true)
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()))
    }
  })
})

describe("a recorded probe replays as the same test on both variants", () => {
  const run = promisify(execFile)

  async function replayScriptFor(behaviour: Behaviour, rule: string): Promise<string> {
    const api = await widgetApi(behaviour)
    try {
      const findings = apiResultsToFindings(await probe(api.baseUrl)).filter(finding => finding.businessRule === rule)
      expect(findings).toHaveLength(1)
      const scripts = synthesizePlaywrightFromFindings({ artifactDir: tempDir("uta-api-replay-"), baseUrl: "http://127.0.0.1:1", findings })
      const script = scripts.find(entry => entry.kind === "api_replay")
      expect(script, `a replay for the ${rule} finding`).toBeDefined()
      // An API finding gets no UI script: opening the front page reproduces no API request.
      expect(scripts.filter(entry => entry.kind === "playwright")).toEqual([])
      return script!.content
    } finally {
      await api.close()
    }
  }

  async function outcomeOf(script: string, baseUrl: string): Promise<{ code: number; output: string }> {
    const dir = tempDir("uta-api-replay-run-")
    const file = join(dir, "api_regression.test.js")
    writeFileSync(file, script)
    try {
      const { stdout } = await run(process.execPath, ["--test", "--test-reporter=tap", file], { env: { ...process.env, AUT_BASE_URL: baseUrl }, cwd: dir })
      return { code: 0, output: stdout }
    } catch (error) {
      const failure = error as { code?: number; stdout?: string }
      return { code: failure.code ?? 1, output: failure.stdout ?? "" }
    }
  }

  it.each([
    ["not_found", { unknownIdCrashes: true }],
    ["persistence", { createNotStored: true }],
    ["record_state", { actionStateNotStored: true }],
    ["numeric_boundary", { negativePriceAccepted: true }],
  ] as const)("is green on the corrected application and red on the defective one: %s", async (rule, behaviour) => {
    const script = await replayScriptFor(behaviour, rule)
    const corrected = await widgetApi({})
    const defective = await widgetApi(behaviour)
    try {
      const green = await outcomeOf(script, corrected.baseUrl)
      expect(green.output).toMatch(/# pass 1\n# fail 0/)
      expect(green.code).toBe(0)

      // Same script, same expectation; only the application differs.
      const red = await outcomeOf(script, defective.baseUrl)
      expect(red.code).not.toBe(0)
      expect(red.output).toMatch(/# pass 0\n# fail 1/)
    } finally {
      await corrected.close()
      await defective.close()
    }
  })
})
