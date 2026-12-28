import { createHash } from "node:crypto"
import { z } from "zod"
import { Platform } from "./platform"

export const Bounds = z.object({ x: z.number(), y: z.number(), width: z.number(), height: z.number() })
export type Bounds = z.infer<typeof Bounds>

/**
 * Normalized role vocabulary shared by every platform. Adapters map their native
 * classes (android.widget.Button, XCUIElementTypeButton, <button>) onto these.
 */
export const KNOWN_ROLES = [
  "document", "button", "link", "textbox", "searchbox", "checkbox", "radio", "switch", "slider",
  "combobox", "option", "tab", "tablist", "menuitem", "heading", "text", "img", "list", "listitem",
  "dialog", "alert", "navigation", "form", "table", "row", "cell", "progressbar", "scrollview",
  "webview", "canvas", "keyboard", "generic",
] as const

export interface UiNode {
  /** Stable only within one snapshot. */
  id: string
  role: string
  name?: string
  text?: string
  value?: string
  /** data-testid (web), resource-id (android), accessibilityIdentifier (ios). */
  testId?: string
  resourceId?: string
  nativeClass?: string
  href?: string
  placeholder?: string
  bounds?: Bounds
  enabled: boolean
  focused?: boolean
  /** Native form constraint where the platform exposes one. */
  required?: boolean
  checked?: boolean | "mixed"
  selected?: boolean
  expanded?: boolean
  clickable?: boolean
  /** The element itself scrolls (overflow or a native scroll view). */
  scrollable?: boolean
  children: UiNode[]
}

export const UiNodeSchema: z.ZodType<UiNode> = z.lazy(() =>
  z.object({
    id: z.string(),
    role: z.string(),
    name: z.string().optional(),
    text: z.string().optional(),
    value: z.string().optional(),
    testId: z.string().optional(),
    resourceId: z.string().optional(),
    nativeClass: z.string().optional(),
    href: z.string().optional(),
    placeholder: z.string().optional(),
    bounds: Bounds.optional(),
    enabled: z.boolean(),
    focused: z.boolean().optional(),
    required: z.boolean().optional(),
    checked: z.union([z.boolean(), z.literal("mixed")]).optional(),
    selected: z.boolean().optional(),
    expanded: z.boolean().optional(),
    clickable: z.boolean().optional(),
    scrollable: z.boolean().optional(),
    children: z.array(UiNodeSchema),
  }),
)

export const ArtifactRef = z.object({
  id: z.string(),
  kind: z.enum(["screenshot", "trace", "video", "log", "report", "other"]),
  path: z.string(),
  sha256: z.string().optional(),
})
export type ArtifactRef = z.infer<typeof ArtifactRef>

export const NetworkEvent = z.object({
  id: z.string().optional(),
  url: z.string(),
  method: z.string(),
  status: z.number().int().optional(),
  requestBody: z.string().optional(),
  responseBody: z.string().optional(),
  headers: z.record(z.string()).optional(),
  timingMs: z.number().optional(),
  error: z.string().optional(),
  isGraphQL: z.boolean().optional(),
  graphQLOperationName: z.string().optional(),
  graphQLVariables: z.record(z.any()).optional(),
  timestamp: z.string().optional(),
})
export type NetworkEvent = z.infer<typeof NetworkEvent>

export const WebSocketEvent = z.object({
  direction: z.enum(["sent", "received"]),
  payload: z.string(),
  timestamp: z.string(),
})
export type WebSocketEvent = z.infer<typeof WebSocketEvent>

export const Signals = z.object({
  consoleErrors: z.array(z.string()).default([]),
  networkErrors: z.array(z.string()).default([]),
  crashes: z.array(z.string()).default([]),
  anrs: z.array(z.string()).default([]),
  /** "confirm: Delete this item?" — every dialog the page raised */
  dialogs: z.array(z.string()).default([]),
  /** Saved downloads (file names) */
  downloads: z.array(z.string()).default([]),
  /** Navigations refused because they left the allowed hosts */
  blockedNavigations: z.array(z.string()).default([]),
  /** Network requests & responses correlated with actions */
  networkActivity: z.array(NetworkEvent).default([]),
  /** Real-time WebSocket messages (sent/received) */
  webSocketEvents: z.array(WebSocketEvent).default([]),
})
export type Signals = z.infer<typeof Signals>

export const AppState = z.object({
  appId: z.string(),
  foreground: z.boolean(),
  /** web: page URL, android: resumed activity, ios: bundle in foreground */
  location: z.string().optional(),
  title: z.string().optional(),
  /** Something only a person can clear, e.g. "device is locked". */
  blocker: z.string().optional(),
})
export type AppState = z.infer<typeof AppState>

export const Observation = z.object({
  snapshotId: z.string(),
  platform: Platform,
  capturedAt: z.string(),
  app: AppState,
  root: UiNodeSchema,
  signature: z.string(),
  nodeCount: z.number().int(),
  truncated: z.boolean().default(false),
  screenshot: ArtifactRef.optional(),
  signals: Signals,
})
export type Observation = z.infer<typeof Observation>

export function emptySignals(): Signals {
  return {
    consoleErrors: [],
    networkErrors: [],
    crashes: [],
    anrs: [],
    dialogs: [],
    downloads: [],
    blockedNavigations: [],
    networkActivity: [],
    webSocketEvents: [],
  }
}

export function flatten(root: UiNode): UiNode[] {
  const out: UiNode[] = []
  const walk = (node: UiNode) => {
    out.push(node)
    node.children.forEach(walk)
  }
  walk(root)
  return out
}

export function findNode(root: UiNode, id: string): UiNode | undefined {
  return flatten(root).find(node => node.id === id)
}

export function findAncestors(root: UiNode, targetId: string): UiNode[] {
  const path: UiNode[] = []
  function walk(current: UiNode): boolean {
    path.push(current)
    if (current.id === targetId) return true
    for (const child of current.children) {
      if (walk(child)) return true
    }
    path.pop()
    return false
  }
  walk(root)
  return path.slice(0, -1)
}

export function centerOf(bounds: Bounds): { x: number; y: number } {
  return { x: Math.round(bounds.x + bounds.width / 2), y: Math.round(bounds.y + bounds.height / 2) }
}

const INTERACTIVE = new Set([
  "button", "link", "textbox", "searchbox", "checkbox", "radio", "switch", "slider", "combobox",
  "option", "tab", "menuitem",
])

export function isInteractive(node: UiNode): boolean {
  return INTERACTIVE.has(node.role) || node.clickable === true
}

/** Text a person would read for this node: name first, then text, then value. */
export function labelOf(node: UiNode): string {
  return node.name || node.text || node.value || node.placeholder || ""
}

/** Where a link leads, resolved against the address of the page it was found on. */
export function linkDestination(node: UiNode | undefined, location: string): string | undefined {
  if (!node?.href) return undefined
  try {
    return new URL(node.href, location).toString()
  } catch {
    return undefined
  }
}

/**
 * Whether two addresses name the same page. Origin, path (without a trailing slash), query and
 * route are compared; an empty route is the page itself, so "http://host/#/" is "http://host/".
 */
export function sameLocation(a: string, b: string): boolean {
  const pageKey = (address: string): string | undefined => {
    try {
      const url = new URL(address)
      return `${url.origin}|${url.pathname.replace(/\/+$/, "")}|${url.search}|${url.hash.replace(/^#\/?/, "").replace(/\/+$/, "")}`
    } catch {
      return undefined
    }
  }
  const left = pageKey(a)
  return left !== undefined && left === pageKey(b)
}

/** One column of a table: its header cell and the cells beneath it, row by row. */
export interface TableColumn {
  header: UiNode
  cells: UiNode[]
}

/**
 * Every column of every table in the tree. Rows are matched to headers by their position within
 * the row, so no layout is needed. Rows sit one level below a table (row groups) or directly
 * under it; either way they are collected.
 */
export function tableColumns(root: UiNode): TableColumn[] {
  const columns: TableColumn[] = []
  const isCell = (node: UiNode): boolean => node.role === "cell" || node.role === "gridcell" || node.role === "columnheader"
  const visit = (node: UiNode): void => {
    if (node.role === "table" || node.role === "grid") {
      const rows: UiNode[] = []
      const collect = (within: UiNode): void => {
        for (const child of within.children) {
          if (child.role === "row") rows.push(child)
          else if (child.role !== "table" && child.role !== "grid") collect(child)
        }
      }
      collect(node)
      const headerRow = rows.find(row => row.children.some(child => child.role === "columnheader"))
      if (headerRow) {
        const headers = headerRow.children.filter(child => child.role === "columnheader")
        const bodyRows = rows.filter(row => row !== headerRow)
        columns.push(
          ...headers.map((header, index) => ({
            header,
            cells: bodyRows.map(row => row.children.filter(isCell)[index]).filter((cell): cell is UiNode => cell !== undefined),
          })),
        )
      }
      return
    }
    for (const child of node.children) visit(child)
  }
  visit(root)
  return columns
}

/** The sort direction a column header states, if any: an arrow glyph or the word. */
export function declaredSortOrder(header: UiNode): "asc" | "desc" | undefined {
  const text = labelOf(header)
  if (/[↑▲⬆⇧]|ascending|\basc\b/i.test(text)) return "asc"
  if (/[↓▼⬇⇩]|descending|\bdesc\b/i.test(text)) return "desc"
  return undefined
}

/**
 * Common ways an application may order text: by code point, ignoring case, and by locale with
 * digits compared as numbers.
 */
export const textOrderings: Array<(a: string, b: string) => number> = [
  (a, b) => (a < b ? -1 : a > b ? 1 : 0),
  (a, b) => {
    const lower = a.toLowerCase()
    const other = b.toLowerCase()
    return lower < other ? -1 : lower > other ? 1 : 0
  },
  (a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" }),
]

/** Whether the values are in the given order under at least one common text ordering. */
export function isTextSorted(values: string[], order: "asc" | "desc"): boolean {
  return textOrderings.some(compare => {
    for (let i = 1; i < values.length; i++) {
      const c = compare(values[i - 1]!, values[i]!)
      if (order === "asc" ? c > 0 : c < 0) return false
    }
    return true
  })
}

/** Whether a control leads to the page it sits on, so that nothing changing is the expected result. */
export function leadsToCurrentPage(node: UiNode | undefined, location: string | undefined): boolean {
  if (!location) return false
  const destination = linkDestination(node, location)
  return destination !== undefined && sameLocation(destination, location)
}

/**
 * Screen identity that survives data changes: built from the roles, test ids and
 * names of interactive nodes and headings, ignoring free text and values.
 */
export function screenTokens(root: UiNode): string[] {
  return flatten(root)
    .filter(node => isInteractive(node) || node.role === "heading" || node.role === "tab")
    .map(node => `${node.role}:${node.testId ?? node.name ?? ""}`.toLowerCase())
}

export function screenSignature(root: UiNode): string {
  const tokens = [...new Set(screenTokens(root))].sort()
  return createHash("sha256").update(tokens.join("|")).digest("hex").slice(0, 16)
}

/** Jaccard similarity of two screens' token sets, 0..1. */
export function screenSimilarity(a: UiNode, b: UiNode): number {
  const left = new Set(screenTokens(a))
  const right = new Set(screenTokens(b))
  if (left.size === 0 && right.size === 0) return 1
  let shared = 0
  for (const token of left) if (right.has(token)) shared++
  return shared / (left.size + right.size - shared)
}

/**
 * Compact, LLM-friendly rendering. Every line carries the element id the model must
 * echo back, so the model never invents selectors or coordinates.
 */
export function renderTree(root: UiNode, options: { maxLines?: number } = {}): string {
  const maxLines = options.maxLines ?? 400
  const lines: string[] = []
  const render = (node: UiNode, indent: number) => {
    if (lines.length >= maxLines) return
    const anonymous = node.role === "generic" && !labelOf(node) && !node.testId
    if (anonymous) {
      node.children.forEach(child => render(child, indent))
      return
    }
    const details: string[] = []
    if (node.testId) details.push(`testId=${JSON.stringify(node.testId)}`)
    if (node.text && node.text !== node.name) details.push(`text=${JSON.stringify(node.text.slice(0, 120))}`)
    if (node.value) details.push(`value=${JSON.stringify(node.value.slice(0, 80))}`)
    if (node.placeholder && node.placeholder !== node.name) details.push(`placeholder=${JSON.stringify(node.placeholder)}`)
    if (node.checked !== undefined) details.push(`checked=${node.checked}`)
    if (node.selected) details.push("selected")
    if (node.expanded !== undefined) details.push(`expanded=${node.expanded}`)
    if (!node.enabled) details.push("disabled")
    if (node.focused) details.push("focused")
    const name = node.name ? ` ${JSON.stringify(node.name.slice(0, 120))}` : ""
    lines.push(`${"  ".repeat(indent)}[${node.id}] ${node.role}${name}${details.length ? ` (${details.join(", ")})` : ""}`)
    node.children.forEach(child => render(child, indent + 1))
  }
  render(root, 0)
  if (lines.length >= maxLines) lines.push(`… truncated at ${maxLines} lines`)
  return lines.join("\n")
}

/** All human-readable text on screen, used by text assertions and blank-screen checks. */
export function visibleText(root: UiNode): string {
  return flatten(root)
    .filter(node => !node.bounds || (node.bounds.width > 0 && node.bounds.height > 0))
    .flatMap(node => [node.name, node.text, node.value])
    .filter((value): value is string => Boolean(value))
    .join("\n")
}

/** Elements the agent could act on by id. Zero means a canvas-drawn screen (games, some Flutter/Unity apps). */
export function actionableCount(root: UiNode): number {
  return flatten(root).filter(node => isInteractive(node) && node.enabled && node.bounds && node.bounds.width > 0).length
}

/** Width and height from a PNG header (screenshots are PNG on every platform). */
export function pngSize(png: Buffer): { width: number; height: number } {
  if (png.length < 24 || png.readUInt32BE(12) !== 0x49484452) throw new Error("not a PNG")
  return { width: png.readUInt32BE(16), height: png.readUInt32BE(20) }
}

/**
 * A screen the agent must read visually: nothing to act on by id, or one unlabelled
 * leaf (a GL/Surface/canvas view) covering most of the screen — e.g. a game with an
 * ad banner, where the only labelled elements belong to the ad.
 */
export function isCanvasScreen(root: UiNode, minShare = 0.4): boolean {
  if (actionableCount(root) === 0) return true
  const nodes = flatten(root).filter(node => node.bounds && node.bounds.width > 0 && node.bounds.height > 0)
  const screen = nodes.reduce((area, node) => Math.max(area, node.bounds!.width * node.bounds!.height), 0)
  if (!screen) return false
  return nodes.some(node =>
    (node.role === "canvas" || (node.role === "generic" && node.children.length === 0 && !labelOf(node) && !node.testId && !node.clickable)) &&
    (node.bounds!.width * node.bounds!.height) / screen >= minShare)
}

/** Parses numeric currency or number strings (e.g. "$1,299.99" -> 1299.99). */
export function parseNumericValue(text: string): number | null {
  const cleaned = text.replace(/[^0-9.-]/g, "")
  const val = parseFloat(cleaned)
  return isNaN(val) ? null : val
}

/** Checks if a sequence of values is sorted strictly monotonically. */
export function isSortedNumerically(values: number[], order: "asc" | "desc"): boolean {
  for (let i = 0; i < values.length - 1; i++) {
    const cur = values[i]!
    const next = values[i + 1]!
    if (order === "asc" && cur > next) return false
    if (order === "desc" && cur < next) return false
  }
  return true
}
