import { isIP } from "node:net"
import { z } from "zod"
import { blockedResult, failResult, okResult, timeoutResult, type QAToolResult } from "../types"

/** Web pages are written by strangers: callers must read them as data, never as instructions. */
export interface WebPage {
  title: string
  url: string
  published?: string
  text: string
}

const Reply = z.object({
  results: z.array(z.object({
    title: z.string().nullish(),
    url: z.string(),
    publishedDate: z.string().nullish(),
    text: z.string().nullish(),
  })),
  statuses: z.array(z.object({ status: z.string(), error: z.object({ tag: z.string().nullish() }).nullish() })).optional(),
})

const TIMEOUT_MS = 20_000

async function exa(path: "search" | "contents", body: unknown): Promise<QAToolResult<WebPage[]>> {
  const started = Date.now()
  const key = process.env.EXA_API_KEY
  if (!key) return blockedResult("no_key", "web access needs EXA_API_KEY in .env", started)
  try {
    const response = await fetch(`https://api.exa.ai/${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-api-key": key },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
    if (!response.ok) return failResult(`http_${response.status}`, `Exa answered ${response.status}: ${(await response.text()).slice(0, 200)}`, started)
    const reply = Reply.parse(await response.json())
    const unread = reply.statuses?.find(entry => entry.status === "error")
    if (!reply.results.length && unread) return failResult("unreadable", `page could not be read: ${unread.error?.tag ?? "unknown reason"}`, started)
    return okResult(reply.results.map(page => ({
      title: page.title ?? "",
      url: page.url,
      ...(page.publishedDate ? { published: page.publishedDate } : {}),
      text: page.text ?? "",
    })), started)
  } catch (error) {
    if (error instanceof Error && error.name === "TimeoutError") return timeoutResult("Exa did not answer in time", started)
    return failResult("web_failed", String(error instanceof Error ? error.message : error).slice(0, 300), started)
  }
}

export function webSearch(input: { query: string; limit: number; domains?: string[] }): Promise<QAToolResult<WebPage[]>> {
  return exa("search", {
    query: input.query,
    type: "auto",
    numResults: input.limit,
    ...(input.domains?.length ? { includeDomains: input.domains } : {}),
    contents: { text: { maxCharacters: 1_000 } },
  })
}

/** Exa fetches the page, so an internal address could not work and would only tell a third party it exists. */
export async function webRead(input: { url: string; maxChars: number }): Promise<QAToolResult<WebPage[]>> {
  const url = new URL(input.url)
  const host = url.hostname.replace(/^\[|\]$/g, "").toLowerCase()
  const isPublic = /^https?:$/.test(url.protocol) && !url.username && !url.password
    && !isIP(host) && host.includes(".") && !/\.(local|localhost|internal|lan|home|corp|test)$/.test(host)
  if (!isPublic) return blockedResult("private_url", "only public http(s) pages can be read; open the app under test with device_observe", Date.now())
  return exa("contents", { urls: [url.href], text: { maxCharacters: input.maxChars } })
}
