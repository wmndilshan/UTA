import http from "node:http"
import { readFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

const __dirname = dirname(fileURLToPath(import.meta.url))
const port = Number(process.env.PORT ?? 4591)
const html = readFileSync(join(__dirname, "index.html"))

http.createServer((req, res) => {
  if (req.url === "/health") {
    res.writeHead(200, { "content-type": "application/json" })
    res.end(JSON.stringify({ ok: true }))
    return
  }
  res.writeHead(200, { "content-type": "text/html" })
  res.end(html)
}).listen(port, "127.0.0.1", () => console.log(`fixture-d-browser on ${port}`))
