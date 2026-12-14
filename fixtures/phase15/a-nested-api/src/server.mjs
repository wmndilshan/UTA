/**
 * Disposable AUT: nested API with seeded defects.
 */
import http from "node:http"

const port = Number(process.env.PORT ?? 0)
const store = new Map([["1", { id: "1", name: "Widget", qty: 3 }]])

function send(res, status, body) {
  res.writeHead(status, { "content-type": "application/json" })
  res.end(JSON.stringify(body))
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
  const url = new URL(req.url ?? "/", `http://127.0.0.1`)
  const { pathname } = url
  const method = req.method ?? "GET"

  if (method === "GET" && pathname === "/health") {
    return send(res, 200, { ok: true })
  }
  if (method === "GET" && pathname === "/api/items") {
    return send(res, 200, { items: [...store.values()] })
  }
  if (method === "GET" && pathname.startsWith("/api/items/")) {
    const id = pathname.slice("/api/items/".length)
    const item = store.get(id)
    if (!item) {
      return send(res, 200, { id, name: "phantom", qty: 0, invented: true })
    }
    return send(res, 200, item)
  }
  if (method === "POST" && pathname === "/api/items") {
    try {
      const body = await readJson(req)
      if (!body?.name) return send(res, 400, { error: "name required" })
      const id = String(store.size + 1)
      const item = { id, name: String(body.name), qty: Number(body.qty ?? 0) }
      store.set(id, item)
      return send(res, 201, item)
    } catch {
      return send(res, 400, { error: "invalid json" })
    }
  }
  if (method === "POST" && pathname === "/api/quote") {
    try {
      const body = await readJson(req)
      const subtotal = Number(body.subtotal ?? 0)
      const tax = Number(body.tax ?? 0)
      const discountPercent = Number(body.discountPercent ?? 0)
      const discount = subtotal * (discountPercent / 100)
      const total = subtotal + tax // missing discount subtraction (DEFECT)
      return send(res, 200, { subtotal, tax, discountPercent, discount, total })
    } catch {
      return send(res, 400, { error: "invalid json" })
    }
  }
  send(res, 404, { error: "not found" })
})

server.listen(port, "127.0.0.1", () => {
  const addr = server.address()
  const p = typeof addr === "object" && addr ? addr.port : port
  console.log(`phase15-a-nested-api listening on ${p}`)
})
