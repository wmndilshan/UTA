// Minimal static server for the web fixture. Usage: node server.mjs [port]
import { createServer } from "node:http"
import { readFile } from "node:fs/promises"
import { extname, join, normalize } from "node:path"
import { fileURLToPath } from "node:url"

const root = fileURLToPath(new URL(".", import.meta.url))

export function startFixtureServer(port = 0) {
  const server = createServer(async (req, res) => {
    const path = new URL(req.url ?? "/", "http://x").pathname
    if (path === "/api/fail") return res.writeHead(500).end("fail")
    const file = path === "/" || path === "/dashboard" ? "index.html" : normalize(path).replace(/^\/+/, "")
    try {
      const body = await readFile(join(root, file))
      const types = { ".html": "text/html; charset=utf-8", ".txt": "text/plain; charset=utf-8", ".json": "application/json", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8" }
      res.writeHead(200, { "content-type": types[extname(file)] ?? "application/octet-stream" }).end(body)
    } catch {
      res.writeHead(404).end("not found")
    }
  })
  return new Promise(resolve => server.listen(port, "127.0.0.1", () => resolve(server)))
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const server = await startFixtureServer(Number(process.argv[2] ?? 4173))
  console.log(`fixture site on http://127.0.0.1:${server.address().port}`)
}
