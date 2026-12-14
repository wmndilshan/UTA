/**
 * Phase 15: generate and execute grounded API functional tests against authorized origins.
 */
import type { RouteInfo } from "@uta/code-intel"
import { httpRequest, type AuthorizedHttpResponse, type HttpMethod } from "./httpClient"
import { okResult, type QAToolResult, type ToolExecutionContext } from "../types"

export type ApiAssertionConfidence = "CONFIRMED" | "SUSPECTED" | "INCONCLUSIVE" | "NOT_APPLICABLE"

export interface ApiTestCase {
  id: string
  title: string
  method: HttpMethod
  path: string
  query?: Record<string, string>
  jsonBody?: unknown
  expectStatus?: number | number[]
  expectJsonPath?: { path: string; equals?: unknown; exists?: boolean }
  businessRule?: "arithmetic_total" | "required_field" | "not_found" | "discount_cap"
  mutating: boolean
  rationale: string
}

export interface ApiTestResult {
  test: ApiTestCase
  status: "passed" | "failed" | "incomplete" | "blocked" | "error"
  confidence: ApiAssertionConfidence
  response?: AuthorizedHttpResponse
  detail: string
}

function expandPath(path: string, params: Record<string, string> = {}): string {
  return path.replace(/:([A-Za-z_][\w]*)/g, (_m, name: string) => params[name] ?? "1")
}

/** Prefer composed mount paths over unprefixed router-local duplicates. */
function dedupeRoutes(routes: RouteInfo[]): RouteInfo[] {
  const byKey = new Map<string, RouteInfo>()
  for (const r of routes) {
    if (!r.method || r.method === "ALL") continue
    const leaf = r.path.replace(/\/$/, "") || "/"
    // Group by method + trailing segment signature
    const sig = `${r.method}::${leaf.split("/").filter(Boolean).slice(-2).join("/")}`
    const prev = byKey.get(sig)
    if (!prev || r.path.length > prev.path.length || r.path.startsWith("/api")) {
      byKey.set(sig, r)
    }
  }
  // Also keep unique full paths
  const out = new Map<string, RouteInfo>()
  for (const r of byKey.values()) out.set(`${r.method} ${r.path}`, r)
  for (const r of routes) {
    if (!r.method || r.method === "ALL") continue
    const key = `${r.method} ${r.path}`
    if (!out.has(key) && r.path.startsWith("/api")) out.set(key, r)
  }
  return [...out.values()]
}

/** Generate safe, evidence-grounded API cases from discovered routes. */
export function generateApiTests(routes: RouteInfo[], options: { includeMutations?: boolean } = {}): ApiTestCase[] {
  const cases: ApiTestCase[] = []
  let i = 0
  for (const route of dedupeRoutes(routes)) {
    if (route.platform !== "web" || !route.method || route.method === "ALL") continue
    // Skip frontend page routes without HTTP method context already filtered
    const method = route.method as HttpMethod
    const mutating = !["GET", "HEAD", "OPTIONS"].includes(method)
    if (mutating && !options.includeMutations) continue

    const id = `api-${++i}`
    if (method === "GET") {
      cases.push({
        id: `${id}-ok`,
        title: `GET ${route.path} returns a response`,
        method,
        path: expandPath(route.path),
        expectStatus: [200, 401, 403, 404], // do not invent a single code
        mutating: false,
        rationale: `Discovered at ${route.file}:${route.line ?? "?"}`,
      })
      if (/:id|:userId|:itemId/i.test(route.path)) {
        cases.push({
          id: `${id}-missing`,
          title: `GET ${route.path} unknown id`,
          method,
          path: expandPath(route.path, { id: "999999", userId: "999999", itemId: "999999" }),
          expectStatus: [404, 400, 401, 403],
          businessRule: "not_found",
          mutating: false,
          rationale: "Unknown resource should not return 2xx with a concrete entity",
        })
      }
    }
    if (method === "POST" && options.includeMutations) {
      cases.push({
        id: `${id}-missing-body`,
        title: `POST ${route.path} rejects empty/invalid body when validation exists`,
        method,
        path: expandPath(route.path),
        jsonBody: {},
        expectStatus: [400, 401, 403, 415, 422],
        businessRule: "required_field",
        mutating: true,
        rationale: `Mutation probe against disposable AUT; source ${route.file}`,
      })
      if (/quote|checkout|payment|total/i.test(route.path)) {
        cases.push({
          id: `${id}-discount-cap`,
          title: `POST ${route.path} rejects discountPercent > 100`,
          method,
          path: expandPath(route.path),
          jsonBody: { subtotal: 100, tax: 10, discountPercent: 150 },
          expectStatus: [200, 201, 400, 422],
          businessRule: "discount_cap",
          mutating: true,
          rationale: "Declared discount cap <= 100%; accepting >100 is a contract defect",
        })
        cases.push({
          id: `${id}-arithmetic`,
          title: `POST ${route.path} total matches subtotal+tax-discount`,
          method,
          path: expandPath(route.path),
          jsonBody: { subtotal: 100, tax: 10, discountPercent: 10 },
          expectStatus: [200, 201],
          businessRule: "arithmetic_total",
          mutating: true,
          rationale: "Business invariant: total = subtotal + tax - discount",
        })
      }
    }
  }
  return cases.slice(0, 40)
}

function statusMatches(actual: number, expected?: number | number[]): boolean {
  if (expected == null) return true
  return Array.isArray(expected) ? expected.includes(actual) : actual === expected
}

function getJsonPath(obj: unknown, path: string): unknown {
  if (!path) return obj
  const parts = path.replace(/^\$\.?/, "").split(".").filter(Boolean)
  let cur: unknown = obj
  for (const p of parts) {
    if (cur == null || typeof cur !== "object") return undefined
    cur = (cur as Record<string, unknown>)[p]
  }
  return cur
}

export async function executeApiTests(
  ctx: ToolExecutionContext,
  options: {
    baseUrl: string
    routes: RouteInfo[]
    includeMutations?: boolean
    cases?: ApiTestCase[]
    timeoutMs?: number
  },
): Promise<QAToolResult<{ results: ApiTestResult[]; summary: string }>> {
  const started = Date.now()
  const allowedOrigins = [options.baseUrl]
  const cases = options.cases ?? generateApiTests(options.routes, { includeMutations: options.includeMutations })
  const results: ApiTestResult[] = []

  for (const test of cases) {
    const url = new URL(test.path.startsWith("http") ? test.path : test.path, options.baseUrl.endsWith("/") ? options.baseUrl : options.baseUrl + "/").toString()
    const res = await httpRequest(ctx, {
      method: test.method,
      url,
      query: test.query,
      jsonBody: test.jsonBody,
      allowedOrigins,
      allowMutations: Boolean(options.includeMutations && test.mutating),
      timeoutMs: options.timeoutMs ?? 10_000,
      purpose: test.title,
    })

    if (res.status === "blocked") {
      results.push({ test, status: "blocked", confidence: "NOT_APPLICABLE", detail: res.error?.message ?? "blocked" })
      continue
    }
    if (res.status !== "success" || !res.data) {
      results.push({
        test,
        status: "error",
        confidence: "INCONCLUSIVE",
        detail: res.error?.message ?? "request failed",
      })
      continue
    }

    const response = res.data
    let status: ApiTestResult["status"] = "passed"
    let confidence: ApiAssertionConfidence = "CONFIRMED"
    let detail = `HTTP ${response.status}`

    if (!statusMatches(response.status, test.expectStatus)) {
      // If we listed acceptable statuses and got something else, fail — but 5xx is often app defect
      if (response.status >= 500) {
        status = "failed"
        confidence = "SUSPECTED"
        detail = `server error ${response.status}; expected one of ${JSON.stringify(test.expectStatus)}`
      } else if (test.expectStatus) {
        status = "failed"
        confidence = "SUSPECTED"
        detail = `status ${response.status} not in ${JSON.stringify(test.expectStatus)}`
      }
    }

    if (test.expectJsonPath && response.bodyJson !== undefined) {
      const value = getJsonPath(response.bodyJson, test.expectJsonPath.path)
      if (test.expectJsonPath.exists && value === undefined) {
        status = "failed"
        confidence = "CONFIRMED"
        detail = `missing json path ${test.expectJsonPath.path}`
      }
      if (test.expectJsonPath.equals !== undefined && JSON.stringify(value) !== JSON.stringify(test.expectJsonPath.equals)) {
        status = "failed"
        confidence = "CONFIRMED"
        detail = `json ${test.expectJsonPath.path}=${JSON.stringify(value)} != ${JSON.stringify(test.expectJsonPath.equals)}`
      }
    }

    if (test.businessRule === "arithmetic_total" && response.bodyJson && typeof response.bodyJson === "object") {
      const body = response.bodyJson as Record<string, unknown>
      const total = Number(body.total ?? body.amount)
      const sub = Number(body.subtotal ?? body.base)
      const tax = Number(body.tax ?? 0)
      const discount = Number(body.discount ?? 0)
      if (Number.isFinite(total) && Number.isFinite(sub)) {
        const expected = sub + tax - (Number.isFinite(discount) ? discount : 0)
        if (Math.abs(total - expected) > 0.001) {
          status = "failed"
          confidence = "CONFIRMED"
          detail = `arithmetic invariant broken: total=${total} expected=${expected} (subtotal+tax-discount)`
        }
      } else {
        confidence = "INCONCLUSIVE"
        detail = "arithmetic fields not present"
      }
    }

    // Unknown-id GET returning 2xx with invented entity
    if (test.businessRule === "not_found" && response.status >= 200 && response.status < 300) {
      const body = response.bodyJson
      if (body && typeof body === "object" && ("invented" in (body as object) || "id" in (body as object))) {
        status = "failed"
        confidence = "CONFIRMED"
        detail = `unknown resource returned ${response.status} with entity body`
      }
    }

    if (test.businessRule === "discount_cap" && test.jsonBody && typeof test.jsonBody === "object") {
      const pct = Number((test.jsonBody as Record<string, unknown>).discountPercent ?? (test.jsonBody as Record<string, unknown>).percent)
      if (pct > 100 && response.status >= 200 && response.status < 300) {
        status = "failed"
        confidence = "SUSPECTED"
        detail = `accepted discount ${pct}% > 100 without rejection`
      }
    }

    results.push({ test, status, confidence, response, detail })
  }

  const passed = results.filter(r => r.status === "passed").length
  const failed = results.filter(r => r.status === "failed").length
  return okResult({
    results,
    summary: `api tests: ${passed} passed, ${failed} failed, ${results.length} total`,
  }, started)
}
