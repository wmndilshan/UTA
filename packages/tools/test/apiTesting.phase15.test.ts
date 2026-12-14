import { createServer } from "node:http"
import { describe, expect, it } from "vitest"
import { executeApiTests, generateApiTests } from "../src/api/apiTesting"
import { httpRequest } from "../src/api/httpClient"
import type { RouteInfo } from "@uta/code-intel"
import type { ToolExecutionContext } from "../src/types"

const ctx: ToolExecutionContext = {
  workspaceRoot: process.cwd(),
  stateDir: "/tmp/uta-phase15-api-test",
}

function listen(handler: (req: any, res: any) => void): Promise<{ baseUrl: string; close: () => Promise<void> }> {
  const server = createServer(handler)
  return new Promise(resolve => {
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address()
      const port = typeof addr === "object" && addr ? addr.port : 0
      resolve({
        baseUrl: `http://127.0.0.1:${port}`,
        close: () => new Promise((res, rej) => server.close(err => err ? rej(err) : res())),
      })
    })
  })
}

describe("Phase 15 API functional testing", () => {
  it("blocks mutations without allowMutations", async () => {
    const res = await httpRequest(ctx, {
      method: "POST",
      url: "http://127.0.0.1:9/x",
      allowedOrigins: ["http://127.0.0.1:9"],
      jsonBody: {},
    })
    expect(res.status).toBe("blocked")
  })

  it("blocks unauthorized origins", async () => {
    const res = await httpRequest(ctx, {
      method: "GET",
      url: "http://evil.example/x",
      allowedOrigins: ["http://127.0.0.1:1"],
    })
    expect(res.status).toBe("blocked")
  })

  it("detects seeded unknown-id and arithmetic defects", async () => {
    const { baseUrl, close } = await listen((req, res) => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1")
      if (url.pathname.startsWith("/api/items/") && req.method === "GET") {
        res.writeHead(200, { "content-type": "application/json" })
        res.end(JSON.stringify({ id: "999999", invented: true }))
        return
      }
      if (url.pathname === "/api/quote" && req.method === "POST") {
        let raw = ""
        req.on("data", (c: Buffer) => { raw += c })
        req.on("end", () => {
          const body = JSON.parse(raw || "{}")
          res.writeHead(200, { "content-type": "application/json" })
          res.end(JSON.stringify({
            subtotal: body.subtotal,
            tax: body.tax,
            discountPercent: body.discountPercent,
            discount: body.subtotal * (body.discountPercent / 100),
            total: body.subtotal + body.tax, // missing discount
          }))
        })
        return
      }
      res.writeHead(404)
      res.end()
    })

    try {
      const routes: RouteInfo[] = [
        { path: "/api/items/:id", method: "GET", platform: "web", component: "getItem", file: "src/app.js", line: 1, dynamic: true },
        { path: "/api/quote", method: "POST", platform: "web", component: "quote", file: "src/app.js", line: 2, dynamic: false },
      ]
      const cases = generateApiTests(routes, { includeMutations: true })
      expect(cases.some(c => c.businessRule === "not_found")).toBe(true)
      expect(cases.some(c => c.businessRule === "arithmetic_total")).toBe(true)

      const result = await executeApiTests(ctx, { baseUrl, routes, includeMutations: true, cases })
      expect(result.status).toBe("success")
      const failed = result.data!.results.filter(r => r.status === "failed")
      expect(failed.length).toBeGreaterThanOrEqual(2)
      expect(failed.some(f => f.confidence === "CONFIRMED")).toBe(true)
    } finally {
      await close()
    }
  })

  it("healthy control does not invent defects on 404 unknown id", async () => {
    const { baseUrl, close } = await listen((req, res) => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1")
      if (url.pathname.startsWith("/api/items/")) {
        res.writeHead(404, { "content-type": "application/json" })
        res.end(JSON.stringify({ error: "not found" }))
        return
      }
      res.writeHead(200, { "content-type": "application/json" })
      res.end(JSON.stringify({ ok: true }))
    })
    try {
      const routes: RouteInfo[] = [
        { path: "/api/items/:id", method: "GET", platform: "web", component: "get", file: "a.js", line: 1, dynamic: true },
      ]
      const result = await executeApiTests(ctx, { baseUrl, routes, includeMutations: false })
      const failed = result.data!.results.filter(r => r.status === "failed" && r.confidence === "CONFIRMED")
      expect(failed.length).toBe(0)
    } finally {
      await close()
    }
  })
})
