import { createRequire } from "node:module"
import { Language, Parser, type Node, type Tree } from "web-tree-sitter"

export type GrammarName = "tsx" | "typescript" | "javascript" | "kotlin" | "java" | "swift" | "dart"
export type { Node as SyntaxNode }

const require = createRequire(import.meta.url)
const languages = new Map<GrammarName, Promise<Language>>()
let init: Promise<void> | undefined

/**
 * The prebuilt Swift grammar crashes V8's optimising wasm compiler on Node 24
 * (Zone OOM). Running with `node --liftoff-only` avoids it; without the flag Swift
 * files are skipped and reported instead of taking the process down.
 */
export function grammarAvailable(name: GrammarName): boolean {
  if (name !== "swift") return true
  return process.execArgv.includes("--liftoff-only") || (process.env.NODE_OPTIONS ?? "").includes("--liftoff-only")
}

async function language(name: GrammarName): Promise<Language> {
  init ??= Parser.init()
  await init
  let pending = languages.get(name)
  if (!pending) {
    pending = Language.load(require.resolve(`tree-sitter-wasms/out/tree-sitter-${name}.wasm`))
    languages.set(name, pending)
  }
  return pending
}

/** Parses, hands the tree to `use`, then frees the wasm memory. */
export async function withTree<T>(name: GrammarName, source: string, use: (root: Node) => T): Promise<T> {
  const grammar = await language(name)
  const parser = new Parser()
  parser.setLanguage(grammar)
  let tree: Tree | null = null
  try {
    tree = parser.parse(source)
    if (!tree) throw new Error(`tree-sitter returned no tree for ${name}`)
    return use(tree.rootNode)
  } finally {
    tree?.delete()
    parser.delete()
  }
}

export function walk(root: Node, visit: (node: Node) => void): void {
  const cursor = root.walk()
  let descending = true
  for (;;) {
    if (descending) {
      visit(cursor.currentNode)
      if (cursor.gotoFirstChild()) continue
    }
    if (cursor.gotoNextSibling()) {
      descending = true
      continue
    }
    if (!cursor.gotoParent()) break
    descending = false
  }
  cursor.delete()
}

/** Literal value of a string node without interpolation, else undefined. */
export function literalString(node: Node | null | undefined): string | undefined {
  if (!node) return undefined
  switch (node.type) {
    case "string": // tsx/typescript/javascript/java string_literal
    case "string_literal":
    case "line_string_literal": {
      const parts = node.namedChildren.filter((child): child is Node => child !== null)
      if (parts.some(part => /interpolat|substitution|template/.test(part.type))) return undefined
      if (parts.length === 0) return node.text.replace(/^["'`]|["'`]$/g, "")
      return parts.map(part => part.text).join("")
    }
    case "template_string": {
      if (node.namedChildren.some(child => child?.type === "template_substitution")) return undefined
      return node.text.slice(1, -1)
    }
    default:
      return undefined
  }
}

export function lineOf(node: Node): number {
  return node.startPosition.row + 1
}
