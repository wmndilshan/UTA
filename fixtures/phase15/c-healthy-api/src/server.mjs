import http from "node:http"

const port = Number(process.env.PORT ?? 0)

function send(res, status, body) {
  res.writeHead(status, { "content-type": "application/json" })
  res.end(JSON.stringify(body))
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url ?? "/", "http://127.0.0.1")
  if (req.method === "GET" && url.pathname === "/health") return send(res, 200, { ok: true })
  if (req.method === "GET" && url.pathname === "/api/items") return send(res, 200, { items: [] })
  if (req.method === "GET" && url.pathname.startsWith("/api/items/")) {
    return send(res, 404, { error: "not found", id: url.pathname.slice("/api/items/".length) })
  }
  send(res, 404, { error: "not found" })
})

server.listen(port, "127.0.0.1", () => {
  const addr = server.address()
  console.log(`phase15-c-healthy-api listening on ${typeof addr === "object" && addr ? addr.port : port}`)
})
