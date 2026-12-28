import http from "node:http"
import { readFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

const __dirname = dirname(fileURLToPath(import.meta.url))
const publicDir = join(__dirname, "..", "public")
const port = Number(process.env.PORT ?? 0)
const items = new Map([["1", { id: "1", name: "Alpha", qty: 1 }]])
let forceSaveFail = process.env.FORCE_SAVE_FAIL !== "0"

function send(res, status, body, type = "application/json") {
  res.writeHead(status, { "content-type": type })
  res.end(typeof body === "string" ? body : JSON.stringify(body))
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    let raw = ""
    req.on("data", c => { raw += c })
    req.on("end", () => {
      try { resolve(raw ? JSON.parse(raw) : {}) } catch (e) { reject(e) }
    })
  })
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", "http://127.0.0.1")
  const method = req.method ?? "GET"

  if (method === "GET" && (url.pathname === "/" || url.pathname === "/index.html")) {
    return send(res, 200, readFileSync(join(publicDir, "index.html"), "utf8"), "text/html; charset=utf-8")
  }
  if (method === "GET" && url.pathname === "/app.js") {
    return send(res, 200, readFileSync(join(publicDir, "app.js"), "utf8"), "text/javascript; charset=utf-8")
  }
  if (method === "GET" && url.pathname === "/health") return send(res, 200, { ok: true })

  if (method === "GET" && url.pathname === "/api/items") {
    const q = (url.searchParams.get("q") ?? "").toLowerCase()
    let list = [...items.values()]
    if (q) list = list.filter(i => i.name.toLowerCase().includes(q))
    return send(res, 200, { items: list })
  }

  if (method === "POST" && url.pathname === "/api/items") {
    if (forceSaveFail) return send(res, 500, { error: "seeded save failure" })
    try {
      const body = await readJson(req)
      const id = String(items.size + 1)
      const item = { id, name: String(body.name ?? "unnamed"), qty: Number(body.qty ?? 0) }
      items.set(id, item)
      return send(res, 201, item)
    } catch {
      return send(res, 400, { error: "bad json" })
    }
  }

  if (method === "PATCH" && url.pathname.startsWith("/api/items/")) {
    const id = url.pathname.slice("/api/items/".length)
    const item = items.get(id)
    if (!item) return send(res, 404, { error: "not found" })
    try {
      const body = await readJson(req)
      const next = { ...item, name: body.name ?? item.name, qty: body.qty ?? item.qty }
      items.set(id, next)
      return send(res, 200, next)
    } catch {
      return send(res, 400, { error: "bad json" })
    }
  }

  send(res, 404, { error: "not found" })
})

server.listen(port, "127.0.0.1", () => {
  const addr = server.address()
  console.log(`fullstack-app fixture listening on ${typeof addr === "object" && addr ? addr.port : port}`)
})
