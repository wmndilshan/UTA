import { XMLParser } from "fast-xml-parser"
import { emptyFacts, type FileFacts } from "../model"
import { lineOf, literalString, walk, withTree, type SyntaxNode } from "../treeSitter"

const xml = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: "",
  allowBooleanAttributes: true,
  isArray: (_name, _path, _isLeaf, isAttribute) => !isAttribute,
})

type XmlNode = Record<string, unknown>

function* xmlNodes(value: unknown, tag = ""): Generator<{ tag: string; attrs: Record<string, string>; node: XmlNode }> {
  if (Array.isArray(value)) {
    for (const item of value) yield* xmlNodes(item, tag)
    return
  }
  if (!value || typeof value !== "object") return
  const node = value as XmlNode
  const attrs: Record<string, string> = {}
  for (const [key, child] of Object.entries(node)) if (typeof child === "string") attrs[key] = child
  if (tag) yield { tag, attrs, node }
  for (const [key, child] of Object.entries(node)) if (typeof child === "object") yield* xmlNodes(child, key)
}

export interface ManifestFacts {
  packageName?: string
  launcherActivity?: string
  activities: string[]
  deepLinks: string[]
}

export function parseManifest(source: string): ManifestFacts {
  const doc = xml.parse(source)
  const facts: ManifestFacts = { activities: [], deepLinks: [] }
  for (const { tag, attrs, node } of xmlNodes(doc)) {
    if (tag === "manifest" && attrs.package) facts.packageName = attrs.package
    if (tag !== "activity" && tag !== "activity-alias") continue
    const name = attrs["android:name"]
    if (!name) continue
    facts.activities.push(name)
    for (const filter of xmlNodes(node["intent-filter"], "intent-filter")) {
      const actions = [...xmlNodes(filter.node.action, "action")].map(action => action.attrs["android:name"])
      const categories = [...xmlNodes(filter.node.category, "category")].map(category => category.attrs["android:name"])
      if (actions.includes("android.intent.action.MAIN") && categories.includes("android.intent.category.LAUNCHER")) facts.launcherActivity ??= name
      if (actions.includes("android.intent.action.VIEW")) {
        for (const data of xmlNodes(filter.node.data, "data")) {
          const scheme = data.attrs["android:scheme"]
          if (!scheme) continue
          const host = data.attrs["android:host"] ?? ""
          const path = data.attrs["android:path"] ?? data.attrs["android:pathPrefix"] ?? ""
          facts.deepLinks.push(`${scheme}://${host}${path}`)
        }
      }
    }
  }
  return facts
}

export function parseStrings(source: string): Record<string, string> {
  const strings: Record<string, string> = {}
  for (const { tag, node } of xmlNodes(xml.parse(source))) {
    if (tag !== "string") continue
    const name = node.name
    const text = node["#text"]
    if (typeof name === "string" && (typeof text === "string" || typeof text === "number")) strings[name] = String(text)
  }
  return strings
}

const resolve = (value: string | undefined, strings: Record<string, string>) =>
  value?.startsWith("@string/") ? strings[value.slice(8)] ?? value : value

/** res/layout/*.xml: ids, labels and hints; res/navigation/*.xml: destinations and actions. */
export function extractAndroidXml(relPath: string, source: string, strings: Record<string, string>): FileFacts {
  const facts = emptyFacts()
  const doc = xml.parse(source)
  const fileName = relPath.split("/").pop()!.replace(/\.xml$/, "")
  if (/\/res\/layout[^/]*\//.test(relPath)) {
    facts.screens.push({ name: fileName, platform: "android", kind: "layout", file: relPath })
    for (const { tag, attrs } of xmlNodes(doc)) {
      const id = attrs["android:id"]?.replace(/^@\+?id\//, "")
      const label = resolve(attrs["android:text"] ?? attrs["android:contentDescription"] ?? attrs["android:hint"], strings)
      if (!id && !label) continue
      const short = tag.split(".").pop() ?? tag
      const role = /Button/.test(short) ? "button" : /EditText|TextInputEditText/.test(short) ? "input" : /Switch|CheckBox|Radio|Toggle/.test(short) ? "toggle" : /TextView/.test(short) ? "text" : "other"
      facts.elements.push({ platform: "android", testId: id, label, role, screen: fileName, file: relPath })
    }
  } else if (/\/res\/navigation\//.test(relPath)) {
    for (const { tag, attrs, node } of xmlNodes(doc)) {
      if (!["fragment", "activity", "dialog", "composable"].includes(tag)) continue
      const id = attrs["android:id"]?.replace(/^@\+?id\//, "") ?? attrs["android:name"]
      if (!id) continue
      facts.screens.push({ name: id, platform: "android", kind: tag === "activity" ? "activity" : "fragment", file: relPath, route: resolve(attrs["android:label"], strings) })
      for (const action of xmlNodes(node.action, "action")) {
        const to = action.attrs["app:destination"]?.replace(/^@\+?id\//, "")
        if (to) facts.navEdges.push({ platform: "android", from: id, to, file: relPath })
      }
      for (const link of xmlNodes(node.deepLink, "deepLink")) {
        if (link.attrs["app:uri"]) facts.routes.push({ path: link.attrs["app:uri"], platform: "android", component: id, file: relPath, dynamic: link.attrs["app:uri"].includes("{") })
      }
    }
  }
  return facts
}

function kotlinCallee(call: SyntaxNode): string | undefined {
  const head = call.namedChild(0)
  if (!head) return undefined
  if (head.type === "simple_identifier") return head.text
  if (head.type === "navigation_expression") {
    const suffix = head.namedChildren.filter(child => child?.type === "navigation_suffix").pop()
    return suffix?.namedChild(0)?.text
  }
  return undefined
}

function kotlinStringArgs(call: SyntaxNode): { name?: string; value: string }[] {
  const suffix = call.namedChildren.find(child => child?.type === "call_suffix")
  const args = suffix?.namedChildren.find(child => child?.type === "value_arguments")
  if (!args) return []
  return args.namedChildren.flatMap(arg => {
    if (arg?.type !== "value_argument") return []
    const children = arg.namedChildren.filter((child): child is SyntaxNode => child !== null)
    const name = children.length > 1 && children[0]!.type === "simple_identifier" ? children[0]!.text : undefined
    const value = literalString(children.at(-1))
    return value === undefined ? [] : [{ name, value }]
  })
}

function enclosingFunction(node: SyntaxNode): string | undefined {
  for (let current = node.parent; current; current = current.parent) {
    if (current.type === "function_declaration" || current.type === "class_declaration") {
      return current.namedChildren.find(child => child?.type === "simple_identifier" || child?.type === "type_identifier")?.text
    }
  }
  return undefined
}

/** Kotlin (Compose + classic Views): screens, testTags, labels, nav routes. */
export async function extractKotlin(relPath: string, source: string): Promise<FileFacts> {
  const facts = emptyFacts()
  await withTree("kotlin", source, root => {
    walk(root, node => {
      if (node.type === "import_header") {
        const path = node.namedChild(0)?.text
        if (path) facts.imports.push(path)
      } else if (node.type === "class_declaration" || node.type === "object_declaration") {
        const name = node.namedChildren.find(child => child?.type === "type_identifier")?.text
        if (!name) return
        facts.declarations.push(name)
        const supertypes = node.namedChildren.filter(child => child?.type === "delegation_specifier").map(child => child!.text).join(" ")
        if (/Activity\b/.test(supertypes)) facts.screens.push({ name, platform: "android", kind: "activity", file: relPath, line: lineOf(node) })
        else if (/Fragment\b/.test(supertypes)) facts.screens.push({ name, platform: "android", kind: "fragment", file: relPath, line: lineOf(node) })
      } else if (node.type === "function_declaration") {
        const name = node.namedChildren.find(child => child?.type === "simple_identifier")?.text
        if (!name) return
        facts.declarations.push(name)
        const annotations = node.namedChildren.find(child => child?.type === "modifiers")?.text ?? ""
        if (annotations.includes("@Composable") && /(Screen|Page|Route)$/.test(name)) {
          facts.screens.push({ name, platform: "android", kind: "composable", file: relPath, line: lineOf(node) })
        }
      } else if (node.type === "call_expression") {
        const callee = kotlinCallee(node)
        if (!callee) return
        const args = kotlinStringArgs(node)
        const screen = enclosingFunction(node)
        const line = lineOf(node)
        if (callee === "testTag" && args[0]) facts.elements.push({ platform: "android", testId: args[0].value, role: "other", screen, file: relPath, line })
        else if (callee === "composable" && args[0]) facts.routes.push({ path: args[0].value, platform: "android", file: relPath, line, dynamic: args[0].value.includes("{") })
        else if (callee === "navigate" && args[0]) facts.navEdges.push({ platform: "android", from: screen, to: args[0].value, file: relPath, line })
        else if (["Text", "Button", "TextButton", "OutlinedButton"].includes(callee) && args[0] && !args[0].name) {
          facts.elements.push({ platform: "android", label: args[0].value, role: callee === "Text" ? "text" : "button", screen, file: relPath, line })
        }
        const description = args.find(arg => arg.name === "contentDescription" || arg.name === "label" || arg.name === "placeholder")
        if (description) facts.elements.push({ platform: "android", label: description.value, role: description.name === "contentDescription" ? "button" : "input", screen, file: relPath, line })
      }
    })
  })
  return facts
}

/** Java: Activity/Fragment classes only; widgets come from layout XML. */
export async function extractJava(relPath: string, source: string): Promise<FileFacts> {
  const facts = emptyFacts()
  await withTree("java", source, root => {
    walk(root, node => {
      if (node.type === "import_declaration") facts.imports.push(node.text.replace(/^import\s+(static\s+)?|;$/g, ""))
      if (node.type !== "class_declaration") return
      const name = node.childForFieldName("name")?.text
      if (!name) return
      facts.declarations.push(name)
      const superclass = node.childForFieldName("superclass")?.text ?? ""
      if (/Activity\b/.test(superclass)) facts.screens.push({ name, platform: "android", kind: "activity", file: relPath, line: lineOf(node) })
      else if (/Fragment\b/.test(superclass)) facts.screens.push({ name, platform: "android", kind: "fragment", file: relPath, line: lineOf(node) })
    })
  })
  return facts
}
