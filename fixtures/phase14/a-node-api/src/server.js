import http from "node:http"
import { calcPayment, authRoutes } from "./payment.js"

const port = Number(process.env.PORT ?? 4571)

const server = http.createServer((req, res) => {
  const url = new URL(req.url ?? "/", `http://127.0.0.1:${port}`)
  if (url.pathname === "/health") {
    res.writeHead(200, { "content-type": "application/json" })
    res.end(JSON.stringify({ ok: true }))
    return
  }
  if (url.pathname === "/auth/github" || url.pathname === "/auth/gitub") {
    const route = authRoutes.find(r => r.path === url.pathname)
    res.writeHead(route ? 200 : 404, { "content-type": "application/json" })
    res.end(JSON.stringify({ route: url.pathname, known: Boolean(route) }))
    return
  }
  if (url.pathname === "/payment" && req.method === "POST") {
    let body = ""
    req.on("data", c => { body += c })
    req.on("end", () => {
      try {
        const { amount, taxRate } = JSON.parse(body || "{}")
        const total = calcPayment(Number(amount), Number(taxRate))
        res.writeHead(200, { "content-type": "application/json" })
        res.end(JSON.stringify({ total }))
      } catch (err) {
        res.writeHead(400, { "content-type": "application/json" })
        res.end(JSON.stringify({ error: String(err) }))
      }
    })
    return
  }
  res.writeHead(404)
  res.end("not found")
})

server.listen(port, "127.0.0.1", () => {
  console.log(`fixture-a listening on ${port}`)
})
