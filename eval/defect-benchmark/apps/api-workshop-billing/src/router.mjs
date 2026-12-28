// A small Express-style router: string paths with ":name" parameters, one handler per route.
export class HttpError extends Error {
  constructor(status, message) {
    super(message)
    this.status = status
  }
}

export const badRequest = message => new HttpError(400, message)
export const notFound = (what = "Resource") => new HttpError(404, `${what} not found`)
export const conflict = message => new HttpError(409, message)

function sendJson(response, status, body) {
  if (response.headersSent) return
  response.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" })
  response.end(JSON.stringify(body))
}

export function createRouter() {
  const routes = []

  const add = (method, path, handler) => {
    routes.push({ method, segments: path.split("/").filter(Boolean), handler })
  }

  return {
    routes,
    get: (path, handler) => add("GET", path, handler),
    post: (path, handler) => add("POST", path, handler),
    put: (path, handler) => add("PUT", path, handler),
    patch: (path, handler) => add("PATCH", path, handler),
    delete: (path, handler) => add("DELETE", path, handler),

    /** Finds the route for `method` + path segments; resolves ":name" segments into `params`. */
    match(method, segments) {
      for (const route of routes) {
        if (route.method !== method || route.segments.length !== segments.length) continue
        const params = {}
        const hit = route.segments.every((segment, index) => {
          if (segment.startsWith(":")) {
            params[segment.slice(1)] = decodeURIComponent(segments[index])
            return true
          }
          return segment === segments[index]
        })
        if (hit) return { route, params }
      }
      return null
    },
  }
}

async function readJson(request) {
  const chunks = []
  for await (const chunk of request) chunks.push(chunk)
  const text = Buffer.concat(chunks).toString("utf8")
  if (text.trim() === "") return {}
  try {
    return JSON.parse(text)
  } catch {
    throw badRequest("Request body is not valid JSON")
  }
}

/** An app holds routers mounted under a path prefix, like `app.use("/api", router)`. */
export function createApp() {
  const mounts = []

  return {
    mounts,
    use: (prefix, router) => mounts.push({ prefix: prefix.replace(/\/$/, ""), router }),

    async handle(request, response) {
      const url = new URL(request.url, "http://localhost")
      const pathname = url.pathname.replace(/\/$/, "") || "/"
      try {
        for (const mount of mounts) {
          if (pathname !== mount.prefix && !pathname.startsWith(`${mount.prefix}/`)) continue
          const segments = pathname.slice(mount.prefix.length).split("/").filter(Boolean)
          const matched = mount.router.match(request.method, segments)
          // Several routers share a prefix: a router without a match hands over to the next.
          if (!matched) continue
          const req = {
            params: matched.params,
            query: Object.fromEntries(url.searchParams),
            json: () => readJson(request),
          }
          const res = { json: (status, body) => sendJson(response, status, body) }
          await matched.route.handler(req, res)
          return
        }
        throw notFound("Route")
      } catch (error) {
        if (error instanceof HttpError) {
          sendJson(response, error.status, { error: error.message })
          return
        }
        console.error(error)
        sendJson(response, 500, { error: "Server error" })
      }
    },
  }
}
