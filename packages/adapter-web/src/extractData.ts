import type { Frame, Page } from "playwright"

export const MAX_EXTRACT_ITEMS = 200
export const MAX_FIELD_CHARS = 2000

export const DIALOG_SELECTOR =
  "dialog[open], [role='dialog'], [role='alertdialog'], [aria-modal='true'], .modal.show, .modal.open, .modal[style*='display: block']"

export type ExtractFieldSpec =
  | string
  | { selector?: string; attr?: string; all?: boolean }

export interface ExtractDataRequest {
  itemSelector?: string
  fields?: Record<string, ExtractFieldSpec>
  rootSelector?: string
  inDialog?: boolean
  limit?: number
}

export type ExtractDataResult =
  | { ok: true; url: string; count: number; totalMatched: number; records: Record<string, unknown>[] }
  | { ok: false; error: string }

/**
 * Structured CSS extraction (ported from browser-agent extractDataTool).
 * Prefer this over dumping the full accessibility tree into an LLM.
 */
export async function extractDataFromPage(page: Page, request: ExtractDataRequest): Promise<ExtractDataResult> {
  try {
    const frame: Frame = page.mainFrame()
    const limit = Math.min(Math.max(1, request.limit ?? 50), MAX_EXTRACT_ITEMS)
    const result = await frame.evaluate(
      ({ itemSelector, fields, rootSelector, inDialog, limit, dialogSelector, maxChars }) => {
        const clean = (value: string | null | undefined) => (value ?? "").replace(/\s+/g, " ").trim().slice(0, maxChars)

        const isShown = (el: Element) => {
          const rect = el.getBoundingClientRect()
          const style = getComputedStyle(el)
          return rect.width > 0 && rect.height > 0 && style.visibility !== "hidden" && style.display !== "none"
        }

        let root: ParentNode = document
        if (inDialog) {
          const dialogs = Array.from(document.querySelectorAll(dialogSelector)).filter(isShown)
          const top = dialogs[dialogs.length - 1]
          if (!top) return { error: "No open dialog found" as const }
          root = top
        } else if (rootSelector) {
          const found = document.querySelector(rootSelector)
          if (!found) return { error: `rootSelector matched nothing: ${rootSelector}` as const }
          root = found
        }

        const readField = (item: Element, spec: string | { selector?: string; attr?: string; all?: boolean }) => {
          const config = typeof spec === "string" ? { selector: spec } : spec
          const targets = config.selector ? Array.from(item.querySelectorAll(config.selector)) : [item]
          const read = (el: Element) =>
            clean(
              config.attr
                ? config.attr === "href" || config.attr === "src"
                  ? (el as HTMLAnchorElement & HTMLImageElement)[config.attr as "href" | "src"] || el.getAttribute(config.attr)
                  : el.getAttribute(config.attr)
                : (el as HTMLElement).innerText ?? el.textContent,
            )
          if (config.all) return targets.map(read).filter(Boolean)
          return targets[0] ? read(targets[0]) : ""
        }

        const items: Element[] = itemSelector
          ? Array.from(root.querySelectorAll(itemSelector)).slice(0, limit)
          : [root instanceof Element ? root : document.body]

        const records = items.map(item => {
          if (!fields || Object.keys(fields).length === 0) return { text: clean((item as HTMLElement).innerText) }
          return Object.fromEntries(Object.entries(fields).map(([name, spec]) => [name, readField(item, spec)]))
        })
        return {
          count: records.length,
          totalMatched: itemSelector ? root.querySelectorAll(itemSelector).length : 1,
          records,
        }
      },
      {
        itemSelector: request.itemSelector,
        fields: request.fields,
        rootSelector: request.rootSelector,
        inDialog: request.inDialog ?? false,
        limit,
        dialogSelector: DIALOG_SELECTOR,
        maxChars: MAX_FIELD_CHARS,
      },
    )

    if ("error" in result) return { ok: false, error: result.error ?? "extract_data failed" }
    return { ok: true, url: page.url(), ...result }
  } catch (error) {
    return { ok: false, error: String(error) }
  }
}
