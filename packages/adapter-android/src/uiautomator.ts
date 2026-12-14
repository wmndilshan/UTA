import { XMLParser } from "fast-xml-parser"
import type { Bounds, UiNode } from "@uta/core"

interface RawNode {
  "@_class"?: string
  "@_text"?: string
  "@_resource-id"?: string
  "@_content-desc"?: string
  "@_package"?: string
  "@_checkable"?: string
  "@_checked"?: string
  "@_clickable"?: string
  "@_long-clickable"?: string
  "@_enabled"?: string
  "@_focused"?: string
  "@_scrollable"?: string
  "@_selected"?: string
  "@_password"?: string
  "@_bounds"?: string
  node?: RawNode | RawNode[]
}

const ROLE_BY_CLASS: [RegExp, string][] = [
  [/(EditText|AutoCompleteTextView|SearchView\$SearchAutoComplete)$/, "textbox"],
  [/(CheckBox|CheckedTextView)$/, "checkbox"],
  [/RadioButton$/, "radio"],
  [/(Switch|SwitchCompat|ToggleButton|SwitchMaterial)$/, "switch"],
  [/(SeekBar|RatingBar)$/, "slider"],
  [/Spinner$/, "combobox"],
  [/(ImageButton|Button|FloatingActionButton|MaterialButton)$/, "button"],
  [/ProgressBar$/, "progressbar"],
  [/(TabLayout|TabWidget)$/, "tablist"],
  [/(ScrollView|RecyclerView|ListView|GridView|ViewPager)$/, "scrollview"],
  [/WebView$/, "webview"],
  [/ImageView$/, "img"],
  [/TextView$/, "text"],
]

export function parseBounds(value: string | undefined): Bounds | undefined {
  const match = value?.match(/\[(-?\d+),(-?\d+)\]\[(-?\d+),(-?\d+)\]/)
  if (!match) return undefined
  const [x1, y1, x2, y2] = match.slice(1).map(Number) as [number, number, number, number]
  return { x: x1, y: y1, width: x2 - x1, height: y2 - y1 }
}

export function roleForClass(className: string, clickable: boolean): string {
  for (const [pattern, role] of ROLE_BY_CLASS) if (pattern.test(className)) {
    if ((role === "text" || role === "img") && clickable) return "button"
    return role
  }
  return clickable ? "button" : "generic"
}

export interface ParsedHierarchy {
  root: UiNode
  nodeCount: number
  packages: string[]
}

/** Strips the trailing "UI hierchary dumped to: /dev/tty" banner that some builds append. */
export function extractXml(dump: string): string {
  const start = dump.indexOf("<?xml")
  const end = dump.lastIndexOf("</hierarchy>")
  if (start < 0 || end < 0) throw new Error(`uiautomator dump did not return a hierarchy: ${dump.slice(0, 200)}`)
  return dump.slice(start, end + "</hierarchy>".length)
}

/** Maps a `uiautomator dump` hierarchy onto the normalized UiNode tree. */
export function parseUiAutomatorDump(dump: string): ParsedHierarchy {
  // htmlEntities: labels carry numeric references (&#128557; emoji) that must be decoded too.
  const parser = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: "@_", htmlEntities: true, isArray: name => name === "node" })
  const doc = parser.parse(extractXml(dump)) as { hierarchy?: { node?: RawNode[] } }
  let counter = 0
  // Screen area from the top-level windows, to recognise canvas views (games, GL/Surface views).
  const topBounds = (doc.hierarchy?.node ?? []).map(raw => parseBounds(raw["@_bounds"])).filter((bounds): bounds is Bounds => Boolean(bounds))
  const screenArea = topBounds.reduce((area, bounds) => Math.max(area, bounds.width * bounds.height), 0)
  let nodeCount = 0
  const packages = new Set<string>()

  const convert = (raw: RawNode): UiNode | null => {
    const bounds = parseBounds(raw["@_bounds"])
    const childrenRaw = raw.node ? (Array.isArray(raw.node) ? raw.node : [raw.node]) : []
    const children = childrenRaw.map(convert).filter((node): node is UiNode => node !== null)
    if (bounds && bounds.width <= 0 && bounds.height <= 0 && children.length === 0) return null

    const className = raw["@_class"] ?? ""
    const clickable = raw["@_clickable"] === "true" || raw["@_long-clickable"] === "true"
    const text = raw["@_text"]?.trim() || undefined
    const desc = raw["@_content-desc"]?.trim() || undefined
    const resourceId = raw["@_resource-id"] || undefined
    let role = roleForClass(className, clickable)
    if (raw["@_checkable"] === "true" && role === "generic") role = "checkbox"
    if (raw["@_package"]) packages.add(raw["@_package"])

    const isUseful = role !== "generic" || clickable || text || desc || resourceId || raw["@_scrollable"] === "true"
    // An unlabelled leaf covering a large part of the screen is a drawing surface: keep it as "canvas".
    const isCanvas = !isUseful && children.length === 0 && bounds && screenArea > 0 && (bounds.width * bounds.height) / screenArea >= 0.25
    if (isCanvas) role = "canvas"
    if (!isUseful && !isCanvas && children.length === 0) return null
    // Collapse anonymous single-child wrappers to keep the tree shallow.
    // Inherit clickable from the wrapper — Android Preference rows are often a clickable
    // container around a non-clickable title TextView (TECNO Settings, etc.).
    if (!isUseful && !isCanvas && children.length === 1) {
      const child = children[0]!
      if (clickable && !child.clickable) child.clickable = true
      if (clickable && child.role === "text") child.role = "button"
      return child
    }
    // Multi-child clickable rows (icon + title + summary): expose the title as tappable.
    if (clickable && children.length > 1) {
      for (const child of children) {
        const isTitle = child.testId === "android:id/title" || child.resourceId === "android:id/title" || child.role === "text" || child.role === "button"
        if (isTitle && (child.name || child.text) && !child.clickable) {
          child.clickable = true
          if (child.role === "text") child.role = "button"
        }
      }
    }
    // Preference titles are frequently non-clickable leaves; treat titled preference text as actionable.
    if (!clickable && (resourceId === "android:id/title" || resourceId?.endsWith(":id/title")) && (text || desc)) {
      role = "button"
    }

    nodeCount++
    const node: UiNode = { id: `a${++counter}`, role, enabled: raw["@_enabled"] !== "false", children, nativeClass: className }
    if (!clickable && (resourceId === "android:id/title" || resourceId?.endsWith(":id/title")) && (text || desc)) {
      node.clickable = true
    }
    if (role === "textbox") {
      if (desc) node.name = desc
      if (text) node.value = raw["@_password"] === "true" ? "••••" : text
    } else {
      const name = desc ?? text
      if (name) node.name = name
      if (desc && text && desc !== text) node.text = text
    }
    if (resourceId) {
      node.resourceId = resourceId
      node.testId = resourceId
    }
    if (bounds) node.bounds = bounds
    if (clickable) node.clickable = true
    if (raw["@_focused"] === "true") node.focused = true
    if (raw["@_selected"] === "true") node.selected = true
    if (raw["@_checkable"] === "true") node.checked = raw["@_checked"] === "true"
    if (raw["@_scrollable"] === "true" && role === "generic") node.role = "scrollview"
    return node
  }

  const tops = (doc.hierarchy?.node ?? []).map(convert).filter((node): node is UiNode => node !== null)
  const root: UiNode = { id: "a0", role: "document", enabled: true, children: tops }
  return { root, nodeCount, packages: [...packages] }
}
