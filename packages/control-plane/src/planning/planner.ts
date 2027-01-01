import { z } from "zod"
import {
  actionSchemaFor,
  describeQuery,
  findNode,
  renderTree,
  queryAll,
  resolveQuery,
  type Action,
  type ActionSpec,
  type ElementQuery,
  type IRStep,
  type GroundedScreenshot,
  type Observation,
  type UiNode,
} from "@uta/core"
import { completeJson, type LlmUsage, type ModelSpec } from "@uta/llm"

export type Resolution =
  | { ok: true; action: Action; element?: UiNode }
  | { ok: false; reason: "not_found" | "ambiguous"; detail: string }

/** ActionSpec (queries) → Action (snapshot refs), against one fresh observation. */
export function resolveSpec(spec: ActionSpec, observation: Observation): Resolution {
  const resolved: Record<string, unknown> = { ...spec }
  let element: UiNode | undefined
  for (const key of ["target", "to"] as const) {
    const query = (spec as Record<string, unknown>)[key] as ElementQuery | undefined
    if (!query) continue
    const match = resolveQuery(observation.root, query)
    if (!match.ok) {
      const names = match.candidates.slice(0, 5).map(node => `[${node.id}] ${node.role} "${node.name ?? node.text ?? ""}"`).join(", ")
      return { ok: false, reason: match.reason, detail: `${match.reason === "ambiguous" ? `${match.candidates.length} elements match` : "nothing matches"} ${describeQuery(query)}${names ? `: ${names}` : ""}` }
    }
    resolved[key] = { snapshotId: observation.snapshotId, elementId: match.node.id }
    if (key === "target") element = match.node
  }
  return { ok: true, action: resolved as Action, element }
}

/** The most durable way to find this node again: test id, then role + name, then text. */
export function stableQuery(node: UiNode): ElementQuery | undefined {
  if (node.testId) return { testId: node.testId }
  if (node.name) return { role: node.role, name: node.name }
  if (node.text) return { text: node.text }
  return undefined
}

/** Like `stableQuery`, but always names this one node: adds its position when others match too. */
export function uniqueQuery(root: UiNode, node: UiNode): ElementQuery {
  const query = stableQuery(node) ?? { role: node.role }
  const match = resolveQuery(root, query)
  if (match.ok && match.node.id === node.id) return query
  const index = queryAll(root, query).findIndex(candidate => candidate.id === node.id)
  return index >= 0 ? { ...query, index } : query
}

/** Rewrites a resolved Action back into a reusable ActionSpec (for skills and recorded cases). */
export function toSpec(action: Action, observation: Observation): ActionSpec | undefined {
  const spec: Record<string, unknown> = { ...action }
  for (const key of ["target", "to"] as const) {
    const ref = (action as Record<string, unknown>)[key] as { elementId: string } | undefined
    if (!ref) continue
    const node = findNode(observation.root, ref.elementId)
    const query = node && stableQuery(node)
    if (!query) return undefined
    spec[key] = query
  }
  return spec as ActionSpec
}

const ModelAction = actionSchemaFor(z.object({ elementId: z.string() }))
// One object rather than a union, so a malformed reply gets field-level errors
// ("action.target: Required") that the model can fix on its retry.
const PlannerReply = z.object({
  action: ModelAction.optional(),
  cannot: z.string().optional(),
  reason: z.string().optional(),
}).refine(reply => Boolean(reply.action) !== Boolean(reply.cannot), { message: 'reply with exactly one of "action" or "cannot"' })

const PLANNER_SYSTEM = `You plan ONE UI test step at a time for a testing agent that drives web, Android and iOS apps.
You get the current screen as an element list: "[id] role "name" (details)". Choose the single action that performs the step.
Rules:
- Actions must be JSON objects with "type" and parameters:
  - Tap: {"action":{"type":"tap","target":{"elementId":"e12"}},"reason":"short"}
  - Type text: {"action":{"type":"typeText","target":{"elementId":"e12"},"text":"hello"},"reason":"short"}
  - Scroll: {"action":{"type":"scroll","direction":"down"},"reason":"short"}
  - Navigate: {"action":{"type":"navigate","url":"/path"},"reason":"short"}
- Target elements must ALWAYS be an object: {"elementId":"e12"} referencing an id in the element list. Never invent ids, selectors, or coordinates.
- Action types: tap{button?}, doubleTap, longPress, hover (web), typeText{target,text,clear,submit,human?,typingMode?}, clearText, selectOption{target,option}, uploadFile{target,files} (web), handleNextDialog{accept,promptText} (web), dismissOverlay (web and android dialogs), scroll{direction,amount}, swipe{direction}, pressKey{key}, back, goForward (web), reload (web), navigate{url}, openDeepLink{url}, launchApp{reset}, terminateApp, hideKeyboard, wait{ms}, waitFor{text|target} (web+android; urlContains/loadState web-only), switchTab/openTab/closeTab (web).
- If the target is probably below the fold, return a scroll action (prefer scrolling the page content to reveal in-app controls).
- Prefer in-app Share / product Share controls over the browser's toolbar or overflow Share. Scroll to find Amazon/product Share before using Chrome menu Share.
- If the step cannot be done on this screen, reply {"cannot":"why","reason":"short"}.
Reply with valid JSON only matching the schema.`

export interface ModelPlan {
  action?: Action
  cannot?: string
  reason?: string
}

export async function planWithModel(
  spec: ModelSpec,
  step: IRStep,
  observation: Observation,
  context: { platform: string; guidance?: string; lastError?: string; previous?: string[]; grounding?: GroundedScreenshot },
  usage: LlmUsage,
): Promise<ModelPlan> {
  const grounding = context.grounding?.snapshotId === observation.snapshotId ? context.grounding : undefined
  // Text-only providers (DeepSeek) cannot take images; still send the mark→id map as text.
  const sendGroundingImage = Boolean(grounding) && !spec.startsWith("deepseek:") && process.env.UTA_GROUNDING_IMAGES !== "0"
  const user = [
    `Platform: ${context.platform}. Screen: ${observation.app.location ?? ""} ${observation.app.title ?? ""}`.trim(),
    `Step: ${step.instruction ?? step.description}${step.data ? `\nData: ${JSON.stringify(step.data)}` : ""}${step.expectedText ? `\nExpected after: ${step.expectedText}` : ""}`,
    context.guidance ? `Guidance from the tester: ${context.guidance}` : "",
    context.lastError ? `Previous attempt failed: ${context.lastError}` : "",
    context.previous?.length ? `Already done (do not repeat these):\n${context.previous.join("\n")}` : "",
    grounding ? `Visual grounding marks are overlaid on the page. Mark → element id: ${grounding.marks.map(mark => `${mark.mark}→${mark.elementId}`).join(", ")}. Answer with the element id, never the mark number.` : "",
    `Elements:\n${renderTree(observation.root, { maxLines: 350 })}`,
  ].filter(Boolean).join("\n\n")
  const reply = await completeJson(spec, { system: PLANNER_SYSTEM, user, images: sendGroundingImage ? [grounding!.image] : undefined }, PlannerReply, usage)
  if (!reply.action) return { cannot: reply.cannot }
  const action = JSON.parse(JSON.stringify(reply.action)) as Record<string, unknown>
  for (const key of ["target", "to"]) {
    const ref = action[key] as { elementId: string } | undefined
    if (!ref) continue
    if (!findNode(observation.root, ref.elementId)) return { cannot: `model chose unknown element ${ref.elementId}` }
    action[key] = { snapshotId: observation.snapshotId, elementId: ref.elementId }
  }
  return { action: action as Action, reason: reply.reason }
}

const Verdict = z.object({ verdict: z.enum(["pass", "fail", "unsure"]), reason: z.string() })
export type Verdict = z.infer<typeof Verdict>

/** Model judge for plain-language expectations (≈ iOS ScreenJudge). */
export async function judgeExpectation(
  spec: ModelSpec,
  expectation: string,
  observation: Observation,
  screenshot: Buffer | undefined,
  usage: LlmUsage,
): Promise<Verdict> {
  const system = `You verify UI test expectations. Decide only from the evidence given (element list${screenshot ? " and screenshot" : ""}).
Answer "pass" when the expectation clearly holds, "fail" when it clearly does not, "unsure" otherwise.
Reply as {"verdict":"pass|fail|unsure","reason":"one sentence citing the evidence"}.`
  const user = `Expectation: ${expectation}\nLocation: ${observation.app.location ?? "?"}\n\nElements:\n${renderTree(observation.root, { maxLines: 300 })}`
  return completeJson(spec, { system, user, images: screenshot ? [screenshot] : undefined }, Verdict, usage)
}

/** Pixel coordinates in the screenshot itself (models answer in pixels naturally), bounded by its size. */
function visualReply(size: { width: number; height: number }) {
  return z.object({
    action: z.discriminatedUnion("type", [
      z.object({ type: z.literal("tap"), x: z.number().min(0).max(size.width - 1), y: z.number().min(0).max(size.height - 1), target: z.string().min(2) }),
      z.object({ type: z.literal("swipe"), direction: z.enum(["up", "down", "left", "right"]) }),
      z.object({ type: z.literal("wait"), ms: z.number().int().min(200).max(15_000) }),
      z.object({ type: z.literal("back") }),
    ]).optional(),
    cannot: z.string().optional(),
    reason: z.string().optional(),
  }).refine(reply => Boolean(reply.action) !== Boolean(reply.cannot), { message: 'reply with exactly one of "action" or "cannot"' })
}

const VISUAL_SYSTEM = `You operate a touch-screen app from a screenshot, for a UI test. The app is drawn on a canvas, so there is no element list: you must locate things visually.
Coordinates are pixels of the screenshot: x from 0 (left) to width-1, y from 0 (top) to height-1.
Choose ONE action for the current step:
- {"action":{"type":"tap","x":..,"y":..,"target":"what is at that point, e.g. 'Play button' or '7 of hearts in my hand'"}} — tap the centre of the target.
- {"action":{"type":"wait","ms":..}} — when it is not yet possible (e.g. other players are still moving, an animation is running).
- {"action":{"type":"swipe","direction":"up|down|left|right"}} or {"action":{"type":"back"}}.
- {"cannot":"why"} — if the step cannot be done on this screen.
Never tap purchase, payment, ad or social-sharing buttons unless the step explicitly asks for it.
Reply as {"action":{...},"reason":"short"}.`

/** Plans one step on a canvas-drawn screen from its screenshot (no element ids exist). */
export async function planVisually(
  spec: ModelSpec,
  step: IRStep,
  screenshot: Buffer,
  size: { width: number; height: number },
  context: { platform: string; guidance?: string; lastError?: string; previous?: string[] },
  usage: LlmUsage,
): Promise<ModelPlan> {
  const user = [
    `Platform: ${context.platform}. Screenshot size ${size.width}x${size.height}.`,
    `Step: ${step.instruction ?? step.description}${step.data ? `\nData: ${JSON.stringify(step.data)}` : ""}${step.expectedText ? `\nExpected after: ${step.expectedText}` : ""}`,
    context.guidance ? `Guidance from the tester: ${context.guidance}` : "",
    context.lastError ? `Previous attempt failed: ${context.lastError}` : "",
    context.previous?.length ? `Already done (do not repeat these):\n${context.previous.join("\n")}` : "",
  ].filter(Boolean).join("\n\n")
  const reply = await completeJson(spec, { system: VISUAL_SYSTEM, user, images: [screenshot] }, visualReply(size), usage)
  if (!reply.action) return { cannot: reply.cannot }
  const chosen = reply.action
  let action: Action
  switch (chosen.type) {
    case "tap":
      action = { type: "tapPoint", x: Math.round(chosen.x), y: Math.round(chosen.y), reason: chosen.target }
      break
    case "swipe":
      action = { type: "swipe", direction: chosen.direction }
      break
    case "wait":
      action = { type: "wait", ms: chosen.ms }
      break
    case "back":
      action = { type: "back" }
      break
  }
  return { action, reason: reply.reason }
}
