/**
 * Phase 15: generate and execute grounded API functional tests against authorized origins.
 */
import type { RouteInfo } from "@uta/code-intel"
import { httpRequest, type AuthorizedHttpResponse, type HttpMethod } from "./httpClient"
import { okResult, type QAToolResult, type ToolExecutionContext } from "../types"

export type ApiAssertionConfidence = "CONFIRMED" | "SUSPECTED" | "INCONCLUSIVE" | "NOT_APPLICABLE"

/**
 * The rule a probe holds the application to. The first four are request-level; the rest are
 * stateful and read the resource back after changing it.
 */
export type ApiBusinessRule =
  | "arithmetic_total"
  | "required_field"
  | "not_found"
  | "discount_cap"
  /** A created record must be readable afterwards, and read back as it was reported. */
  | "persistence"
  /** The state an action reports must be the state a later read returns. */
  | "record_state"
  /** A negative value for an amount or quantity field should be rejected. */
  | "numeric_boundary"

export interface ApiTestCase {
  id: string
  title: string
  method: HttpMethod
  /** Route path; a ":name" segment is filled with an existing record's id when the probe runs. */
  path: string
  query?: Record<string, string>
  jsonBody?: unknown
  expectStatus?: number | number[]
  expectJsonPath?: { path: string; equals?: unknown; exists?: boolean }
  businessRule?: ApiBusinessRule
  mutating: boolean
  rationale: string
}

/** One request a probe made, exactly as made, so the probe can be replayed. */
export interface ApiProbeRequest {
  method: HttpMethod
  /** Path and query relative to the authorized origin. */
  path: string
  body?: unknown
}

/** What a probe verifies, in a form a replay can check without the probe's code. */
export type ApiProbeCheck =
  | { kind: "statusIn"; request: number; statuses: number[] }
  | { kind: "arithmeticTotal"; request: number }
  | { kind: "readBack"; reported: number; read: number }
  /** No by-id route exists: the listing must contain the record the create reported. */
  | { kind: "listedIn"; reported: number; read: number }
  | { kind: "stateMatchesReadBack"; reported: number; read: number }

export interface ApiTestResult {
  test: ApiTestCase
  status: "passed" | "failed" | "incomplete" | "blocked" | "error"
  confidence: ApiAssertionConfidence
  response?: AuthorizedHttpResponse
  detail: string
  /** Every request the probe made, in order, and what it set out to verify. */
  requests?: ApiProbeRequest[]
  check?: ApiProbeCheck
}

function expandPath(path: string, params: Record<string, string> = {}): string {
  return path.replace(/:([A-Za-z_]\w*)/g, (_m, name: string) => params[name] ?? "1")
}

/** An action on one record — "/orders/:id/ship" — takes the record rather than a body. */
export function isActionRoute(path: string): boolean {
  return /\/:[^/]+\/[^/:]+$/.test(path)
}

/** The collection a parameterised route belongs to: "/api/orders/:id/ship" → "/api/orders". */
export function collectionPathOf(path: string): string | undefined {
  const segments = path.split("?")[0]!.split("/").filter(Boolean)
  const firstParam = segments.findIndex(segment => segment.startsWith(":"))
  return firstParam > 0 ? `/${segments.slice(0, firstParam).join("/")}` : undefined
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value)
}

/** The id a record is known by, when it names one. */
export function resourceIdOf(item: unknown): string | undefined {
  if (!isRecord(item)) return undefined
  for (const key of ["id", "_id", "uuid", "Id", "ID"]) {
    const value = item[key]
    if (typeof value === "string" || typeof value === "number") return String(value)
  }
  return undefined
}

/** The records a collection listing returns, whether it is a bare array or wraps one. */
export function listedRecords(body: unknown): Record<string, unknown>[] {
  if (Array.isArray(body)) return body.filter(isRecord)
  if (isRecord(body)) {
    for (const value of Object.values(body)) {
      if (Array.isArray(value)) return value.filter(isRecord)
    }
  }
  return []
}

/**
 * A create body modelled on a record the application already stores, so it has the fields the
 * application expects. The id is dropped and fields that are usually unique are made distinct,
 * differently for each probe (`salt`) so two probes do not compete for the same value; nothing
 * else is touched, because other values may be references to other records.
 */
export function createBodyModelledOn(record: Record<string, unknown>, salt: string): Record<string, unknown> {
  const body: Record<string, unknown> = { ...record }
  for (const key of ["id", "_id", "uuid", "Id", "ID", "createdAt", "created_at", "updatedAt", "updated_at"]) delete body[key]
  for (const [key, value] of Object.entries(body)) {
    if (typeof value !== "string") continue
    if (/^e-?mail$/i.test(key) && value.includes("@")) {
      const [local, domain] = value.split("@")
      body[key] = `${local}+uta-${salt}@${domain}`
    } else if (/^(name|title|label|slug|code|sku)$/i.test(key)) {
      body[key] = `${value} UTA ${salt}`
    }
  }
  return body
}

/** A short value no earlier probe is likely to have used. */
const newSalt = (): string => Math.random().toString(36).slice(2, 8)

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
        path: route.path,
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
      if (isActionRoute(route.path)) {
        // An empty body is not invalid for an action: it does not take one. What can be checked
        // is that the state it reports is the state the application then returns.
        cases.push({
          id: `${id}-state`,
          title: `POST ${route.path} reported state matches a later read`,
          method,
          path: route.path,
          jsonBody: {},
          expectStatus: [200, 201, 202],
          businessRule: "record_state",
          mutating: true,
          rationale: `Stateful probe against disposable AUT; source ${route.file}`,
        })
      } else {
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
        cases.push({
          id: `${id}-persisted`,
          title: `POST ${route.path} created record can be read back`,
          method,
          path: expandPath(route.path),
          expectStatus: [200, 201],
          businessRule: "persistence",
          mutating: true,
          rationale: "A create that cannot be read back afterwards did not persist",
        })
        cases.push({
          id: `${id}-negative`,
          title: `POST ${route.path} rejects a negative value in each numeric field`,
          method,
          path: expandPath(route.path),
          expectStatus: [400, 422],
          businessRule: "numeric_boundary",
          mutating: true,
          rationale: "Amounts and quantities modelled on a stored record, negated one at a time",
        })
      }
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

/** Fields present in both records whose values differ. */
function differingFields(reported: Record<string, unknown>, read: Record<string, unknown>): string[] {
  return Object.keys(reported).filter(
    key => key in read && JSON.stringify(read[key]) !== JSON.stringify(reported[key]),
  )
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
  const base = options.baseUrl.endsWith("/") ? options.baseUrl : options.baseUrl + "/"
  const includeMutations = Boolean(options.includeMutations)
  const timeoutMs = options.timeoutMs ?? 10_000
  const cases = options.cases ?? generateApiTests(options.routes, { includeMutations: options.includeMutations })
  const results: ApiTestResult[] = []
  // Listings read while resolving ids, so a collection is fetched once until a probe changes it.
  const listings = new Map<string, Record<string, unknown>[]>()

  type Sent = { response?: AuthorizedHttpResponse; failure?: string }

  /** One request to the authorized origin: the response, or why it could not be made. */
  const send = async (method: HttpMethod, path: string, jsonBody?: unknown, mutating = false, purpose?: string): Promise<Sent> => {
    const res = await httpRequest(ctx, {
      method,
      url: new URL(path, base).toString(),
      jsonBody,
      allowedOrigins,
      allowMutations: includeMutations && mutating,
      timeoutMs,
      purpose,
    })
    if (res.status !== "success" || !res.data) return { failure: res.error?.message ?? res.status }
    return { response: res.data }
  }
  const listRecords = async (collection: string, refresh = false): Promise<Record<string, unknown>[]> => {
    if (refresh || !listings.has(collection)) {
      const { response } = await send("GET", collection)
      listings.set(collection, response && response.status === 200 ? listedRecords(response.bodyJson) : [])
    }
    return listings.get(collection)!
  }
  const idsIn = (records: Record<string, unknown>[]): string[] =>
    records.map(resourceIdOf).filter((id): id is string => id !== undefined)
  const jsonOf = (response: AuthorizedHttpResponse | undefined): Record<string, unknown> | undefined =>
    response && isRecord(response.bodyJson) ? response.bodyJson : undefined
  const inconclusive = (test: ApiTestCase, detail: string, extra: Partial<ApiTestResult> = {}): ApiTestResult => ({
    test,
    status: "incomplete",
    confidence: "INCONCLUSIVE",
    detail,
    ...extra,
  })
  const describeDifferences = (reported: Record<string, unknown>, stored: Record<string, unknown>): string =>
    differingFields(reported, stored)
      .map(key => `${key} reported=${JSON.stringify(reported[key])} stored=${JSON.stringify(stored[key])}`)
      .join("; ")

  /** An action on a record: what it reports must be what a later read of the record returns. */
  const runRecordStateProbe = async (test: ApiTestCase): Promise<ApiTestResult> => {
    const collection = collectionPathOf(test.path)
    const paramName = test.path.match(/:([A-Za-z_]\w*)/)?.[1]
    if (!collection || !paramName) return inconclusive(test, "no record collection to act on")
    // A record already in the target state may refuse the action; try a few before giving up.
    const candidates = idsIn(await listRecords(collection, true)).slice(0, 3)
    if (candidates.length === 0) return inconclusive(test, `no existing record to act on: GET ${collection} returned none`)
    const requests: ApiProbeRequest[] = []
    let last: Sent | undefined
    for (const id of candidates) {
      const actionPath = expandPath(test.path, { [paramName]: id })
      const action = await send(test.method, actionPath, test.jsonBody, test.mutating, test.title)
      requests.push({ method: test.method, path: actionPath, body: test.jsonBody })
      last = action
      const reported = action.response && action.response.status >= 200 && action.response.status < 300 ? jsonOf(action.response) : undefined
      if (!action.response || !reported) continue
      const recordPath = `${collection}/${encodeURIComponent(id)}`
      const read = await send("GET", recordPath, undefined, false, `read back after ${test.title}`)
      if (read.response) requests.push({ method: "GET", path: recordPath })
      const stored = read.response?.status === 200 ? jsonOf(read.response) : undefined
      if (!stored) {
        return inconclusive(test, `action answered ${action.response.status} but GET ${recordPath} answered ${read.response?.status ?? "nothing"}; the stored state could not be read`, { response: action.response, requests })
      }
      if (Object.keys(reported).length === 0) {
        return inconclusive(test, `action answered ${action.response.status} with no record in its body to compare with GET ${recordPath}`, { response: action.response, requests })
      }
      const differing = differingFields(reported, stored)
      return differing.length === 0
        ? { test, status: "passed", confidence: "CONFIRMED", response: action.response, detail: `reported state matches GET ${recordPath}`, requests, check: { kind: "stateMatchesReadBack", reported: 0, read: 1 } }
        : {
            test,
            status: "failed",
            confidence: "CONFIRMED",
            response: action.response,
            detail: `state reported by ${test.method} ${actionPath} is not the stored state: ${describeDifferences(reported, stored)}`,
            requests,
            check: { kind: "stateMatchesReadBack", reported: 0, read: 1 },
          }
    }
    return inconclusive(
      test,
      `no existing record accepted the action: ${requests.map(request => `${request.method} ${request.path}`).pop()} answered ${last?.response?.status ?? last?.failure ?? "nothing"}`,
      { response: last?.response, requests },
    )
  }

  /** A create, then a read of what was created. */
  const runPersistenceProbe = async (test: ApiTestCase): Promise<ApiTestResult> => {
    const collection = collectionPathOf(test.path) ?? test.path
    const model = (await listRecords(collection))[0]
    if (!model) return inconclusive(test, `no stored record to model a body on: GET ${collection} returned none`)
    const body = createBodyModelledOn(model, newSalt())
    const create = await send(test.method, test.path, body, test.mutating, test.title)
    const requests: ApiProbeRequest[] = [{ method: test.method, path: test.path, body }]
    if (!create.response) return { test, status: "error", confidence: "INCONCLUSIVE", detail: create.failure ?? "request failed", requests }
    const code = create.response.status
    if (code < 200 || code >= 300) return inconclusive(test, `create answered ${code} for a body modelled on a stored record, so nothing was created to read back`, { response: create.response, requests })
    const reported = jsonOf(create.response)
    const createdId = resourceIdOf(reported)
    if (!reported || !createdId) return inconclusive(test, `create answered ${code} but its response names no id to read back`, { response: create.response, requests })
    const readPath = `${collection}/${encodeURIComponent(createdId)}`
    const read = await send("GET", readPath, undefined, false, `read back ${createdId}`)
    if (read.response) requests.push({ method: "GET", path: readPath })
    const stored = read.response?.status === 200 ? jsonOf(read.response) : undefined
    if (stored) {
      const differing = differingFields(reported, stored)
      return differing.length === 0
        ? { test, status: "passed", confidence: "CONFIRMED", response: create.response, detail: `created record ${createdId} reads back as reported (GET ${readPath})`, requests, check: { kind: "readBack", reported: 0, read: 1 } }
        : { test, status: "failed", confidence: "CONFIRMED", response: create.response, detail: `created record ${createdId} reads back differently: ${describeDifferences(reported, stored)}`, requests, check: { kind: "readBack", reported: 0, read: 1 } }
    }
    // No by-id route, or it does not know the record: the listing is the remaining witness.
    requests.push({ method: "GET", path: collection })
    const listed = idsIn(await listRecords(collection, true)).includes(createdId)
    return listed
      ? inconclusive(test, `created record ${createdId} is listed by GET ${collection}; there is no by-id route to read it back`, { response: create.response, requests })
      : {
          test,
          status: "failed",
          confidence: "CONFIRMED",
          response: create.response,
          detail: `created record ${createdId} is absent after a ${code}: GET ${readPath} answered ${read.response?.status ?? "nothing"} and GET ${collection} does not list it`,
          requests,
          check: { kind: "listedIn", reported: 0, read: requests.length - 1 },
        }
  }

  /** A body the application accepts, with one numeric field negated at a time. */
  const runNegativeValueProbe = async (test: ApiTestCase): Promise<ApiTestResult> => {
    const collection = collectionPathOf(test.path) ?? test.path
    const model = (await listRecords(collection))[0]
    if (!model) return inconclusive(test, `no stored record to model a body on: GET ${collection} returned none`)
    const numericFields = Object.keys(model).filter(key => typeof model[key] === "number")
    if (numericFields.length === 0) return inconclusive(test, `no numeric field to negate in a body modelled on GET ${collection}`)
    const requests: ApiProbeRequest[] = []
    const accepted: string[] = []
    const rejected: string[] = []
    const ignored: string[] = []
    const untested: string[] = []
    let acceptedResponse: AuthorizedHttpResponse | undefined
    for (const key of numericFields) {
      // A fresh unique value per field, so one probe's record cannot block the next.
      const probeBody = { ...createBodyModelledOn(model, newSalt()), [key]: -1 }
      const probe = await send(test.method, test.path, probeBody, test.mutating, test.title)
      requests.push({ method: test.method, path: test.path, body: probeBody })
      const response = probe.response
      const code = response?.status
      if (code === 400 || code === 422) rejected.push(key)
      else if (code !== undefined && code >= 200 && code < 300) {
        // A 2xx only means the negative value was accepted if the record now holds it. A field
        // the application computes itself (a total, a date) comes back with its own value.
        const stored = jsonOf(response)?.[key]
        if (typeof stored === "number" && stored < 0) {
          accepted.push(key)
          acceptedResponse ??= response
        } else ignored.push(stored === undefined ? `${key} (not in the response)` : `${key} (stored as ${JSON.stringify(stored)})`)
      } else untested.push(`${key} answered ${code ?? probe.failure ?? "nothing"}`)
    }
    if (accepted.length > 0) {
      const first = requests.findIndex(request => isRecord(request.body) && accepted.some(field => (request.body as Record<string, unknown>)[field] === -1))
      return {
        test,
        status: "failed",
        confidence: "SUSPECTED",
        response: acceptedResponse,
        detail: `accepted a negative value for ${accepted.join(", ")}: ${test.method} ${test.path} answered ${acceptedResponse?.status} where amounts and quantities are negative only by mistake${rejected.length ? `; rejected for ${rejected.join(", ")}` : ""}${ignored.length ? `; not input: ${ignored.map(note => note.split(" (")[0]).join(", ")}` : ""}${untested.length ? `; not tested: ${untested.join("; ")}` : ""}`,
        requests,
        check: { kind: "statusIn", request: Math.max(0, first), statuses: [400, 422] },
      }
    }
    if (rejected.length === 0) {
      const why = [...ignored, ...untested]
      return inconclusive(
        test,
        `no numeric field modelled on the stored record was fairly tested: ${why.length ? why.join("; ") : "none was sent"}`,
        { requests },
      )
    }
    return {
      test,
      status: "passed",
      confidence: "CONFIRMED",
      detail: `rejected a negative value in ${rejected.join(", ")}${ignored.length ? ` (not input: ${ignored.join("; ")})` : ""}${untested.length ? ` (not tested: ${untested.join("; ")})` : ""}`,
      requests,
    }
  }

  for (const test of cases) {
    if (test.businessRule === "record_state") {
      results.push(await runRecordStateProbe(test))
      continue
    }
    if (test.businessRule === "persistence") {
      results.push(await runPersistenceProbe(test))
      continue
    }
    if (test.businessRule === "numeric_boundary") {
      results.push(await runNegativeValueProbe(test))
      continue
    }

    const requests: ApiProbeRequest[] = []
    // Where the request goes: a ":id" segment is filled with an existing record's id, because an
    // id made up here says nothing about the route when the application rightly answers 404.
    const paramName = test.path.match(/:([A-Za-z_]\w*)/)?.[1]
    const collection = collectionPathOf(test.path)
    const recordId = paramName && collection ? idsIn(await listRecords(collection))[0] : undefined
    const path = recordId && paramName ? expandPath(test.path, { [paramName]: recordId }) : expandPath(test.path)

    const sent = await send(test.method, path, test.jsonBody, test.mutating, test.title)
    if (!sent.response) {
      results.push({ test, status: "error", confidence: "INCONCLUSIVE", detail: sent.failure ?? "request failed" })
      continue
    }
    requests.push({ method: test.method, path, body: test.jsonBody })
    const response = sent.response

    let status: ApiTestResult["status"] = "passed"
    let confidence: ApiAssertionConfidence = "CONFIRMED"
    let detail = `HTTP ${response.status}`
    let check: ApiProbeCheck | undefined = test.expectStatus
      ? { kind: "statusIn", request: 0, statuses: Array.isArray(test.expectStatus) ? test.expectStatus : [test.expectStatus] }
      : undefined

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
      check = { kind: "arithmeticTotal", request: 0 }
      if (Number.isFinite(total) && Number.isFinite(sub)) {
        const expected = sub + tax - (Number.isFinite(discount) ? discount : 0)
        if (Math.abs(total - expected) > 0.001) {
          status = "failed"
          confidence = "CONFIRMED"
          detail = `arithmetic invariant broken: total=${total} expected=${expected} (subtotal+tax-discount)`
        }
      } else {
        status = "incomplete"
        confidence = "INCONCLUSIVE"
        detail = "arithmetic fields not present"
      }
    }

    // Unknown-id GET returning 2xx with invented entity
    if (test.businessRule === "not_found" && response.status >= 200 && response.status < 300) {
      check = { kind: "statusIn", request: 0, statuses: [404] }
      const body = response.bodyJson
      if (body && typeof body === "object" && ("invented" in (body as object) || "id" in (body as object))) {
        status = "failed"
        confidence = "CONFIRMED"
        detail = `unknown resource returned ${response.status} with entity body`
      }
    }

    if (test.businessRule === "discount_cap" && test.jsonBody && typeof test.jsonBody === "object") {
      const pct = Number((test.jsonBody as Record<string, unknown>).discountPercent ?? (test.jsonBody as Record<string, unknown>).percent)
      check = { kind: "statusIn", request: 0, statuses: [400, 422] }
      if (pct > 100 && response.status >= 200 && response.status < 300) {
        status = "failed"
        confidence = "SUSPECTED"
        detail = `accepted discount ${pct}% > 100 without rejection`
      }
    }

    results.push({ test, status, confidence, response, detail, requests, ...(check ? { check } : {}) })
  }

  const passed = results.filter(r => r.status === "passed").length
  const failed = results.filter(r => r.status === "failed").length
  const inconclusiveCount = results.filter(r => r.status === "incomplete").length
  return okResult({
    results,
    summary: `api tests: ${passed} passed, ${failed} failed, ${inconclusiveCount} inconclusive, ${results.length} total`,
  }, started)
}
