import { z } from "zod"
import { ElementQuerySchema, ElementRef } from "./query"

export const Direction = z.enum(["up", "down", "left", "right"])
export type Direction = z.infer<typeof Direction>

/**
 * The closed action vocabulary, parameterised by how an element is named:
 * - ActionSpec uses ElementQuery (what test cases and the planner write)
 * - Action uses ElementRef (what a driver accepts: snapshot + element id)
 * Coordinates exist only as the explicit `tapPoint` escape hatch.
 */
export const MouseButton = z.enum(["left", "right", "middle"])
export type MouseButton = z.infer<typeof MouseButton>

export const TypingMode = z.enum(["slow", "normal", "fast", "email", "password", "search"])
export type TypingMode = z.infer<typeof TypingMode>

export const LoadState = z.enum(["load", "domcontentloaded", "networkidle"])
export type LoadState = z.infer<typeof LoadState>

export function actionSchemaFor<T extends z.ZodTypeAny>(target: T) {
  return z.discriminatedUnion("type", [
    z.object({
      type: z.literal("tap"),
      target,
      button: MouseButton.default("left").optional().describe("Mouse button (web); right opens context menus"),
    }),
    z.object({ type: z.literal("doubleTap"), target }),
    z.object({ type: z.literal("longPress"), target, durationMs: z.number().int().min(100).max(10_000).default(800) }),
    z.object({
      type: z.literal("typeText"),
      target,
      text: z.string(),
      clear: z.boolean().default(true),
      submit: z.boolean().default(false),
      human: z.boolean().default(false).optional().describe("Type character-by-character with human-like delays (web)"),
      typingMode: TypingMode.default("normal").optional(),
    }),
    z.object({ type: z.literal("clearText"), target }),
    z.object({ type: z.literal("selectOption"), target, option: z.string() }),
    z.object({ type: z.literal("hover"), target }),
    z.object({ type: z.literal("uploadFile"), target, files: z.array(z.string().min(1)).min(1).describe("Paths inside the configured uploads folder") }),
    z.object({ type: z.literal("handleNextDialog"), accept: z.boolean(), promptText: z.string().optional() }),
    /** Close a modal/popup layer via its close control (never "accept"), else Escape. Succeeds when nothing is open. */
    z.object({
      type: z.literal("dismissOverlay"),
      escape: z.boolean().default(true).describe("Press Escape when no close control is found"),
      force: z.boolean().default(false).optional().describe("Dismiss all visible overlays in one pass"),
    }),
    z.object({ type: z.literal("swipe"), direction: Direction, target: target.optional() }),
    z.object({ type: z.literal("scroll"), direction: Direction, target: target.optional(), amount: z.number().min(0.1).max(1).default(0.6) }),
    z.object({ type: z.literal("drag"), target, to: target }),
    z.object({
      type: z.literal("pressKey"),
      key: z.string().describe("Enter, Tab, Escape, Back, Home, or a printable key"),
      repeat: z.number().int().min(1).max(50).default(1).optional().describe("Times to press key in sequence"),
    }),
    z.object({ type: z.literal("back") }),
    z.object({ type: z.literal("goForward") }),
    z.object({ type: z.literal("reload") }),
    z.object({ type: z.literal("navigate"), url: z.string().describe("Absolute URL or path relative to the app base URL (web only)") }),
    z.object({ type: z.literal("openDeepLink"), url: z.string() }),
    z.object({ type: z.literal("launchApp"), reset: z.boolean().default(false) }),
    z.object({ type: z.literal("terminateApp") }),
    z.object({ type: z.literal("hideKeyboard") }),
    z.object({ type: z.literal("wait"), ms: z.number().int().min(0).max(60_000) }),
    z.object({
      type: z.literal("waitFor"),
      text: z.string().optional().describe("Visible text to wait for"),
      urlContains: z.string().optional().describe("Wait until the active URL contains this"),
      loadState: LoadState.optional(),
      target: target.optional().describe("Element to wait for (visible by default)"),
      state: z.enum(["attached", "detached", "visible", "hidden"]).default("visible").optional(),
      timeoutMs: z.number().int().min(100).max(120_000).default(10_000).optional(),
    }),
    z.object({ type: z.literal("tapPoint"), x: z.number(), y: z.number(), reason: z.string().min(3) }),
    z.object({
      type: z.literal("mockRoute"),
      urlPattern: z.string(),
      status: z.number().int().default(200).optional(),
      body: z.string().optional(),
      contentType: z.string().default("application/json").optional(),
      delayMs: z.number().int().default(0).optional(),
    }),
    z.object({ type: z.literal("unmockRoute"), urlPattern: z.string() }),
    z.object({ type: z.literal("switchTab"), tabIndex: z.number().int().optional(), urlPattern: z.string().optional() }),
    z.object({
      type: z.literal("openTab"),
      url: z.string().optional().describe("Optional URL to open in the new tab (absolute or relative to base)"),
    }),
    z.object({
      type: z.literal("closeTab"),
      tabIndex: z.number().int().optional().describe("Tab index to close; omit for active tab; -1 for last"),
    }),
    z.object({ type: z.literal("clearStorage"), origin: z.string().optional() }),
    z.object({
      type: z.literal("evaluateScript"),
      script: z.string().min(1).describe("JavaScript expression or statement to evaluate"),
      readOnly: z.boolean().default(true).optional().describe("Whether script is read-only inspection (default true) vs mutating (requires approval)"),
    }),
  ])
}

export const ActionSpec = actionSchemaFor(ElementQuerySchema)
export type ActionSpec = z.infer<typeof ActionSpec>

export const Action = actionSchemaFor(ElementRef)
export type Action = z.infer<typeof Action>

export type ActionType = Action["type"]
export const ACTION_TYPES = Action.options.map(option => option.shape.type.value) as ActionType[]

export const ActionFailureKind = z.enum([
  "stale_snapshot",
  "element_not_found",
  "element_disabled",
  "unsupported",
  "app_not_foreground",
  "timeout",
  "driver_error",
  "denied",
])
export type ActionFailureKind = z.infer<typeof ActionFailureKind>

export const ActionResult = z.object({
  ok: z.boolean(),
  detail: z.string().optional(),
  failure: z.object({ kind: ActionFailureKind, message: z.string() }).optional(),
  durationMs: z.number().optional(),
})
export type ActionResult = z.infer<typeof ActionResult>

export function ok(detail?: string): ActionResult {
  return { ok: true, detail }
}

export function fail(kind: ActionFailureKind, message: string): ActionResult {
  return { ok: false, failure: { kind, message } }
}

/** Does this action name an element that must exist in the snapshot? */
export function targetsOf(action: Action): ElementRef[] {
  const refs: ElementRef[] = []
  if ("target" in action && action.target) refs.push(action.target)
  if (action.type === "drag") refs.push(action.to)
  return refs
}
