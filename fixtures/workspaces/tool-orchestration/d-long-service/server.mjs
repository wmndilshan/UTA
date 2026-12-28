import http from "node:http"

const port = Number(process.env.PORT ?? 4582)
const delayMs = Number(process.env.STARTUP_DELAY_MS ?? 800)
const fail = process.env.FAIL_STARTUP === "1"

if (fail) {
  console.error("intentional startup failure")
  process.exit(2)
}

await new Promise(r => setTimeout(r, delayMs))

const server = http.createServer((req, res) => {
  if (req.url?.startsWith("/health")) {
    res.writeHead(200, { "content-type": "application/json" })
    res.end(JSON.stringify({ ok: true, service: "fixture-d" }))
    return
  }
  if (req.url?.startsWith("/smoke")) {
    res.writeHead(200, { "content-type": "text/plain" })
    res.end("smoke-ok")
    return
  }
  res.writeHead(404)
  res.end("missing")
})

server.listen(port, "127.0.0.1", () => {
  console.log(`fixture-d ready on ${port}`)
})
