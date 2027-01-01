import { createServer, type Server } from "node:http"
import type { AddressInfo } from "node:net"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { AppTarget, flatten, resolveQuery, type ArtifactStore } from "@uta/core"
import { WebDriver } from "../src"

/** A page that never stops polling, as analytics and live feeds do. */
const PAGE = `<!doctype html><title>Polls</title>
<button onclick="this.nextElementSibling.textContent = 'counted'">Count</button><p></p>
<button onclick="fetch('/slow').then(r => r.text()).then(t => document.getElementById('data').textContent = t)">Load</button><p id="data"></p>
<button onclick="window.open('/other')">Open tab</button>
<a href="/other" target="_blank">Blank link</a>
<select aria-label="Size" onchange="location.href = '/other?size=' + this.value"><option>Small</option><option>Large</option></select>
<script>setInterval(() => fetch('/poll'), 200)</script>`

let server: Server
let driver: WebDriver

async function act(name: string, option?: string) {
  const { root, snapshotId } = await driver.observe()
  const match = resolveQuery(root, { name })
  if (!match.ok) throw new Error(`${name}: ${match.reason}`)
  const target = { snapshotId, elementId: match.node.id }
  const started = Date.now()
  const result = await driver.perform(option ? { type: "selectOption", target, option } : { type: "tap", target } as never)
  expect(result, JSON.stringify(result)).toMatchObject({ ok: true })
  const ms = Date.now() - started
  const observation = await driver.observe()
  return { ms, location: observation.app.location, text: flatten(observation.root).map(node => node.name ?? node.text ?? "").join("\n") }
}

beforeAll(async () => {
  server = createServer((request, response) => {
    const reply = (body: string) => response.writeHead(200, { "content-type": "text/html" }).end(body)
    if (request.url === "/slow") setTimeout(() => reply("42 offers"), 500)
    else if (request.url === "/poll") setTimeout(() => reply("ok"), 20)
    else if (request.url?.startsWith("/other")) setTimeout(() => reply("<title>Other</title><h1>Other page</h1>"), 900)
    else reply(PAGE)
  })
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve))
  const target = AppTarget.parse({
    platform: "web",
    baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}/`,
    ...(process.env.UTA_SMOKE_CHANNEL ? { channel: process.env.UTA_SMOKE_CHANNEL } : {}),
  }) as Extract<AppTarget, { platform: "web" }>
  driver = new WebDriver(target, { pathFor: () => "", put: async () => ({}) } as unknown as ArtifactStore)
  await driver.start()
}, 120_000)

afterAll(async () => {
  await driver?.stop()
  server?.close()
})

describe("waiting after a web action", () => {
  it("waits for what the action started, and no longer", async () => {
    await driver.perform({ type: "navigate", url: "/" } as never)

    const count = await act("Count")
    expect(count.text).toContain("counted")
    expect(count.ms).toBeLessThan(1_400)

    expect((await act("Load")).text).toContain("42 offers")
  })

  it.each(["Open tab", "Blank link"])("follows the new tab from %s", async name => {
    const opened = await act(name)
    expect(opened.location).toContain("/other")
    expect(opened.text).toContain("Other page")
    await driver.perform({ type: "closeTab" } as never)
  })

  it("waits for the page a choice navigates to", async () => {
    const chosen = await act("Size", "Large")
    expect(chosen.location).toContain("/other?size=Large")
    expect(chosen.text).toContain("Other page")
  })
})
