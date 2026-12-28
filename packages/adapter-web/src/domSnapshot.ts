import type { Frame, Page } from "playwright"
import type { UiNode } from "@uta/core"

export const ID_ATTRIBUTE = "data-uta-id"

export interface DomSnapshotOptions {
  maxDepth: number
  maxNodes: number
  /** Prefix for element ids, so ids from different frames never collide ("f1" → "f1e3"). */
  idPrefix?: string
}

export interface DomSnapshot {
  root: UiNode | null
  nodeCount: number
  truncated: boolean
}

/**
 * In-page walk that produces the normalized UiNode tree. Role and name rules are
 * lifted from browser-agent `buildAccessibilityTree`; additions for testing:
 * every emitted element is stamped with data-uta-id so the driver can act on
 * exactly the element the snapshot showed, plus test ids, bounds and leaf text.
 */
export async function captureDomSnapshot(target: Page | Frame, options: DomSnapshotOptions): Promise<DomSnapshot> {
  // Serialized by hand: tsx/esbuild wraps named functions in __name(), which does not exist in the page.
  const args = JSON.stringify({ ...options, idAttribute: ID_ATTRIBUTE })
  return target.evaluate(`(() => { const __name = (fn) => fn; return (${walkPage.toString()})(${args}) })()`) as Promise<DomSnapshot>
}

function walkPage({ maxDepth, maxNodes, idAttribute, idPrefix = "" }: DomSnapshotOptions & { idAttribute: string }): DomSnapshot {
  let nodeCount = 0
  let truncated = false
  let counter = 0

  // Clear stamps from the previous snapshot, including inside open shadow roots.
  const clear = (scope: Document | ShadowRoot) => scope.querySelectorAll("*").forEach(element => {
    element.removeAttribute(idAttribute)
    if (element.shadowRoot) clear(element.shadowRoot)
  })
  clear(document)

  const hidden = (element: Element): boolean => {
    const html = element as HTMLElement
    const style = window.getComputedStyle(element)
    return Boolean(
      html.hidden ||
      element.getAttribute("aria-hidden") === "true" ||
      style.display === "none" ||
      style.visibility === "hidden" ||
      style.visibility === "collapse",
    )
  }

  const text = (element: Element | null): string =>
    ((element as HTMLElement | null)?.innerText?.trim() || element?.textContent?.trim() || "").replace(/\s+/g, " ")

  const ownText = (element: Element): string =>
    Array.from(element.childNodes)
      .filter(child => child.nodeType === Node.TEXT_NODE)
      .map(child => child.textContent ?? "")
      .join(" ")
      .replace(/\s+/g, " ")
      .trim()

  const getRole = (element: Element): string => {
    const explicit = element.getAttribute("role")?.trim()
    if (explicit) return explicit.split(/\s+/)[0]!
    const tag = element.tagName.toLowerCase()
    if (tag === "input") {
      const inputType = (element as HTMLInputElement).type?.toLowerCase() || "text"
      const inputRoles: Record<string, string> = {
        checkbox: "checkbox", radio: "radio", range: "slider", number: "spinbutton", search: "searchbox",
        submit: "button", reset: "button", button: "button", image: "button",
      }
      return inputRoles[inputType] || "textbox"
    }
    const roles: Record<string, string> = {
      a: "link", article: "article", aside: "complementary", button: "button", dialog: "dialog",
      footer: "contentinfo", form: "form", h1: "heading", h2: "heading", h3: "heading", h4: "heading",
      h5: "heading", h6: "heading", header: "banner", img: "img", li: "listitem", main: "main",
      nav: "navigation", ol: "list", option: "option", progress: "progressbar", select: "combobox",
      table: "table", td: "cell", textarea: "textbox", th: "columnheader", tr: "row", ul: "list",
      p: "text", span: "text", label: "text", strong: "text", em: "text", small: "text",
      iframe: "webview", frame: "webview", canvas: "canvas",
    }
    if ((element as HTMLElement).isContentEditable) return "textbox"
    if (tag === "a" && !(element as HTMLAnchorElement).href) return "generic"
    return roles[tag] || (tag === "body" || tag === "html" ? "document" : "generic")
  }

  const getName = (element: Element, role: string): string => {
    const ariaLabel = element.getAttribute("aria-label")?.trim()
    if (ariaLabel) return ariaLabel
    const labelledBy = element.getAttribute("aria-labelledby")
    if (labelledBy) {
      const labelled = labelledBy.split(/\s+/).map(id => text(document.getElementById(id))).filter(Boolean).join(" ")
      if (labelled) return labelled.slice(0, 160)
    }
    const id = element.getAttribute("id")
    if (id) {
      const label = document.querySelector(`label[for="${CSS.escape(id)}"]`)
      if (label && text(label)) return text(label).slice(0, 160)
    }
    if (["textbox", "searchbox", "combobox", "checkbox", "radio", "slider", "spinbutton"].includes(role)) {
      const parentLabel = element.closest("label")
      if (parentLabel && text(parentLabel)) return text(parentLabel).slice(0, 160)
    }
    const alt = element.getAttribute("alt")?.trim()
    if (alt) return alt.slice(0, 160)
    const title = element.getAttribute("title")?.trim()
    if (title) return title.slice(0, 160)
    const placeholder = element.getAttribute("placeholder")?.trim()
    if (placeholder && ["textbox", "searchbox", "combobox"].includes(role)) return placeholder
    if (role === "button" && element instanceof HTMLInputElement) return element.value
    if (["button", "link", "heading", "option", "tab", "menuitem", "cell", "columnheader"].includes(role)) {
      return text(element).slice(0, 160)
    }
    return ""
  }

  type Node0 = {
    id: string; role: string; name?: string; text?: string; value?: string; testId?: string
    nativeClass?: string; href?: string; placeholder?: string
    bounds?: { x: number; y: number; width: number; height: number }
    enabled: boolean; focused?: boolean; required?: boolean; checked?: boolean | "mixed"; selected?: boolean
    expanded?: boolean; clickable?: boolean; scrollable?: boolean; children: Node0[]
  }

  const walk = (element: Element, depth: number): Node0 | null => {
    if (hidden(element)) return null
    if (depth > maxDepth || nodeCount >= maxNodes) {
      truncated = true
      return null
    }
    const tag = element.tagName.toLowerCase()
    if (["script", "style", "noscript", "template", "svg", "head", "meta", "link"].includes(tag)) return null

    const html = element as HTMLElement
    const input = element as HTMLInputElement
    const role = getRole(element)
    const name = getName(element, role)
    // Open shadow roots render before slotted light-DOM children; Playwright CSS locators pierce them.
    const childElements = [...(element.shadowRoot ? Array.from(element.shadowRoot.children) : []), ...Array.from(element.children)]
    const children = childElements
      .map(child => walk(child, depth + 1))
      .filter((child): child is Node0 => child !== null)

    const leafText = ownText(element).slice(0, 240)
    const testId = element.getAttribute("data-testid") || element.getAttribute("data-test-id") ||
      element.getAttribute("data-test") || element.getAttribute("data-cy") || undefined
    const rect = element.getBoundingClientRect()
    const zeroSize = rect.width === 0 && rect.height === 0
    // cursor inherits: a card with cursor:pointer makes every text inside it compute as pointer.
    // Only an element that sets it itself (its parent's cursor differs) is a control for that reason.
    const cursor = window.getComputedStyle(element).cursor
    const parentCursor = element.parentElement ? window.getComputedStyle(element.parentElement).cursor : ""
    const pointerHere = cursor === "pointer" && parentCursor !== "pointer"
    const clickable = ["button", "link", "checkbox", "radio", "tab", "menuitem", "option", "switch"].includes(role) ||
      html.onclick !== null || element.hasAttribute("onclick") || pointerHere

    const isUseful = role !== "generic" || Boolean(name) || Boolean(leafText) || Boolean(testId) || children.length > 0 || html.isContentEditable
    if (!isUseful || (zeroSize && children.length === 0 && role !== "document")) return null
    // Text-only spans that merely repeat their parent's name add noise.
    if (role === "text" && !leafText && !name && children.length === 0) return null

    nodeCount++
    const id = `${idPrefix}e${++counter}`
    element.setAttribute(idAttribute, id)
    const node: Node0 = { id, role, enabled: !(input.disabled || element.getAttribute("aria-disabled") === "true"), children }
    if (name) node.name = name
    if (leafText && leafText !== name) node.text = leafText
    if (testId) node.testId = testId
    node.nativeClass = tag === "input" ? `${tag}:${input.type || "text"}` : tag
    if ("value" in input && typeof input.value === "string" && input.value && !["button", "submit", "reset"].includes(input.type)) {
      node.value = input.type === "password" ? "••••" : input.value
    }
    if (input.placeholder) node.placeholder = input.placeholder
    if ("required" in input && typeof input.required === "boolean") node.required = input.required
    if (element instanceof HTMLAnchorElement && element.href) node.href = element.href
    if (!zeroSize) node.bounds = { x: Math.round(rect.x), y: Math.round(rect.y), width: Math.round(rect.width), height: Math.round(rect.height) }
    if (document.activeElement === element && role !== "document") node.focused = true
    if (input.checked || element.getAttribute("aria-checked") === "true") node.checked = true
    else if (["checkbox", "radio", "switch"].includes(role)) node.checked = false
    if (input.indeterminate || element.getAttribute("aria-checked") === "mixed") node.checked = "mixed"
    if ((element as HTMLOptionElement).selected || element.getAttribute("aria-selected") === "true") node.selected = true
    if (element.getAttribute("aria-expanded") === "true") node.expanded = true
    if (element.getAttribute("aria-expanded") === "false") node.expanded = false
    if (clickable) node.clickable = true
    const boxStyle = window.getComputedStyle(element)
    const scrollsY = (boxStyle.overflowY === "auto" || boxStyle.overflowY === "scroll" || boxStyle.overflowY === "overlay") && html.scrollHeight > html.clientHeight + 2
    const scrollsX = (boxStyle.overflowX === "auto" || boxStyle.overflowX === "scroll" || boxStyle.overflowX === "overlay") && html.scrollWidth > html.clientWidth + 2
    if (scrollsY || scrollsX) node.scrollable = true
    return node
  }

  const root = walk(document.body, 0) as UiNode | null
  return { root, nodeCount, truncated }
}
