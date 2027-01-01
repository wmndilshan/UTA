import { mkdirSync, writeFileSync } from "node:fs"
import { request } from "node:http"
import { join } from "node:path"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { tempDir } from "../../../packages/tools/test/tempDir"
import { startStudio } from "../src/studio/server"

describe("UTA Studio server", () => {
  const calls: string[] = []
  let studio: Awaited<ReturnType<typeof startStudio>>
  let base: string
  let cookie: string

  beforeAll(async () => {
    const dir = tempDir("uta-studio-")
    mkdirSync(join(dir, "runs", "r1"), { recursive: true })
    writeFileSync(join(dir, "runs", "r1", "report.html"), "<h1>report</h1>")
    writeFileSync(join(dir, "secret.json"), "{}")
    studio = await startStudio({
      gateway: {
        call: async name => {
          calls.push(`start ${name}`)
          await new Promise(done => setTimeout(done, 20))
          calls.push(`end ${name}`)
          return { name }
        },
        close: async () => [],
      },
      runsDir: join(dir, "runs"),
      port: 0,
      listDevices: async () => [{ serial: "USB1", state: "device" }],
      connectWifi: async serial => `${serial}:wifi`,
    })
    base = new URL(studio.url).origin
    const login = await fetch(studio.url, { redirect: "manual" })
    cookie = login.headers.get("set-cookie")!
  })
  afterAll(() => studio.close())

  const get = (path: string) => fetch(base + path, { headers: { cookie: cookie.split(";")[0]! } })
  const post = (path: string, value: unknown) => fetch(base + path, { method: "POST", headers: { cookie: cookie.split(";")[0]! }, body: JSON.stringify(value) })

  it("lets in only the browser that opened the printed link", async () => {
    expect(cookie).toMatch(/HttpOnly; SameSite=Strict/)
    expect((await fetch(`${base}/`)).status).toBe(401)
    expect((await fetch(`${base}/?token=wrong`)).status).toBe(401)
    expect((await fetch(`${base}/api/tool`, { method: "POST", body: "{}" })).status).toBe(401)
    expect((await get("/")).status).toBe(200)
    // fetch cannot forge Host, a rebinding page effectively does.
    const { port } = new URL(base)
    const status = await new Promise(done => request({ host: "127.0.0.1", port, headers: { host: `evil.test:${port}`, cookie: cookie.split(";")[0]! } }, response => { response.resume(); done(response.statusCode) }).end())
    expect(status).toBe(403)
  })

  it("exposes testing tools but no command, file or git tool", async () => {
    await expect((await post("/api/tool", { name: "list_cases" })).json()).resolves.toEqual({ name: "list_cases" })
    for (const name of ["command_run", "file_read", "process_start", "git_diff"]) expect((await post("/api/tool", { name })).status).toBe(404)
    expect(calls.join()).not.toContain("command_run")
  })

  it("runs device calls one after another", async () => {
    calls.length = 0
    await Promise.all([post("/api/tool", { name: "device_act" }), post("/api/tool", { name: "device_check" })])
    expect(calls.map(call => call.split(" ")[0])).toEqual(["start", "end", "start", "end"])
  })

  it("serves run files without scripts, and nothing outside the runs folder", async () => {
    const report = await get("/runs/r1/report.html")
    expect(report.status).toBe(200)
    expect(report.headers.get("content-security-policy")).toContain("default-src 'none'")
    for (const path of ["/runs/..%2Fsecret.json", "/file?path=..%2Fsecret.json", `/file?path=${encodeURIComponent("C:/Windows/win.ini")}`]) expect((await get(path)).status).toBe(404)
  })
})
