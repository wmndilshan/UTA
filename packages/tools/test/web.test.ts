import { afterEach, describe, expect, it, vi } from "vitest"
import { rankText, webRead, webSearch } from "../src"

afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs() })

const answer = (body: unknown, status = 200) => {
  const fetch = vi.fn(async (_url: string, _init: RequestInit) => new Response(JSON.stringify(body), { status }))
  vi.stubGlobal("fetch", fetch)
  return fetch
}

describe("web access through Exa", () => {
  it("returns pages and keeps the key out of the result", async () => {
    vi.stubEnv("EXA_API_KEY", "k-123")
    const fetch = answer({ results: [{ title: null, url: "https://a.dev", text: "hi" }] })
    const result = await webSearch({ query: "q", limit: 2 })
    expect(result).toMatchObject({ status: "success", data: [{ title: "", url: "https://a.dev", text: "hi" }] })
    expect(fetch.mock.calls[0]![1].headers).toMatchObject({ "x-api-key": "k-123" })
    expect(JSON.stringify(result)).not.toContain("k-123")
  })

  it("says what is wrong without a key, on an error answer and on an unreadable page", async () => {
    vi.stubEnv("EXA_API_KEY", "")
    expect(await webSearch({ query: "q", limit: 1 })).toMatchObject({ status: "blocked", error: { code: "no_key" } })
    vi.stubEnv("EXA_API_KEY", "k")
    answer({ error: "no credits" }, 402)
    expect(await webSearch({ query: "q", limit: 1 })).toMatchObject({ status: "failed", error: { code: "http_402" } })
    answer({ results: [], statuses: [{ status: "error", error: { tag: "CRAWL_NOT_FOUND" } }] })
    expect(await webRead({ url: "https://a.dev/x", maxChars: 500 })).toMatchObject({ status: "failed", error: { code: "unreadable" } })
  })

  it("never sends an internal address to the third party", async () => {
    vi.stubEnv("EXA_API_KEY", "k")
    const fetch = answer({ results: [] })
    for (const url of ["http://localhost:3000", "http://192.168.1.5/a", "http://[::1]/", "http://intranet/", "https://ci.internal/x", "https://me:pw@a.dev/", "file:///etc/passwd"]) {
      expect(await webRead({ url, maxChars: 500 }), url).toMatchObject({ status: "blocked" })
    }
    expect(fetch).not.toHaveBeenCalled()
  })
})

describe("rankText", () => {
  it("finds by separate words and typos, best first, and leaves unrelated text out", () => {
    const docs = [
      { id: "1", title: "Login needs a phone number", body: "the form rejects email" },
      { id: "2", title: "Offers list", body: "the login banner covers the first offer" },
      { id: "3", title: "Dark mode", body: "colours" },
    ]
    expect(rankText(docs, "how does the logn form work").map(doc => doc.id)).toEqual(["1", "2"])
    expect(rankText(docs, "the of")).toEqual([])
  })
})
