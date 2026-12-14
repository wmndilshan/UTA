import type { UiNode } from "@uta/core"

/** One element as printed by `idb ui describe-all --json`. */
export interface IdbElement {
  type?: string
  role?: string
  AXLabel?: string | null
  AXValue?: string | null
  AXUniqueId?: string | null
  title?: string | null
  enabled?: boolean
  frame?: { x: number; y: number; width: number; height: number }
  children?: IdbElement[]
}

const ROLE_BY_TYPE: Record<string, string> = {
  Button: "button", Link: "link", TextField: "textbox", SecureTextField: "textbox", SearchField: "searchbox",
  TextView: "textbox", StaticText: "text", Image: "img", Switch: "switch", Toggle: "switch", Slider: "slider",
  Cell: "listitem", Table: "list", CollectionView: "list", ScrollView: "scrollview", NavigationBar: "navigation",
  TabBar: "tablist", Tab: "tab", Alert: "alert", Sheet: "dialog", Heading: "heading", PickerWheel: "combobox",
  SegmentedControl: "tablist", WebView: "webview", Keyboard: "keyboard", Application: "document", Window: "generic",
  Other: "generic", Group: "generic",
}

export function roleForIdbType(type: string | undefined): string {
  return ROLE_BY_TYPE[type ?? "Other"] ?? "generic"
}

/**
 * Maps describe-all output (flat list, or nested with `children`) onto UiNode.
 * Kept here so the real idb driver only has to add process plumbing.
 */
export function mapDescribeAll(elements: IdbElement[]): { root: UiNode; nodeCount: number } {
  let counter = 0
  const convert = (element: IdbElement): UiNode => {
    const role = roleForIdbType(element.type)
    const node: UiNode = {
      id: `i${++counter}`,
      role,
      enabled: element.enabled !== false,
      nativeClass: element.type,
      children: (element.children ?? []).map(convert),
    }
    const label = element.AXLabel ?? element.title ?? undefined
    if (label) node.name = label
    if (element.AXValue) node[role === "textbox" ? "value" : "text"] = element.AXValue
    if (element.AXUniqueId) node.testId = element.AXUniqueId
    if (element.frame) node.bounds = { ...element.frame }
    if (role === "switch") node.checked = element.AXValue === "1"
    if (["button", "link", "tab", "listitem", "switch"].includes(role)) node.clickable = true
    return node
  }
  const children = elements.map(convert)
  return { root: { id: "i0", role: "document", enabled: true, children }, nodeCount: counter }
}
