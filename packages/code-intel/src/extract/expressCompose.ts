/**
 * Phase 15: compose Express router mounts into effective routes.
 * Handles statically resolvable patterns like:
 *   app.use("/api", userRouter)
 *   userRouter.get("/:id", handler)
 * → GET /api/:id
 */
import type { RouteInfo } from "../model"

export interface MountEdge {
  parentVar: string
  prefix: string
  childVar: string
  file: string
  line?: number
}

export interface RawRouteBinding {
  routerVar: string
  method: NonNullable<RouteInfo["method"]>
  path: string
  handler?: string
  file: string
  line?: number
}

const METHOD = /^(get|post|put|patch|delete|options|head|all)$/i

/**
 * Extract mount edges and router-local routes from source text (regex, file-level).
 * Used as a complement to tree-sitter extractWeb when composing prefixes.
 */
export function extractExpressBindings(relPath: string, source: string): {
  mounts: MountEdge[]
  bindings: RawRouteBinding[]
} {
  const mounts: MountEdge[] = []
  const bindings: RawRouteBinding[] = []
  const lines = source.split(/\r?\n/)

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? ""
    const lineNo = i + 1

    // app.use("/api", userRouter) or app.use('/api', users)
    const mount = line.match(/\b(\w+)\.use\(\s*['"]([^'"]+)['"]\s*,\s*(\w+)\s*\)/)
    if (mount) {
      mounts.push({
        parentVar: mount[1]!,
        prefix: mount[2]!,
        childVar: mount[3]!,
        file: relPath,
        line: lineNo,
      })
    }

    // router.get("/x", handler) / app.post('/y', ...)
    const route = line.match(/\b(\w+)\.(get|post|put|patch|delete|options|head|all)\(\s*['"]([^'"]+)['"]/)
    if (route && METHOD.test(route[2]!)) {
      const handlerMatch = line.match(new RegExp(String.raw`,\s*([A-Za-z_$][\w$]*)\s*[),]`))
      bindings.push({
        routerVar: route[1]!,
        method: route[2]!.toUpperCase() as RawRouteBinding["method"],
        path: route[3]!,
        handler: handlerMatch?.[1],
        file: relPath,
        line: lineNo,
      })
    }
  }
  return { mounts, bindings }
}

function joinPath(prefix: string, path: string): string {
  const a = prefix.replace(/\/$/, "") || ""
  const b = path.startsWith("/") ? path : `/${path}`
  if (!a) return b === "" ? "/" : b
  const joined = `${a}${b}`.replace(/\/{2,}/g, "/")
  return joined || "/"
}

/**
 * Resolve effective routes by applying mount prefixes transitively (bounded).
 */
export function composeExpressRoutes(
  mounts: MountEdge[],
  bindings: RawRouteBinding[],
  existing: RouteInfo[] = [],
): RouteInfo[] {
  // Map child → list of absolute prefixes from roots (app/server)
  const prefixes = new Map<string, Set<string>>()
  const roots = new Set(["app", "server", "api", "express"])

  for (const m of mounts) {
    if (roots.has(m.parentVar.toLowerCase()) || /^app|server/i.test(m.parentVar)) {
      const set = prefixes.get(m.childVar) ?? new Set()
      set.add(m.prefix.startsWith("/") ? m.prefix : `/${m.prefix}`)
      prefixes.set(m.childVar, set)
    }
  }
  // One level of nesting: parent itself mounted
  for (const m of mounts) {
    const parentPrefs = prefixes.get(m.parentVar)
    if (!parentPrefs) continue
    const set = prefixes.get(m.childVar) ?? new Set()
    for (const p of parentPrefs) set.add(joinPath(p, m.prefix))
    prefixes.set(m.childVar, set)
  }

  const composed: RouteInfo[] = []
  const seen = new Set<string>()

  const push = (r: RouteInfo) => {
    const key = `${r.method ?? "ALL"} ${r.path} ${r.file}:${r.line ?? 0}`
    if (seen.has(key)) return
    seen.add(key)
    composed.push(r)
  }

  for (const r of existing) push(r)

  for (const b of bindings) {
    const prefs = prefixes.get(b.routerVar)
    const paths = prefs && prefs.size
      ? [...prefs].map(p => joinPath(p, b.path))
      : roots.has(b.routerVar.toLowerCase()) || /^(app|server)$/i.test(b.routerVar)
        ? [b.path.startsWith("/") ? b.path : `/${b.path}`]
        : [] // unknown router without mount — skip rather than invent root path

    for (const path of paths) {
      push({
        path,
        platform: "web",
        component: b.handler ? `${b.method} ${path} → ${b.handler}` : `${b.method} ${path}`,
        file: b.file,
        line: b.line,
        dynamic: /[:*]/.test(path),
        method: b.method,
      })
    }
  }

  return composed
}
