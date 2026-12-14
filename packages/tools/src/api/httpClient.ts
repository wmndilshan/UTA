/**
 * Phase 15: authorized HTTP client for API functional testing.
 * Argv-free fetch with origin allow-list, redaction, structured results.
 */
import { okResult, failResult, blockedResult, type QAToolResult, type ToolExecutionContext } from "../types"

export type HttpMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE" | "HEAD" | "OPTIONS"

export interface AuthorizedHttpRequest {
  method: HttpMethod
  url: string
  headers?: Record<string, string>
  query?: Record<string, string | number | boolean | undefined>
  jsonBody?: unknown
  timeoutMs?: number
  purpose?: string
  /** Explicit allow-list of origins (scheme+host[:port]). Required. */
  allowedOrigins: string[]
  /** Allow non-safe methods (POST/PUT/PATCH/DELETE). Default false unless purpose says disposable. */
  allowMutations?: boolean
}

export interface AuthorizedHttpResponse {
  request: {
    method: HttpMethod
    url: string
    headersRedacted: Record<string, string>
    bodyRedacted?: unknown
  }
  status: number
  ok: boolean
  headers: Record<string, string>
  bodyText: string
  bodyJson?: unknown
  durationMs: number
  redirected: boolean
  finalUrl: string
}

function originOf(url: string): string {
  const u = new URL(url)
  return `${u.protocol}//${u.host}`
}

function redactHeaders(headers: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(headers)) {
    out[k] = /authorization|cookie|token|api[_-]?key|secret|password/i.test(k) ? "[REDACTED]" : v
  }
  return out
}

function redactBody(body: unknown): unknown {
  if (body == null || typeof body !== "object") return body
  if (Array.isArray(body)) return body.map(redactBody)
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(body as Record<string, unknown>)) {
    out[k] = /password|token|secret|credential|authorization|api[_-]?key/i.test(k) ? "[REDACTED]" : redactBody(v)
  }
  return out
}

function buildUrl(url: string, query?: AuthorizedHttpRequest["query"]): string {
  const u = new URL(url)
  if (query) {
    for (const [k, v] of Object.entries(query)) {
      if (v === undefined) continue
      u.searchParams.set(k, String(v))
    }
  }
  return u.toString()
}

export async function httpRequest(
  ctx: ToolExecutionContext,
  input: AuthorizedHttpRequest,
): Promise<QAToolResult<AuthorizedHttpResponse>> {
  const started = Date.now()
  const method = input.method.toUpperCase() as HttpMethod
  const mutating = !["GET", "HEAD", "OPTIONS"].includes(method)
  if (mutating && !input.allowMutations) {
    return blockedResult("mutation_blocked", `HTTP ${method} requires allowMutations=true for disposable/authorized AUTs`, started)
  }

  let absolute: string
  try {
    absolute = buildUrl(input.url, input.query)
    // Resolve relative against first allowed origin
    if (!/^https?:\/\//i.test(absolute)) {
      const base = input.allowedOrigins[0]
      if (!base) return failResult("no_origin", "allowedOrigins required", started)
      absolute = new URL(absolute, base.endsWith("/") ? base : base + "/").toString()
    }
  } catch (err) {
    return failResult("bad_url", String(err instanceof Error ? err.message : err), started)
  }

  const origin = originOf(absolute)
  const allowed = new Set(input.allowedOrigins.map(o => {
    try { return originOf(o.includes("://") ? o : `http://${o}`) } catch { return o }
  }))
  if (![...allowed].some(a => a === origin)) {
    return blockedResult("origin_denied", `Origin ${origin} not in allowedOrigins`, started)
  }

  const headers: Record<string, string> = {
    accept: "application/json, text/plain, */*",
    ...(input.headers ?? {}),
  }
  let body: string | undefined
  if (input.jsonBody !== undefined) {
    headers["content-type"] = headers["content-type"] ?? "application/json"
    body = JSON.stringify(input.jsonBody)
  }

  try {
    const res = await fetch(absolute, {
      method,
      headers,
      body,
      redirect: "manual",
      signal: AbortSignal.timeout(input.timeoutMs ?? 15_000),
    })

    // Redirect to other origin is a new authorization boundary
    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get("location")
      if (loc) {
        try {
          const next = originOf(new URL(loc, absolute).toString())
          if (next !== origin && ![...allowed].includes(next)) {
            return blockedResult("redirect_origin_denied", `Redirect to ${next} not authorized`, started)
          }
        } catch { /* keep */ }
      }
    }

    const bodyText = await res.text()
    let bodyJson: unknown
    try { bodyJson = JSON.parse(bodyText) } catch { /* not json */ }

    const headerObj: Record<string, string> = {}
    res.headers.forEach((v, k) => { headerObj[k] = v })

    return okResult({
      request: {
        method,
        url: absolute,
        headersRedacted: redactHeaders(headers),
        bodyRedacted: redactBody(input.jsonBody),
      },
      status: res.status,
      ok: res.ok,
      headers: headerObj,
      bodyText: bodyText.slice(0, 200_000),
      bodyJson,
      durationMs: Date.now() - started,
      redirected: res.redirected,
      finalUrl: res.url || absolute,
    }, started)
  } catch (err) {
    const msg = String(err instanceof Error ? err.message : err)
    const code = /timeout|aborted/i.test(msg) ? "timeout" : /econnrefused/i.test(msg) ? "connection_refused" : "http_failed"
    return failResult(code, msg, started)
  }
}
