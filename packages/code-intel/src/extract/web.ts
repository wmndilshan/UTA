import { emptyFacts, type ElementInfo, type FileFacts, type FormInfo } from "../model"
import { lineOf, literalString, walk, withTree, type GrammarName, type SyntaxNode } from "../treeSitter"

const TEST_ID_ATTRS = new Set(["data-testid", "data-test-id", "data-test", "data-cy", "testID"])
const ROUTE_TAGS = new Set(["Route"])
const LINK_TAGS = new Set(["Link", "NavLink", "a", "RouterLink"])
const NAV_CALLS = new Set(["navigate", "push", "replace", "redirect", "navigateTo"])
const INPUT_TAGS = new Set(["input", "textarea", "select", "Input", "TextField", "TextInput", "Select"])
/** Express / Connect / similar: app.get("/x"), router.post("/y"), app.route("/z").get(...) */
const HTTP_ROUTE_METHODS = new Set(["get", "post", "put", "patch", "delete", "options", "head", "all", "use"])
const HTTP_METHOD_MAP = {
  get: "GET",
  post: "POST",
  put: "PUT",
  patch: "PATCH",
  delete: "DELETE",
  options: "OPTIONS",
  head: "HEAD",
  all: "ALL",
  use: "ALL",
} as const

/** File-system routes: Next.js app/ and pages/ directories. */
export function fileRoute(relPath: string): { path: string; dynamic: boolean } | undefined {
  const app = relPath.match(/(?:^|\/)app\/(.*?)\/?page\.[jt]sx?$/)
  const pages = relPath.match(/(?:^|\/)pages\/(.*)\.[jt]sx?$/)
  let segments: string[]
  if (app) segments = app[1] ? app[1].split("/") : []
  else if (pages && !/(^|\/)(_app|_document|_error|api\/.*)$/.test(pages[1]!)) segments = pages[1]!.split("/")
  else return undefined
  segments = segments.filter(segment => segment && !/^\(.*\)$/.test(segment) && !segment.startsWith("@"))
  if (segments.at(-1) === "index") segments.pop()
  const mapped = segments.map(segment => segment.replace(/^\[\[?\.\.\.(.+?)\]?\]$/, ":$1*").replace(/^\[(.+)\]$/, ":$1"))
  return { path: `/${mapped.join("/")}`, dynamic: mapped.some(segment => segment.startsWith(":")) }
}

function tagName(element: SyntaxNode): string {
  return element.childForFieldName("name")?.text ?? ""
}

function attributes(element: SyntaxNode): Map<string, { value?: string; node: SyntaxNode }> {
  const map = new Map<string, { value?: string; node: SyntaxNode }>()
  for (const attr of element.namedChildren) {
    if (attr?.type !== "jsx_attribute") continue
    const key = attr.namedChild(0)?.text ?? ""
    const valueNode = attr.namedChild(1)
    let value: string | undefined
    if (valueNode?.type === "string") value = literalString(valueNode)
    else if (valueNode?.type === "jsx_expression") value = literalString(valueNode.namedChild(0))
    map.set(key, { value, node: attr })
  }
  return map
}

/** Text directly inside a JSX element: <button>Save</button> → "Save". */
function jsxText(openTag: SyntaxNode): string | undefined {
  const element = openTag.parent
  if (element?.type !== "jsx_element") return undefined
  const text = element.namedChildren
    .filter(child => child?.type === "jsx_text")
    .map(child => child!.text.trim())
    .filter(Boolean)
    .join(" ")
  return text || undefined
}

function componentOf(node: SyntaxNode): string | undefined {
  for (let current = node.parent; current; current = current.parent) {
    if (["function_declaration", "class_declaration", "method_definition"].includes(current.type)) {
      const name = current.childForFieldName("name")?.text
      if (name && /^[A-Z]/.test(name)) return name
    }
    if (current.type === "variable_declarator") {
      const name = current.childForFieldName("name")?.text
      if (name && /^[A-Z]/.test(name)) return name
    }
  }
  return undefined
}

function roleForTag(tag: string, type?: string): ElementInfo["role"] {
  if (tag === "button" || /Button$/.test(tag) || type === "submit") return "button"
  if (tag === "a" || /Link$/.test(tag)) return "link"
  if (type === "checkbox" || type === "radio" || /Switch|Checkbox|Toggle/.test(tag)) return "toggle"
  if (INPUT_TAGS.has(tag)) return "input"
  return "other"
}

function calleeName(call: SyntaxNode): string | undefined {
  const fn = call.childForFieldName("function")
  if (!fn) return undefined
  if (fn.type === "identifier") return fn.text
  if (fn.type === "member_expression") return fn.childForFieldName("property")?.text
  return undefined
}

export async function extractWeb(relPath: string, source: string, options: { fileRoutes?: boolean } = {}): Promise<FileFacts> {
  const facts = emptyFacts()
  const grammar: GrammarName = /\.tsx$|\.jsx$|\.js$/.test(relPath) ? "tsx" : "typescript"
  // File-system routes only exist in a Next.js repository; a plain React app's src/pages/*.tsx are components.
  const route = options.fileRoutes === true && /export\s+default\b/.test(source) ? fileRoute(relPath) : undefined

  await withTree(grammar, source, root => {
    walk(root, node => {
      switch (node.type) {
        case "import_statement": {
          const from = literalString(node.childForFieldName("source"))
          if (from) facts.imports.push(from)
          break
        }
        case "function_declaration":
        case "class_declaration": {
          const name = node.childForFieldName("name")?.text
          if (name) facts.declarations.push(name)
          break
        }
        case "variable_declarator": {
          const name = node.childForFieldName("name")?.text
          if (name && /^[A-Za-z_$][\w$]*$/.test(name)) facts.declarations.push(name)
          break
        }
        case "jsx_opening_element":
        case "jsx_self_closing_element":
          visitJsx(node)
          break
        case "pair": {
          // createBrowserRouter([{ path: "/x", element: <X/> }]) and Vue/Angular route tables.
          const key = node.childForFieldName("key")?.text.replace(/["']/g, "")
          if (key !== "path") break
          const path = literalString(node.childForFieldName("value"))
          if (path === undefined || node.parent?.type !== "object") break
          // Only route objects qualify: plain data objects also carry a `path` field
          // (e.g. { path: 'title', label: 'Title' } in form/field descriptors).
          const siblingKeys = new Set(
            node.parent.namedChildren
              .map(sibling => sibling?.childForFieldName("key")?.text.replace(/["']/g, ""))
              .filter((entry): entry is string => entry !== undefined),
          )
          const ROUTE_OBJECT_KEYS = ["element", "component", "Component", "lazy", "children", "redirectTo", "loader", "action", "errorElement", "index"]
          if (!ROUTE_OBJECT_KEYS.some(routeKey => siblingKeys.has(routeKey))) break
          let component: string | undefined
          for (const sibling of node.parent.namedChildren) {
            const siblingKey = sibling?.childForFieldName("key")?.text
            if (sibling && ["element", "component", "Component"].includes(siblingKey ?? "")) {
              component = sibling.childForFieldName("value")?.text.match(/<?\s*([A-Z][\w.]*)/)?.[1]
            }
          }
          facts.routes.push({ path: normalizeRoute(path), platform: "web", component, file: relPath, line: lineOf(node), dynamic: /[:*[]/.test(path) })
          break
        }
        case "call_expression": {
          const name = calleeName(node)
          if (name && NAV_CALLS.has(name)) {
            const target = literalString(node.childForFieldName("arguments")?.namedChild(0))
            if (target?.startsWith("/")) {
              facts.navEdges.push({ platform: "web", from: componentOf(node), to: target, file: relPath, line: lineOf(node) })
            }
            break
          }
          // Express-style: app.get("/path", handler) / router.post('/path', ...)
          if (name && HTTP_ROUTE_METHODS.has(name)) {
            const fn = node.childForFieldName("function")
            const objectText = fn?.type === "member_expression" ? fn.childForFieldName("object")?.text ?? "" : ""
            if (!/\b(app|router|server|api|express)\b/i.test(objectText) && !/(Router|App|Server)$/.test(objectText)) break
            const path = literalString(node.childForFieldName("arguments")?.namedChild(0))
            if (path === undefined || !path.startsWith("/")) break
            // Skip middleware-only mounts that are clearly static asset folders when path has no handler name context
            const method = HTTP_METHOD_MAP[name as keyof typeof HTTP_METHOD_MAP] ?? "ALL"
            facts.routes.push({
              path: normalizeRoute(path),
              platform: "web",
              component: `${method} ${normalizeRoute(path)}`,
              file: relPath,
              line: lineOf(node),
              dynamic: /[:*]/.test(path),
              method,
            })
            if (method === "GET" || method === "ALL" || method === "HEAD") {
              facts.navEdges.push({ platform: "web", from: "ExpressApp", to: normalizeRoute(path), file: relPath, line: lineOf(node) })
            }
          }
          break
        }
      }
    })

    function visitJsx(node: SyntaxNode) {
      const tag = tagName(node)
      const attrs = attributes(node)
      const line = lineOf(node)
      const screen = componentOf(node)
      if (ROUTE_TAGS.has(tag)) {
        const path = attrs.get("path")?.value
        if (path !== undefined) {
          const elementAttr = attrs.get("element")?.node.text ?? attrs.get("component")?.node.text ?? ""
          const component = elementAttr.match(/(?:<|\{)\s*([A-Z][\w.]*)/)?.[1]
          facts.routes.push({ path: normalizeRoute(path), platform: "web", component, file: relPath, line, dynamic: /[:*]/.test(path) })
        }
        return
      }
      if (LINK_TAGS.has(tag)) {
        const to = attrs.get("to")?.value ?? attrs.get("href")?.value
        if (to?.startsWith("/")) facts.navEdges.push({ platform: "web", from: screen, to, file: relPath, line })
      }
      const testId = [...TEST_ID_ATTRS].map(attr => attrs.get(attr)?.value).find(Boolean)
      const label = attrs.get("aria-label")?.value ?? attrs.get("title")?.value ?? attrs.get("placeholder")?.value ?? attrs.get("label")?.value ?? jsxText(node)
      const role = roleForTag(tag, attrs.get("type")?.value)
      if (testId || (label && role !== "other")) {
        facts.elements.push({ platform: "web", testId, label, role, screen, file: relPath, line })
      }
      if (tag === "form" && node.type === "jsx_opening_element") facts.forms.push(collectForm(node.parent!, screen, line))
    }
  })

  for (const declared of facts.declarations) {
    if (/^[A-Z]/.test(declared) && (route || /(Page|Screen|View|Route)$/.test(declared))) {
      facts.screens.push({ name: declared, platform: "web", kind: route ? "page" : "component", file: relPath, route: route?.path })
      break
    }
  }
  if (route) facts.routes.push({ path: route.path, platform: "web", component: facts.screens[0]?.name, file: relPath, dynamic: route.dynamic })
  return facts

  function collectForm(form: SyntaxNode, screen: string | undefined, line: number): FormInfo {
    const fields: FormInfo["fields"] = []
    let submit: FormInfo["submit"]
    walk(form, child => {
      if (child.type !== "jsx_opening_element" && child.type !== "jsx_self_closing_element") return
      const tag = tagName(child)
      const attrs = attributes(child)
      const type = attrs.get("type")?.value
      const testId = [...TEST_ID_ATTRS].map(attr => attrs.get(attr)?.value).find(Boolean)
      if (INPUT_TAGS.has(tag) && type !== "submit") {
        fields.push({
          name: attrs.get("name")?.value ?? attrs.get("id")?.value,
          type: type ?? (tag === "textarea" ? "textarea" : tag === "select" ? "select" : "text"),
          label: attrs.get("aria-label")?.value ?? attrs.get("placeholder")?.value ?? attrs.get("label")?.value,
          testId,
          required: attrs.has("required"),
        })
      } else if ((tag === "button" && type !== "button") || type === "submit") {
        submit ??= { label: jsxText(child) ?? attrs.get("value")?.value, testId }
      }
    })
    return { platform: "web", screen, file: relPath, line, fields, submit }
  }
}

function normalizeRoute(path: string): string {
  if (path === "" || path === "/") return "/"
  return path.startsWith("/") ? path : `/${path}`
}
