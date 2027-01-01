import { existsSync, readFileSync, symlinkSync, unlinkSync } from "node:fs"
import type { Server } from "node:http"
import type { AddressInfo } from "node:net"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { tempDir } from "../../tools/test/tempDir"
import { AppTarget, flatten, resolveQuery, type Action, type ArtifactRef, type ArtifactStore, type ElementQuery, type Observation } from "@uta/core"
import { startFixtureServer } from "../../../fixtures/web/server.mjs"
import { WebDriver } from "../src"

/** Local-only: every page comes from fixtures/web on 127.0.0.1. */
const uploads = fileURLToPath(new URL("../../../fixtures/uploads", import.meta.url))

class TempArtifacts implements ArtifactStore {
  readonly dir = tempDir("uta-web-")
  pathFor(name: string) { return join(this.dir, name) }
  async put(name: string, data: Buffer | string, kind: ArtifactRef["kind"]): Promise<ArtifactRef> {
    const { writeFileSync } = await import("node:fs")
    writeFileSync(this.pathFor(name), data)
    return { id: name, kind, path: this.pathFor(name) }
  }
}

let server: Server
let driver: WebDriver
let artifacts: TempArtifacts

const node = (observation: Observation, query: ElementQuery) => {
  const match = resolveQuery(observation.root, query)
  if (!match.ok) throw new Error(`${match.reason}: ${JSON.stringify(query)}`)
  return { snapshotId: observation.snapshotId, elementId: match.node.id }
}

async function act(build: (observation: Observation) => Action): Promise<Observation> {
  const result = await driver.perform(build(await driver.observe()))
  expect(result, JSON.stringify(result)).toMatchObject({ ok: true })
  return driver.observe()
}

const text = (observation: Observation) => flatten(observation.root).map(item => [item.name, item.text, item.value].filter(Boolean).join(" ")).join("\n")

beforeAll(async () => {
  server = await startFixtureServer(0)
  const { port } = server.address() as AddressInfo
  artifacts = new TempArtifacts()
  // Prefer bundled Chromium; allow UTA_SMOKE_CHANNEL=chrome for system Chrome when bundled binary is absent.
  // Does not change production WebDriver defaults — test-only configuration.
  const smokeChannel = process.env.UTA_SMOKE_CHANNEL as "chrome" | "chrome-beta" | "msedge" | undefined
  const target = AppTarget.parse({
    platform: "web",
    baseUrl: `http://127.0.0.1:${port}/`,
    uploadsDir: uploads,
    ...(smokeChannel ? { channel: smokeChannel } : {}),
  }) as Extract<AppTarget, { platform: "web" }>
  driver = new WebDriver(target, artifacts)
  await driver.start()
}, 120_000)

afterAll(async () => {
  await driver?.stop()
  server?.close()
})

describe("WebDriver against local fixtures", () => {
  it("extracts structured list data with CSS selectors", async () => {
    await driver.perform({ type: "navigate", url: "/long-horizon.html" })
    const extracted = await driver.extractData({
      itemSelector: "[data-testid=record-card], .card",
      fields: {
        title: "strong",
        id: { attr: "data-record-id" },
      },
      limit: 5,
    })
    expect(extracted.ok).toBe(true)
    if (!extracted.ok) return
    expect(extracted.count).toBe(5)
    expect(extracted.records[0]).toMatchObject({ title: expect.any(String), id: expect.stringMatching(/^record-/) })
    // The CLI runs through tsx, whose __name() helper has to exist in the page.
    await expect(driver.perform({ type: "evaluateScript", script: "__name(() => 'ok', 'f')()" })).resolves.toMatchObject({ ok: true, detail: "ok" })
  })

  it("snapshots iframes with prefixed ids and page-relative bounds, and acts inside them", async () => {
    await driver.perform({ type: "navigate", url: "/features.html" })
    const observation = await driver.observe()
    const frame = flatten(observation.root).find(item => item.role === "webview")!
    expect(frame.name).toBe("Coupon form")
    const field = resolveQuery(observation.root, { testId: "coupon-code" })
    expect(field.ok && field.node.id).toMatch(/^f1e\d+$/)
    if (field.ok) expect(field.node.bounds!.y).toBeGreaterThanOrEqual(frame.bounds!.y)

    await act(obs => ({ type: "typeText", target: node(obs, { testId: "coupon-code" }), text: "SAVE10", clear: true, submit: false }))
    const after = await act(obs => ({ type: "tap", target: node(obs, { role: "button", name: "Check code" }) }))
    expect(text(after)).toContain("Code accepted")
  })

  it("walks open shadow roots", async () => {
    const after = await act(obs => ({ type: "tap", target: node(obs, { testId: "show-promo" }) }))
    expect(text(after)).toContain("Promo shown")
  })

  it("records and answers dialogs (dismiss by default, accept on request, prompt text)", async () => {
    let after = await act(obs => ({ type: "tap", target: node(obs, { role: "button", name: "Archive item" }) }))
    expect(text(after)).toContain("Archive cancelled")
    expect(after.signals.dialogs).toEqual(["confirm: Archive this item?"])

    await driver.perform({ type: "handleNextDialog", accept: true })
    after = await act(obs => ({ type: "tap", target: node(obs, { role: "button", name: "Archive item" }) }))
    expect(text(after)).toContain("Item archived")

    await driver.perform({ type: "handleNextDialog", accept: true, promptText: "Gift box" })
    after = await act(obs => ({ type: "tap", target: node(obs, { role: "button", name: "Rename item" }) }))
    expect(text(after)).toContain("Renamed to Gift box")
  })

  it("uploads only from the uploads folder", async () => {
    const after = await act(obs => ({ type: "uploadFile", target: node(obs, { role: "textbox", text: "Attachment" }), files: ["receipt.txt"] }))
    expect(text(after)).toContain("Selected: receipt.txt")
    const observation = await driver.observe()
    const escape = await driver.perform({ type: "uploadFile", target: node(observation, { role: "textbox", text: "Attachment" }), files: ["../web/index.html"] })
    expect(escape).toMatchObject({ ok: false, failure: { kind: "denied" } })

    // Symlink traversal test: symlink pointing outside uploads directory must be denied
    const symlinkPath = join(uploads, "symlink_escape.txt")
    try {
      if (existsSync(symlinkPath)) unlinkSync(symlinkPath)
      symlinkSync(join(uploads, "../web/index.html"), symlinkPath)
      const symlinkObs = await driver.observe()
      const symlinkEscape = await driver.perform({
        type: "uploadFile",
        target: node(symlinkObs, { role: "textbox", text: "Attachment" }),
        files: ["symlink_escape.txt"],
      })
      expect(symlinkEscape).toMatchObject({ ok: false, failure: { kind: "denied" } })
    } finally {
      if (existsSync(symlinkPath)) unlinkSync(symlinkPath)
    }
  })

  it("hovers to reveal menus", async () => {
    const before = await driver.observe()
    expect(resolveQuery(before.root, { role: "link", name: "Laptops" }).ok).toBe(false)
    const after = await act(obs => ({ type: "hover", target: node(obs, { text: "Products" }) }))
    expect(resolveQuery(after.root, { role: "link", name: "Laptops" }).ok).toBe(true)
  })

  it("selects in native and custom dropdowns", async () => {
    let after = await act(obs => ({ type: "selectOption", target: node(obs, { role: "combobox", name: "Country" }), option: "Japan" }))
    expect(text(after)).toContain("Country: Japan")
    after = await act(obs => ({ type: "selectOption", target: node(obs, { role: "combobox", name: "Plan" }), option: "Premium" }))
    expect(text(after)).toContain("Plan: Premium")
  })

  it("saves downloads as artifacts", async () => {
    await driver.perform({ type: "tap", target: node(await driver.observe(), { role: "link", name: "Download report" }) })
    const saved = join(artifacts.dir, "download-report.txt")
    // download.saveAs() finishes asynchronously after perform() returns; on a slow disk it can
    // take longer than a fixed sleep, so wait for the artifact itself before reading it.
    for (let attempt = 0; attempt < 50 && !existsSync(saved); attempt++) {
      await new Promise(resolve => setTimeout(resolve, 100))
    }
    const after = await driver.observe()
    expect(after.signals.downloads).toEqual(["report.txt"])
    expect(readFileSync(saved, "utf8")).toContain("Fixture data only.")
  })

  it("never leaves the app under test: off-host links and navigate are blocked before any request", async () => {
    await driver.perform({ type: "tap", target: node(await driver.observe(), { role: "link", name: "External docs" }) })
    const after = await driver.observe()
    expect(after.signals.blockedNavigations).toEqual(["https://example.org/docs"])
    expect(after.app.location).toMatch(/127\.0\.0\.1.*features\.html$/)
    expect(await driver.perform({ type: "navigate", url: "https://example.org/" })).toMatchObject({ ok: false, failure: { kind: "denied" } })
  })

  it("closes an unlabeled × modal and reveals the page behind it", async () => {
    await driver.perform({ type: "navigate", url: "/modal.html" })
    const before = await driver.observe()
    expect(resolveQuery(before.root, { role: "button", name: "Continue shopping" }).ok).toBe(false)
    const result = await driver.perform({ type: "dismissOverlay", escape: true })
    expect(result).toMatchObject({ ok: true, detail: expect.stringMatching(/closed overlay/) })
    const after = await driver.observe()
    expect(resolveQuery(after.root, { role: "button", name: "Continue shopping" }).ok).toBe(true)
    // Nothing is open now: the page's own "Continue shopping" button must be left alone.
    expect(await driver.perform({ type: "dismissOverlay", escape: true })).toMatchObject({ ok: true, detail: expect.stringMatching(/Escape/) })
    expect(text(await driver.observe())).toContain("Behind the notice")
    await driver.perform({ type: "navigate", url: "/features.html" })
  })

  it("dismisses an in-flow snackbar by its label, not by reaching for page buttons", async () => {
    await driver.perform({ type: "navigate", url: "/snackbar.html" })
    expect(await driver.perform({ type: "dismissOverlay", escape: true })).toMatchObject({ ok: true, detail: expect.stringMatching(/closed overlay via Got it/) })
    const after = await driver.observe()
    expect(resolveQuery(after.root, { role: "button", name: "Got it" }).ok).toBe(false)
    expect(text(after)).toContain("Snackbar")
  })

  it("refuses to act on an element whose content changed after the snapshot", async () => {
    await driver.perform({ type: "navigate", url: "/drift.html" })
    const early = await driver.observe()
    const ref = node(early, { role: "button", name: "Card Promotions" })
    try {
      await new Promise(resolve => setTimeout(resolve, 3300)) // the page swaps the labels 3 s after load
      expect(await driver.perform({ type: "tap", target: ref })).toMatchObject({ ok: false, failure: { kind: "stale_snapshot" } })
      const fresh = await act(obs => ({ type: "tap", target: node(obs, { role: "button", name: "Card Promotions" }) }))
      expect(text(fresh)).toContain("Opened Card Promotions")
    } finally {
      await driver.perform({ type: "navigate", url: "/features.html" })
    }
  })

  it("follows popups into new tabs and returns with back", async () => {
    const opened = await act(obs => ({ type: "tap", target: node(obs, { role: "link", name: "Open about in new tab" }) }))
    expect(opened.app.title).toMatch(/About.*\(tab 2\)/)
    expect(text(opened)).toContain("About us")
    const back = await act(() => ({ type: "back" }))
    expect(back.app.location).toMatch(/features\.html$/)
  })

  it("intercepts and mocks network API routes and handles storage clearing", async () => {
    // 1. Mock API Route (Success JSON)
    const mockRes = await driver.perform({
      type: "mockRoute",
      urlPattern: "**/api/user-profile",
      status: 200,
      body: JSON.stringify({ role: "admin", name: "Tester" }),
      contentType: "application/json",
    })
    expect(mockRes).toMatchObject({ ok: true })

    // Execute fetch inside page to test interception
    const fetched = await (driver as any).activePage.evaluate(async () => {
      const res = await fetch("/api/user-profile")
      return { status: res.status, data: await res.json() }
    })
    expect(fetched.status).toBe(200)
    expect(fetched.data).toEqual({ role: "admin", name: "Tester" })

    // 2. Mock API Route (Server 500 Failure)
    await driver.perform({
      type: "mockRoute",
      urlPattern: "**/api/failing-endpoint",
      status: 500,
      body: JSON.stringify({ error: "Internal Database Down" }),
      contentType: "application/json",
    })
    const failRes = await (driver as any).activePage.evaluate(async () => {
      const res = await fetch("/api/failing-endpoint")
      return { status: res.status, data: await res.json() }
    })
    expect(failRes.status).toBe(500)
    expect(failRes.data.error).toBe("Internal Database Down")

    // 3. Unmock route
    const unmock = await driver.perform({ type: "unmockRoute", urlPattern: "**/api/user-profile" })
    expect(unmock).toMatchObject({ ok: true })

    // 4. Clear storage
    const storageRes = await driver.perform({ type: "clearStorage" })
    expect(storageRes).toMatchObject({ ok: true })
  })

  it("evaluates JavaScript expressions via evaluateScript", async () => {
    const res = await driver.perform({ type: "evaluateScript", script: "1 + 2 + 3" })
    expect(res).toMatchObject({ ok: true, detail: "6" })

    const objRes = await driver.perform({ type: "evaluateScript", script: "({ test: true, count: 42 })" })
    expect(objRes).toMatchObject({ ok: true })
    expect(JSON.parse(objRes.detail!)).toEqual({ test: true, count: 42 })
  })

  it("repeats key presses according to the repeat parameter", async () => {
    const repeatRes = await driver.perform({ type: "pressKey", key: "ArrowDown", repeat: 3 })
    expect(repeatRes).toMatchObject({ ok: true })
  })

  it("waits, reloads, and manages tabs", async () => {
    await driver.perform({ type: "navigate", url: "/features.html" })
    const waited = await driver.perform({
      type: "waitFor",
      text: "Archive item",
      timeoutMs: 5_000,
    })
    expect(waited).toMatchObject({ ok: true })

    const reloaded = await driver.perform({ type: "reload" })
    expect(reloaded).toMatchObject({ ok: true })

    const opened = await driver.perform({ type: "openTab", url: "/login.html" })
    expect(opened).toMatchObject({ ok: true })
    expect((await driver.appState()).location).toMatch(/login\.html/)

    const closed = await driver.perform({ type: "closeTab" })
    expect(closed).toMatchObject({ ok: true })
    expect((await driver.appState()).location).toMatch(/features\.html/)
  })

  it("detects CAPTCHA challenges accurately via detectCaptcha and updates AppState blocker", async () => {
    // Standard fixture page has no CAPTCHA
    const noCaptcha = await driver.detectCaptcha()
    expect(noCaptcha.detected).toBe(false)
    const normalState = await driver.appState()
    expect(normalState.blocker).toBeUndefined()

    // Inject a synthetic Cloudflare Turnstile widget into the DOM to verify detection
    await (driver as any).activePage.evaluate(() => {
      const div = document.createElement("div")
      div.className = "cf-turnstile"
      div.style.width = "300px"
      div.style.height = "65px"
      div.setAttribute("data-sitekey", "0x4AAAAAA")
      document.body.appendChild(div)
    })

    const detected = await driver.detectCaptcha()
    expect(detected.detected).toBe(true)
    expect(detected.reason).toContain("CAPTCHA widget found on page")

    const blockedState = await driver.appState()
    expect(blockedState.blocker).toContain("captcha_challenge")

    // Cleanup injected widget
    await (driver as any).activePage.evaluate(() => {
      document.querySelector(".cf-turnstile")?.remove()
    })
    const cleared = await driver.detectCaptcha()
    expect(cleared.detected).toBe(false)
  })
})
