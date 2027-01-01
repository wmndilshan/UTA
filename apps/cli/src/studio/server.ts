import { randomBytes, timingSafeEqual } from "node:crypto"
import { readFile } from "node:fs/promises"
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http"
import { extname, isAbsolute, relative, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import type { Gateway } from "@uta/gateway"

export interface StudioOptions {
  gateway: Pick<Gateway, "call" | "close">
  runsDir: string
  /** 0 picks a free port. */
  port: number
  /** Prefills the target form. */
  defaults?: Record<string, string>
  listDevices(): Promise<{ serial: string; state: string }[]>
  connectWifi(serial: string): Promise<string>
}

/** The Studio is a front for these tools only; commands, files and git stay out of a browser's reach. */
const TOOLS = new Set([
  "device_observe", "device_act", "device_check", "device_stop", "record_case",
  "list_cases", "read_case", "run_case", "list_runs", "api_run_tests",
])

const TYPES: Record<string, string> = { ".png": "image/png", ".html": "text/html; charset=utf-8", ".json": "application/json", ".xml": "application/xml" }
const MAX_BODY = 1024 * 1024

/**
 * Local web app over the gateway. It can drive a phone, so it listens on loopback only, and every
 * request needs the session cookie that the one-time link sets (other sites and users cannot have it).
 */
export async function startStudio(options: StudioOptions): Promise<{ url: string; server: Server; close(): Promise<void> }> {
  const token = randomBytes(24).toString("hex")
  const page = await readFile(fileURLToPath(new URL("./studio.html", import.meta.url)))
  const runsDir = resolve(options.runsDir)
  // One phone, one browser session: calls take turns.
  let turn: Promise<unknown> = Promise.resolve()

  const server = createServer((request, response) => {
    handle(request, response).catch(error => send(response, 500, { error: String(error instanceof Error ? error.message : error) }))
  })

  async function handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const port = (server.address() as { port: number }).port
    // A foreign name resolving to 127.0.0.1 (DNS rebinding) still sends its own Host.
    if (request.headers.host !== `127.0.0.1:${port}`) return send(response, 403, { error: "open the Studio through its 127.0.0.1 link" })
    const url = new URL(request.url ?? "/", `http://127.0.0.1:${port}`)
    const cookie = `uta_studio_${port}`
    if (request.method === "GET" && url.pathname === "/" && same(url.searchParams.get("token") ?? "", token)) {
      response.writeHead(302, { location: "/", "set-cookie": `${cookie}=${token}; HttpOnly; SameSite=Strict; Path=/` }).end()
      return
    }
    const given = (request.headers.cookie ?? "").split("; ").find(part => part.startsWith(`${cookie}=`))?.slice(cookie.length + 1) ?? ""
    if (!same(given, token)) return send(response, 401, { error: "open the link printed by `uta studio`" })

    const route = `${request.method} ${url.pathname}`
    if (route === "GET /") {
      response.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" }).end(page)
      return
    }
    if (route === "GET /api/config") return send(response, 200, { defaults: options.defaults ?? {} })
    if (route === "GET /api/devices") return send(response, 200, await options.listDevices())
    if (route === "POST /api/wifi") {
      const { serial } = await body(request) as { serial?: unknown }
      if (typeof serial !== "string" || !serial) return send(response, 400, { error: "serial is required" })
      return send(response, 200, { serial: await options.connectWifi(serial) })
    }
    if (route === "POST /api/tool") {
      const { name, input } = await body(request) as { name?: unknown; input?: unknown }
      if (typeof name !== "string" || !TOOLS.has(name)) return send(response, 404, { error: "unknown tool" })
      const result = turn.then(() => options.gateway.call(name, input))
      turn = result.catch(() => undefined)
      return send(response, 200, await result)
    }
    if (route === "GET /file") return sendRunFile(response, url.searchParams.get("path") ?? "")
    if (request.method === "GET" && url.pathname.startsWith("/runs/")) return sendRunFile(response, decodeURIComponent(url.pathname.slice("/runs/".length)))
    send(response, 404, { error: "not found" })
  }

  /** Screenshots and reports, and nothing outside the runs folder. */
  async function sendRunFile(response: ServerResponse, path: string): Promise<void> {
    const file = resolve(runsDir, path)
    const inside = relative(runsDir, file)
    const type = TYPES[extname(file)]
    if (!inside || inside.startsWith("..") || isAbsolute(inside) || !type) return send(response, 404, { error: "not found" })
    const content = await readFile(file).catch(() => undefined)
    if (!content) return send(response, 404, { error: "not found" })
    // Reports quote text from the tested app, so nothing in them may run with the Studio's cookie.
    response.writeHead(200, { "content-type": type, "x-content-type-options": "nosniff", "content-security-policy": "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'" }).end(content)
  }

  await new Promise<void>((ready, failed) => server.once("error", failed).listen(options.port, "127.0.0.1", ready))
  return {
    url: `http://127.0.0.1:${(server.address() as { port: number }).port}/?token=${token}`,
    server,
    close: async () => {
      await options.gateway.close()
      await new Promise<void>(done => { server.close(() => done()); server.closeAllConnections() })
    },
  }
}

function same(given: string, expected: string): boolean {
  return given.length === expected.length && timingSafeEqual(Buffer.from(given), Buffer.from(expected))
}

function send(response: ServerResponse, status: number, value: unknown): void {
  response.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" }).end(JSON.stringify(value ?? null))
}

async function body(request: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of request as AsyncIterable<Buffer>) {
    size += chunk.length
    if (size > MAX_BODY) throw new Error("request too large")
    chunks.push(chunk)
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}")
}
