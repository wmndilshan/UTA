import { emptyFacts, type FileFacts } from "../model"
import { lineOf, literalString, walk, withTree, type SyntaxNode } from "../treeSitter"

function swiftCallee(call: SyntaxNode): string | undefined {
  const head = call.namedChild(0)
  if (!head) return undefined
  if (head.type === "simple_identifier") return head.text
  if (head.type === "navigation_expression") return head.childForFieldName("suffix")?.childForFieldName("suffix")?.text
  return undefined
}

function firstStringArg(call: SyntaxNode): string | undefined {
  const suffix = call.namedChildren.find(child => child?.type === "call_suffix")
  const args = suffix?.namedChildren.find(child => child?.type === "value_arguments")
  const first = args?.namedChildren.find(child => child?.type === "value_argument")
  return literalString(first?.childForFieldName("value") ?? first?.namedChild(0))
}

function enclosingType(node: SyntaxNode): string | undefined {
  for (let current = node.parent; current; current = current.parent) {
    if (current.type === "class_declaration") return current.childForFieldName("name")?.text
  }
  return undefined
}

/** SwiftUI/UIKit: View structs and view controllers, accessibility identifiers, labels, NavigationLinks. */
export async function extractSwift(relPath: string, source: string): Promise<FileFacts> {
  const facts = emptyFacts()
  await withTree("swift", source, root => {
    walk(root, node => {
      if (node.type === "import_declaration") facts.imports.push(node.text.replace(/^import\s+/, ""))
      else if (node.type === "class_declaration") {
        const name = node.childForFieldName("name")?.text
        if (!name) return
        facts.declarations.push(name)
        const inherits = node.namedChildren.filter(child => child?.type === "inheritance_specifier").map(child => child!.text)
        if (inherits.includes("View") || inherits.some(type => /ViewController$/.test(type))) {
          facts.screens.push({ name, platform: "ios", kind: "view", file: relPath, line: lineOf(node) })
        }
      } else if (node.type === "call_expression") {
        const callee = swiftCallee(node)
        const value = firstStringArg(node)
        if (!callee || value === undefined) return
        const screen = enclosingType(node)
        const line = lineOf(node)
        if (callee === "accessibilityIdentifier") facts.elements.push({ platform: "ios", testId: value, role: "other", screen, file: relPath, line })
        else if (callee === "accessibilityLabel") facts.elements.push({ platform: "ios", label: value, role: "other", screen, file: relPath, line })
        else if (["Text", "Button", "Label", "Toggle", "TextField", "SecureField", "NavigationLink"].includes(callee)) {
          const role = callee === "Text" || callee === "Label" ? "text" : callee === "Toggle" ? "toggle" : callee.endsWith("Field") ? "input" : callee === "NavigationLink" ? "link" : "button"
          facts.elements.push({ platform: "ios", label: value, role, screen, file: relPath, line })
        }
      }
    })
  })
  return facts
}
