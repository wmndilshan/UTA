import { Annotation, Command, END, START, StateGraph, interrupt } from "@langchain/langgraph"
import {
  Action,
  classifyRisk,
  decideApproval,
  readOnlyDecision,
  describeQuery,
  emptySignals,
  evaluateAssertion,
  findAncestors,
  findNode,
  flatten,
  isCanvasScreen,
  isSensitiveField,
  isUsable,
  labelOf,
  pngSize,
  queryAll,
  resolveQuery,
  targetsOf,
  type ApprovalRecord,
  type AssertionResult,
  type DeviceDriver,
  type HumanRequest,
  type HumanResponse,
  type IRStep,
  type Observation,
  type Risk,
  type RunMode,
  type Signals,
  type StepReport,
  type UiNode,
  type TestIR,
  type ActionSpec,
  type ElementQuery,
} from "@uta/core"
import type { LlmUsage, ModelTiers } from "@uta/llm"
import { parseInstruction } from "@uta/testgen"
import { judgeExpectation, planVisually, planWithModel, resolveSpec, toSpec } from "./planning/planner"
import { attemptSelfHealing } from "./planning/selfHealing"
import { huntLabelsFromInstruction, screenHasAllLabels, screenHasAnyLabel, type SkillStore } from "./planning/skills"
import { changeNear } from "./visualChange"

export interface RunEvent {
  type: "step-start" | "plan" | "approval" | "action" | "verify" | "step-end" | "recover" | "info"
  step?: number
  message: string
}

export interface RunContext {
  ir: TestIR
  driver: DeviceDriver
  mode: RunMode
  allowDestructive: boolean
  /** Objective forbids changing application state: unknown or mutating actions are refused. */
  readOnly?: boolean
  /** A person can answer interrupts. When false, "ask" decisions block instead. */
  interactive: boolean
  appId: string
  tiers?: ModelTiers
  skills?: SkillStore
  screenshots: boolean
  maxAttempts: number
  /** How long verification keeps re-checking deterministic assertions before failing. */
  verifyTimeoutMs: number
  /** Let recovery close a pop-up that covers the app (recorded in the report). */
  dismissOverlays: boolean
  usage: LlmUsage
  log: (event: RunEvent) => void
  /**
   * Side-channel for per-step observations. Checkpoint serialization can drop
   * large nested Observation trees on StepReport; the runner merges these back.
   */
  stepTransitions?: Map<number, { preObs?: Observation; postObs?: Observation }>
}

interface Proposal {
  action: Action
  summary: string
  plannedBy: NonNullable<StepReport["plannedBy"]>
  risk?: Risk
}

const last = <T>(initial: T) => Annotation<T>({ reducer: (_previous, next) => next, default: () => initial })

export const RunState = Annotation.Root({
  stepIndex: last(0),
  attempt: last(0),
  observation: last<Observation | null>(null),
  proposal: last<Proposal | null>(null),
  guidance: last<string | null>(null),
  lastError: last<string | null>(null),
  current: last<StepReport | null>(null),
  steps: Annotation<StepReport[]>({ reducer: (previous, next) => previous.concat(next), default: () => [] }),
  stopReason: last<string | null>(null),
  skillReplays: Annotation<number>({ reducer: (previous, next) => previous + next, default: () => 0 }),
  /** Per forEach list: item labels in the order they were first seen (label-mode lists). */
  lists: last<Record<string, string[]>>({}),
})
export type RunStateValue = typeof RunState.State

export function summarize(action: Action, observation: Observation | null): string {
  const label = (ref?: { elementId: string }) => {
    const node = ref && observation ? findNode(observation.root, ref.elementId) : undefined
    return node ? `${node.role} "${node.name ?? node.text ?? node.testId ?? node.id}"` : ref?.elementId ?? ""
  }
  switch (action.type) {
    case "typeText": {
      const element = observation ? findNode(observation.root, action.target.elementId) : undefined
      const text = isSensitiveField(element) ? "[REDACTED]" : JSON.stringify(action.text)
      return `typeText ${text} into ${label(action.target)}${action.human ? " (human)" : ""}${action.submit ? " + submit" : ""}`
    }
    case "navigate": case "openDeepLink": return `${action.type} ${action.url}`
    case "scroll": case "swipe": return `${action.type} ${action.direction}${action.target ? ` in ${label(action.target)}` : ""}`
    case "pressKey": return `pressKey ${action.key}`
    case "wait": return `wait ${action.ms}ms`
    case "waitFor": {
      const parts = [
        action.text ? `text=${JSON.stringify(action.text)}` : "",
        action.urlContains ? `url~${action.urlContains}` : "",
        action.loadState ? `load=${action.loadState}` : "",
        action.target ? `el=${label(action.target)}` : "",
      ].filter(Boolean)
      return `waitFor ${parts.join(" ") || "(unspecified)"}`
    }
    case "launchApp": return `launchApp${action.reset ? " (reset)" : ""}`
    case "selectOption": return `select "${action.option}" in ${label(action.target)}`
    case "drag": return `drag ${label(action.target)} → ${label(action.to)}`
    case "tapPoint": return `tap at ${action.x},${action.y} (${action.reason})`
    case "openTab": return `openTab${action.url ? ` ${action.url}` : ""}`
    case "closeTab": return `closeTab${action.tabIndex !== undefined ? ` ${action.tabIndex}` : ""}`
    case "tap": return `tap${action.button && action.button !== "left" ? ` (${action.button})` : ""} ${label(action.target)}`
    default: return "target" in action ? `${action.type} ${label(action.target)}` : action.type
  }
}

/** Keep credentials out of checkpoints and reports; sensitive values are entered by HITL. */
function reportSafeAction(action: Action, observation: Observation): Action {
  if (action.type !== "typeText") return action
  const element = findNode(observation.root, action.target.elementId)
  return isSensitiveField(element) ? { ...action, text: "[REDACTED]" } : action
}

const now = () => new Date().toISOString()
const ROUTE_NOTE = "followed a learned route"

/**
 * The trusted spine as a LangGraph graph (≈ iOS ClosedLoopState):
 * setup → observe → plan → admit → [approval] → execute → verify → advance …
 * Routing is code (Command goto); models only fill in the action for a step.
 * Interrupt nodes contain no side effects before interrupt(), so they are safe to re-run on resume.
 */
export function buildRunGraph(ctx: RunContext) {
  const { ir, driver } = ctx
  const stepAt = (index: number): IRStep => ir.steps[index]!
  const newReport = (step: IRStep): StepReport => ({ index: step.index, description: step.description, status: "incomplete", assertions: [], approvals: [], attempts: 0, recoveries: [], startedAt: now() })

  /**
   * General recovery: close a pop-up covering the app. Only reached when the step's own
   * action cannot have opened it (target missing, or a passive wait), and always recorded.
   */
  const closeCoveringOverlay = async (current: StepReport, why: string): Promise<boolean> => {
    if (!ctx.dismissOverlays || !isUsable(driver.capabilities().actions.dismissOverlay)) return false
    // Only a close control inside an overlay is clicked; with escape off this is a no-op when nothing covers the app.
    const result = await driver.perform({ type: "dismissOverlay", escape: false })
    if (!result.ok || !/^closed/i.test(result.detail ?? "")) return false
    current.recoveries = [...current.recoveries, `closed a covering pop-up (${result.detail}) because ${why}`]
    ctx.log({ type: "recover", step: current.index, message: `closed a covering pop-up: ${result.detail}` })
    return true
  }

  /** Readable text of a subtree for evidence: labels in order, without parent/child repeats. */
  const evidenceText = (scope: UiNode): string => {
    const lines: string[] = []
    for (const node of flatten(scope)) {
      // Fields show their value too ("Select Date: 2026-10-17"), not just their label.
      const label = node.name ?? node.text ?? ""
      const text = (node.value && label ? `${label} ${node.value}` : label || node.value || "").replace(/\s+/g, " ").trim()
      if (text && !lines.slice(-3).includes(text)) lines.push(text)
    }
    return lines.join("\n").slice(0, 8000)
  }

  /**
   * Finds a list item on the current screen. Index lists count matches on the page;
   * label lists remember labels in the order first seen, so the n-th item keeps its
   * identity when a recycled list drops rows that scrolled away.
   */
  const locateItem = (item: NonNullable<IRStep["item"]>, observation: Observation, lists: Record<string, string[]>) => {
    const matches = queryAll(observation.root, item.query)
    if (item.mode === "index") return { node: matches[item.ordinal], lists, direction: "down" as "up" | "down" | undefined, learned: matches.length }
    const known = [...(lists[item.list] ?? [])]
    let learned = 0
    for (const node of matches) {
      const label = labelOf(node).trim()
      if (label && !known.includes(label)) {
        known.push(label)
        learned++
      }
    }
    const wanted = known[item.ordinal]
    const node = wanted ? matches.find(match => labelOf(match).trim() === wanted) : undefined
    // With no list item on screen (e.g. an unlabelled shelf in between) the direction is unknown:
    // the caller keeps going the way it was going instead of flip-flopping.
    const firstVisible = matches.length ? known.indexOf(labelOf(matches[0]!).trim()) : -1
    const direction: "up" | "down" | undefined = !matches.length ? undefined : wanted && firstVisible > item.ordinal ? "up" : "down"
    return { node, lists: { ...lists, [item.list]: known }, direction, learned }
  }

  const setup = async () => {
    if (ir.setup.launch) {
      if (ir.setup.reset && driver.platform !== "web" && !ctx.allowDestructive) {
        return new Command({ update: { stopReason: "setup.reset clears app data; rerun with --allow-destructive" }, goto: "finish" })
      }
      ctx.log({ type: "info", message: `launching app${ir.setup.reset ? " (reset)" : ir.setup.restart ? " (restart)" : ""}` })
      if (ir.setup.restart) await driver.perform({ type: "terminateApp" })
      const launched = await driver.perform({ type: "launchApp", reset: ir.setup.reset })
      if (!launched.ok) return new Command({ update: { stopReason: `launch failed: ${launched.failure?.message}` }, goto: "finish" })
    }
    if (ir.setup.path && driver.platform === "web") await driver.perform({ type: "navigate", url: ir.setup.path })
    return new Command({ goto: "observe" })
  }

  const observe = async (state: RunStateValue) => {
    const observation = await driver.observe()
    if (observation.app.blocker) return new Command({ update: { observation }, goto: "deviceGate" })
    return new Command({ update: { observation }, goto: state.stepIndex >= ir.steps.length ? "finish" : "plan" })
  }

  /** The device needs a person (locked, screen off): ask, then relaunch and look again. */
  const deviceGate = async (state: RunStateValue) => {
    const blocker = state.observation?.app.blocker ?? "device needs attention"
    if (!ctx.interactive) return new Command({ update: { stopReason: `${blocker}; unlock it or run interactively` }, goto: "finish" })
    const captcha = /captcha/i.test(blocker)
    const instructions = captcha
      ? `${blocker}. Complete the CAPTCHA manually in the visible browser. Do not use automation or solver tools. Leave the browser on the same page, then continue.`
      : `${blocker}. Unlock it and keep the screen on, then continue.`
    const answer = interrupt({ kind: "humanAction", stepIndex: state.stepIndex, actionKind: captcha ? "captcha" : "device", instructions } satisfies HumanRequest) as HumanResponse
    if (answer.kind !== "humanAction" || !answer.done) return new Command({ update: { stopReason: `${blocker}; not resolved` }, goto: "finish" })
    ctx.log({ type: "info", message: `${blocker}: acknowledged by tester; preserving the current browser state` })
    if (!captcha) await driver.perform({ type: "launchApp", reset: false })
    return new Command({ goto: "observe" })
  }

  const plan = async (state: RunStateValue) => {
    const step = stepAt(state.stepIndex)
    const current = state.current ?? newReport(step)
    if (!state.current) ctx.log({ type: "step-start", step: step.index, message: step.description })
    if (step.human) return new Command({ update: { current }, goto: "humanWait" })
    let observation = state.observation!
    // The device became unusable mid-run (locked, screen off): a person must help, not the planner.
    if (observation.app.blocker) return new Command({ update: { current }, goto: "deviceGate" })

    if (step.item) {
      const found = locateItem(step.item, observation, state.lists)
      if (!found.node) {
        const previous = state.lastError?.match(/^item_not_visible:(up|down)/)?.[1] as "up" | "down" | undefined
        const lastError = `item_not_visible:${found.direction ?? previous ?? "down"}: item ${step.item.ordinal + 1} of ${describeQuery(step.item.query)} is not on screen`
        return new Command({ update: { current, lists: found.lists, lastError }, goto: "recover" })
      }
      const label = labelOf(found.node).trim()
      const onItem: StepReport = { ...current, item: { ordinal: step.item.ordinal + 1, label } }
      if (step.item.act === "read") {
        ctx.log({ type: "plan", step: step.index, message: `read item ${step.item.ordinal + 1}: ${label.slice(0, 120)}` })
        const read: StepReport = { ...onItem, plannedBy: "case", actionSummary: `read item ${step.item.ordinal + 1}`, evidence: { scope: "item", text: label } }
        return new Command({ update: { current: read, lists: found.lists, proposal: null }, goto: "verify" })
      }
      const action: Action = { type: "tap", target: { snapshotId: observation.snapshotId, elementId: found.node.id } }
      const proposal: Proposal = { action, summary: summarize(action, observation), plannedBy: "case" }
      ctx.log({ type: "plan", step: step.index, message: `${proposal.summary} (item ${step.item.ordinal + 1})` })
      return new Command({ update: { current: onItem, lists: found.lists, proposal }, goto: "admit" })
    }

    const candidates: { spec: Parameters<typeof resolveSpec>[0]; by: Proposal["plannedBy"]; skillId?: string }[] = []
    if (state.guidance) {
      const fromGuidance = parseInstruction(state.guidance, step.data)
      if (fromGuidance) candidates.push({ spec: fromGuidance.spec, by: "human" })
    }
    if (step.spec) candidates.push({ spec: step.spec, by: "case" })
    else {
      // Canvas screens all look alike to screen matching, so learned skills would misfire there.
      const skillMatch = isCanvasScreen(observation.root)
        ? undefined
        : ctx.skills?.lookupMatch(ctx.appId, step.instruction ?? step.description, observation.root)
      if (skillMatch?.actions.length) {
        // Multi-action skill graph node: perform prelude actions, then propose the last.
        let live = observation
        for (const prelude of skillMatch.actions.slice(0, -1)) {
          const resolved = resolveSpec(prelude, live)
          if (!resolved.ok) break
          await driver.perform(reportSafeAction(resolved.action, live))
          live = await driver.observe()
        }
        const last = skillMatch.actions[skillMatch.actions.length - 1]!
        candidates.push({ spec: last, by: "skill", skillId: skillMatch.id })
        observation = live
      }
      const parsed = parseInstruction(step.instruction ?? step.description, step.data)
      if (parsed) {
        candidates.push({ spec: parsed.spec, by: "heuristic" })
        if (parsed.fallback) candidates.push({ spec: parsed.fallback, by: "heuristic" })
      }
    }

    const misses: string[] = []
    let ambiguousForHitl: { spec: ActionSpec; by: Proposal["plannedBy"]; detail: string; query?: ElementQuery } | undefined
    for (const candidate of candidates) {
      const resolved = resolveSpec(candidate.spec, observation)
      if (resolved.ok) {
        const action = reportSafeAction(resolved.action, observation)
        const proposal: Proposal = { action, summary: summarize(action, observation), plannedBy: candidate.by }
        ctx.log({ type: "plan", step: step.index, message: `${proposal.summary} (by ${candidate.by})` })
        return new Command({ update: { current: { ...current, preObservation: observation }, proposal, skillReplays: candidate.by === "skill" ? 1 : 0 }, goto: "admit" })
      }
      misses.push(`${candidate.by}: ${resolved.detail}`)
      if (!ambiguousForHitl && resolved.reason === "ambiguous") {
        ambiguousForHitl = {
          spec: candidate.spec,
          by: candidate.by,
          detail: resolved.detail,
          query: (candidate.spec as Record<string, unknown>).target as ElementQuery | undefined,
        }
      }
    }

    // Ambiguous targets: ask a person to choose rather than guessing.
    // Do this before self-healing so we never silently pick among equal matches.
    if (ambiguousForHitl && ctx.interactive && ambiguousForHitl.query) {
      const match = resolveQuery(observation.root, ambiguousForHitl.query)
      if (!match.ok && match.reason === "ambiguous" && match.candidates.length > 1) {
        return new Command({
          update: {
            current: { ...current, preObservation: observation },
            lastError: `ambiguous_target:${ambiguousForHitl.detail}`,
            proposal: null,
          },
          goto: "targetSelect",
        })
      }
    }

    // Attempt self-healing before failing or falling back (not_found only when interactive
    // already had a chance to disambiguate above).
    for (const candidate of candidates) {
      const specObj = candidate.spec as Record<string, unknown>
      const targetQuery = specObj.target as ElementQuery | undefined
      if (targetQuery) {
        const expectedRole = targetQuery.role
        const healing = attemptSelfHealing(targetQuery, observation, expectedRole)
        if (healing.status === "healed" && healing.healedNode && healing.audit) {
          const healedAction = {
            ...candidate.spec,
            target: { snapshotId: observation.snapshotId, elementId: healing.healedNode.id },
          } as Action
          const safeHealedAction = reportSafeAction(healedAction, observation)
          const healingAuditStr = `self-healed (${healing.audit.strategy}, confidence: ${healing.audit.confidence.toFixed(2)}): ${healing.audit.rationale}`
          const healedReport: StepReport = {
            ...current,
            recoveries: [...current.recoveries, healingAuditStr],
          }
          const proposal: Proposal = {
            action: safeHealedAction,
            summary: summarize(safeHealedAction, observation) + ` [${healingAuditStr}]`,
            plannedBy: candidate.by,
          }
          ctx.log({
            type: "recover",
            step: step.index,
            message: `[Self-Healing] Successfully healed locator for ${describeQuery(targetQuery)} via ${healing.audit.strategy} -> node "${healing.healedNode.id}" (${healing.healedNode.name ?? healing.healedNode.text ?? ""}) [confidence: ${healing.audit.confidence.toFixed(2)}]`,
          })
          return new Command({ update: { current: { ...healedReport, preObservation: observation }, proposal }, goto: "admit" })
        } else if (healing.status === "rejected") {
          ctx.log({
            type: "info",
            step: step.index,
            message: `[Self-Healing] Blocked false healing for ${describeQuery(targetQuery)}: ${healing.reason}`,
          })
          current.recoveries = [...current.recoveries, `Self-healing rejected: ${healing.reason}`]
        }
      }
    }

    // A case-authored step whose element is missing gets recovery attempts, never a model rewrite.
    if (step.spec) return new Command({ update: { current, lastError: misses.join("; ") }, goto: "recover" })

    // The step has worked before, on another screen: go there by steps already learned. Once per step,
    // and never where a person approves each action, because these moves skip the approval node.
    const route = ambiguousForHitl || step.item || ctx.mode === "step-by-step" || isCanvasScreen(observation.root) || current.recoveries.some(entry => entry.startsWith(ROUTE_NOTE))
      ? undefined
      : ctx.skills?.routeToStep(ctx.appId, step.instruction ?? step.description, observation.root)
    if (route?.length) {
      let live = observation
      const walked: string[] = []
      for (const spec of route.flatMap(skill => skill.actions ?? [skill.spec])) {
        const resolved = resolveSpec(spec, live)
        // Navigation only: a detour must not write anything the test did not ask for.
        if (!resolved.ok || !readOnlyDecision(resolved.action, resolved.element, live).allow) break
        const summary = summarize(resolved.action, live)
        const done = await driver.perform(reportSafeAction(resolved.action, live))
        live = await driver.observe()
        if (!done.ok) break
        walked.push(summary)
      }
      const note = `${ROUTE_NOTE}: ${walked.join(" → ") || "its first step is no longer here"}`
      ctx.log({ type: "recover", step: step.index, message: note })
      return new Command({ update: { current: { ...current, recoveries: [...current.recoveries, note] }, observation: live, proposal: null }, goto: "plan" })
    }

    // Canvas-drawn screen (game, unlabelled app): nothing has an id, so plan from the screenshot.
    if (ctx.tiers && isCanvasScreen(observation.root)) {
      const model = state.attempt > 0 ? ctx.tiers.strong : ctx.tiers.vision ?? ctx.tiers.strong
      try {
        const shot = await driver.screenshot()
        const planned = await planVisually(model, step, shot, pngSize(shot), {
          platform: driver.platform,
          guidance: state.guidance ?? undefined,
          lastError: state.lastError ?? undefined,
          previous: state.steps.slice(-5).map(done => `${done.description} → ${done.actionSummary ?? "no action"} [${done.status}${done.error ? `: ${done.error.slice(0, 160)}` : ""}]`),
        }, ctx.usage)
        if (planned.action) {
          const action = Action.parse(planned.action)
          const safeAction = reportSafeAction(action, observation)
          const proposal: Proposal = { action: safeAction, summary: summarize(safeAction, observation), plannedBy: "model" }
          ctx.log({ type: "plan", step: step.index, message: `${proposal.summary} (by model ${model}, visual${planned.reason ? `: ${planned.reason}` : ""})` })
          return new Command({ update: { current: { ...current, preObservation: observation }, proposal }, goto: "admit" })
        }
        misses.push(`visual model: ${planned.cannot}`)
      } catch (error) {
        misses.push(`visual model error: ${String(error).slice(0, 300)}`)
      }
      return new Command({ update: { current, lastError: misses.join("; ") }, goto: "recover" })
    }

    if (ctx.tiers) {
      // Accessibility tree first (text only, cheapest). A marked screenshot is added on retry,
      // or always when UTA_FORCE_GROUNDING=1 (live demos / visual smoke). Vision-capable models
      // also receive the image; text-only models (e.g. DeepSeek) still get the mark→id map.
      let grounding
      const forceGrounding = process.env.UTA_FORCE_GROUNDING === "1" || process.env.UTA_FORCE_GROUNDING === "true"
      if ((forceGrounding || (state.attempt > 0 && ctx.tiers.vision)) && driver.groundedScreenshot) {
        try {
          grounding = await driver.groundedScreenshot()
        } catch (error) {
          ctx.log({ type: "info", step: step.index, message: `grounding unavailable: ${String(error).slice(0, 160)}` })
        }
      }
      const model = state.attempt > 0 ? ctx.tiers.strong : ctx.tiers.fast
      try {
        const planned = await planWithModel(model, step, observation, {
          platform: driver.platform,
          guidance: state.guidance ?? undefined,
          lastError: state.lastError ?? (misses.join("; ") || undefined),
          // What already happened, so the model does not redo an earlier step's action.
          previous: state.steps.slice(-5).map(done => `${done.description} → ${done.actionSummary ?? "no action"} [${done.status}${done.error ? `: ${done.error.slice(0, 160)}` : ""}]`),
          grounding,
        }, ctx.usage)
        if (planned.action) {
          const action = Action.parse(planned.action)
          const safeAction = reportSafeAction(action, observation)
          const proposal: Proposal = { action: safeAction, summary: summarize(safeAction, observation), plannedBy: "model" }
          ctx.log({ type: "plan", step: step.index, message: `${proposal.summary} (by model ${model}${grounding ? ", grounded" : ""}${planned.reason ? `: ${planned.reason}` : ""})` })
          return new Command({ update: { current: { ...current, preObservation: observation }, proposal }, goto: "admit" })
        }
        misses.push(`model: ${planned.cannot}`)
      } catch (error) {
        misses.push(`model error: ${String(error).slice(0, 300)}`)
      }
    }
    const lastError = misses.length ? misses.join("; ") : "no deterministic reading of this step and no model configured"
    return new Command({ update: { current, lastError }, goto: "recover" })
  }

  const admit = async (state: RunStateValue) => {
    const step = stepAt(state.stepIndex)
    const proposal = state.proposal!
    const observation = state.observation!
    const current = { ...state.current! }
    const parsed = Action.safeParse(proposal.action)
    if (!parsed.success) return new Command({ update: { lastError: `invalid action: ${parsed.error.message}` }, goto: "recover" })
    const status = driver.capabilities().actions[proposal.action.type]
    if (!isUsable(status)) {
      current.status = "blocked"
      current.error = `${proposal.action.type} is ${status} on ${driver.platform}`
      return new Command({ update: { current }, goto: "advance" })
    }
    for (const ref of targetsOf(proposal.action)) {
      if (ref.snapshotId !== observation.snapshotId || !findNode(observation.root, ref.elementId)) {
        return new Command({ update: { lastError: `element ${ref.elementId} not in the current snapshot` }, goto: "recover" })
      }
    }
    const element = "target" in proposal.action && proposal.action.target ? findNode(observation.root, proposal.action.target.elementId) : undefined
    const ancestors = element ? findAncestors(observation.root, element.id) : []
    const dialogContainer = ancestors.slice().reverse().find(node => ["dialog", "alert", "alertdialog"].includes(node.role)) ?? ancestors[ancestors.length - 1]
    const risk = classifyRisk(proposal.action, element, step.declaredRisk, {
      container: dialogContainer,
      dialogTitle: dialogContainer?.name,
      screenLocation: observation.app.location,
    })
    if (ctx.readOnly) {
      const allowed = readOnlyDecision(proposal.action, element, observation)
      if (!allowed.allow) {
        current.status = "blocked"
        current.error = `read-only session refused ${proposal.summary}: ${allowed.reason}`
        current.risk = risk
        return new Command({ update: { current }, goto: "advance" })
      }
    }
    const decision = decideApproval(risk, ctx.mode, { allowDestructive: ctx.allowDestructive })
    current.risk = risk
    current.action = reportSafeAction(proposal.action, observation)
    current.actionSummary = proposal.summary
    current.plannedBy = proposal.plannedBy
    if (proposal.action.type === "typeText" && element && isSensitiveField(element)) {
      current.risk = "reversible"
      current.actionSummary = `human enters sensitive value into ${labelOf(element) || element.role}`
      if (!ctx.interactive) {
        current.status = "blocked"
        current.error = "sensitive field requires a human to enter the value in the visible browser; rerun interactively"
        return new Command({ update: { current }, goto: "advance" })
      }
      return new Command({ update: { current, proposal: { ...proposal, action: reportSafeAction(proposal.action, observation), summary: current.actionSummary } }, goto: "sensitiveInput" })
    }
    if (decision === "allow") {
      const record: ApprovalRecord = { decision: "approved", source: "policy", risk, at: now() }
      return new Command({ update: { current: { ...current, approvals: [...current.approvals, record] }, proposal: { ...proposal, risk } }, goto: "execute" })
    }
    if (decision === "ask" && ctx.interactive) return new Command({ update: { current, proposal: { ...proposal, risk } }, goto: "approval" })
    current.status = "blocked"
    current.error = `${risk} step needs approval (${proposal.summary}); ${ctx.interactive ? "" : "run is unattended; "}use --allow-destructive or an interactive run`
    return new Command({ update: { current }, goto: "advance" })
  }

  const approval = async (state: RunStateValue) => {
    const proposal = state.proposal!
    const request: HumanRequest = { kind: "approval", stepIndex: state.stepIndex, description: stepAt(state.stepIndex).description, action: proposal.summary, risk: proposal.risk ?? "reversible" }
    const answer = interrupt(request) as HumanResponse
    const current = { ...state.current! }
    if (answer.kind !== "approval") return new Command({ goto: "approval" })
    const record: ApprovalRecord = { decision: answer.decision === "approve" ? "approved" : answer.decision === "edit" ? "edited" : "rejected", source: "human", risk: proposal.risk ?? "reversible", at: now(), note: answer.note }
    current.approvals = [...current.approvals, record]
    ctx.log({ type: "approval", step: state.stepIndex, message: `${record.decision} by human${answer.note ? `: ${answer.note}` : ""}` })
    if (answer.decision === "approve") return new Command({ update: { current }, goto: "execute" })
    if (answer.decision === "edit" && answer.note) return new Command({ update: { current, guidance: answer.note, proposal: null }, goto: "plan" })
    current.status = "skipped"
    current.error = "rejected by reviewer"
    return new Command({ update: { current }, goto: "advance" })
  }

  const sensitiveInput = async (state: RunStateValue) => {
    const step = stepAt(state.stepIndex)
    const current = { ...state.current!, plannedBy: "human" as const }
    const element = state.observation && state.proposal?.action.type === "typeText"
      ? findNode(state.observation.root, state.proposal.action.target.elementId)
      : undefined
    const field = element ? labelOf(element) || element.role : "the sensitive field"
    const answer = interrupt({
      kind: "humanAction",
      stepIndex: state.stepIndex,
      actionKind: "sensitive-input",
      instructions: `Enter the ${field} directly in the visible browser. UTA will not receive, store, or log the value. Do not paste secrets into this chat. Submit only if the test step requires it, then continue.`,
    } satisfies HumanRequest) as HumanResponse
    if (answer.kind !== "humanAction" || !answer.done) {
      return new Command({ update: { current: { ...current, status: "blocked", error: "sensitive field was not entered by the tester" } }, goto: "advance" })
    }
    current.approvals = [...current.approvals, { decision: "approved", source: "human", risk: "reversible", at: now(), note: answer.note ?? `entered ${field} manually` }]
    current.result = { ok: true, detail: "sensitive value entered by human in the browser" }
    return new Command({ update: { current, proposal: null }, goto: "verify" })
  }

  const rememberTransition = (stepIndex: number, patch: { preObs?: Observation; postObs?: Observation }) => {
    if (!ctx.stepTransitions) return
    const existing = ctx.stepTransitions.get(stepIndex) ?? {}
    ctx.stepTransitions.set(stepIndex, { ...existing, ...patch })
  }

  const execute = async (state: RunStateValue) => {
    const proposal = state.proposal!
    const preObservation = state.current!.preObservation ?? state.observation ?? undefined
    const current = {
      ...state.current!,
      attempts: state.current!.attempts + 1,
      preObservation,
    }
    if (preObservation) rememberTransition(state.stepIndex, { preObs: preObservation })
    // A coordinate tap has no element to confirm it landed: compare the screen around the point.
    const tap = proposal.action.type === "tapPoint" ? proposal.action : undefined
    const before = tap ? await driver.screenshot().catch(() => undefined) : undefined
    const result = await driver.perform(proposal.action)
    current.result = result
    ctx.log({ type: "action", step: state.stepIndex, message: `${proposal.summary} → ${result.ok ? "ok" : `${result.failure?.kind}: ${result.failure?.message}`}` })
    if (result.ok && tap && before) {
      await new Promise(resolve => setTimeout(resolve, 700))
      const after = await driver.screenshot().catch(() => undefined)
      if (after && changeNear(before, after, tap) < 0.01) {
        const lastError = `tap at ${tap.x},${tap.y} (${tap.reason}) had no visible effect; the screen may need a different action first`
        ctx.log({ type: "recover", step: state.stepIndex, message: lastError })
        return new Command({ update: { current, lastError }, goto: "recover" })
      }
    }
    if (result.ok) return new Command({ update: { current }, goto: "verify" })
    if (result.failure?.kind === "unsupported") {
      current.status = "blocked"
      current.error = result.failure.message
      return new Command({ update: { current }, goto: "advance" })
    }
    return new Command({ update: { current, lastError: `${result.failure?.kind}: ${result.failure?.message}` }, goto: "recover" })
  }

  const verify = async (state: RunStateValue) => {
    const step = stepAt(state.stepIndex)
    const current = { ...state.current! }
    const assertions = [...step.assertions, ...ir.invariants]
    const evaluate = async (observation: Observation, withJudge: boolean): Promise<AssertionResult[]> => {
      const results: AssertionResult[] = []
      for (const assertion of assertions) {
        const result = evaluateAssertion(assertion, observation)
        if (assertion.kind === "judge" && ctx.tiers && withJudge) {
          try {
            // Element list first (text only); a screenshot only when that is not enough to decide,
            // or when the screen is a canvas with nothing readable in the tree.
            const canvas = isCanvasScreen(observation.root)
            let verdict = canvas ? undefined : await judgeExpectation(ctx.tiers.fast, assertion.expectation, observation, undefined, ctx.usage)
            if ((!verdict || verdict.verdict === "unsure") && ctx.tiers.vision) {
              verdict = await judgeExpectation(ctx.tiers.vision, assertion.expectation, observation, await driver.screenshot(), ctx.usage)
            }
            if (!verdict) throw new Error("no vision model to judge a canvas screen")
            results.push({ assertion, status: verdict.verdict === "pass" ? "pass" : verdict.verdict === "fail" ? "fail" : "unverifiable", detail: verdict.reason, by: "model" })
          } catch (error) {
            results.push({ ...result, detail: `judge failed: ${String(error).slice(0, 200)}` })
          }
        } else results.push(result)
      }
      return results
    }

    // UIs settle asynchronously (spinners, client rendering): re-check until a bounded
    // deadline (≈ iOS ConditionWaiter). Signals accumulate so an early crash is never lost.
    const deadline = Date.now() + (step.timeoutMs ?? ctx.verifyTimeoutMs)
    const seen = emptySignals()
    let observation: Observation
    let results: AssertionResult[]
    // A passive step (wait/scroll/human) cannot have opened a pop-up itself, so one covering
    // the expected content is environmental and may be closed. After a tap it may be the result.
    const passive = !state.proposal || ["wait", "scroll", "swipe", "hideKeyboard"].includes(state.proposal.action.type)
    let overlayTried = false
    // Most screens settle within a few hundred ms, so look again soon, then back off.
    let recheckMs = 150
    for (;;) {
      observation = await driver.observe({ screenshot: ctx.screenshots })
      for (const key of Object.keys(seen) as (keyof Signals)[]) {
        const arr = observation.signals[key] as any[]
        if (Array.isArray(arr)) {
          ;(seen[key] as any[]).push(...arr)
        }
      }
      observation = { ...observation, signals: { ...seen } }
      // Polling checks only the deterministic assertions; the model judges once, below.
      results = await evaluate(observation, false)
      const pending = results.some(result => result.status === "fail" && result.by === "deterministic")
      // A crash will not heal by waiting.
      const crashed = seen.crashes.length > 0 || seen.anrs.length > 0
      if (!pending || crashed || Date.now() >= deadline) break
      if (passive && !overlayTried) {
        overlayTried = true
        if (await closeCoveringOverlay(current, "the expected content was hidden")) continue
      }
      await new Promise(resolve => setTimeout(resolve, recheckMs))
      recheckMs = Math.min(recheckMs * 2, 1000)
    }
    // Tree first; only text the tree could not find is looked for in one screenshot. Apps that draw
    // text without exposing it to accessibility still pass, and the gap is recorded as a finding.
    const textOnly = (result: AssertionResult) => result.status === "fail" && result.by === "deterministic" && (
      result.assertion.kind === "textContains" ||
      (result.assertion.kind === "visible" && !result.assertion.query.testId && !result.assertion.query.role && Boolean(result.assertion.query.text ?? result.assertion.query.name)))
    if (ctx.tiers?.vision && results.some(textOnly)) {
      try {
        const shot = await driver.screenshot()
        results = await Promise.all(results.map(async result => {
          if (!textOnly(result)) return result
          const wanted = result.assertion.kind === "textContains" ? result.assertion.text : result.assertion.kind === "visible" ? (result.assertion.query.text ?? result.assertion.query.name)! : ""
          const verdict = await judgeExpectation(ctx.tiers!.vision!, `The text "${wanted}" is visible on the screen`, observation, shot, ctx.usage)
          return verdict.verdict === "pass"
            ? { ...result, status: "pass" as const, by: "model" as const, detail: `seen in the screenshot but missing from the accessibility tree: ${verdict.reason}` }
            : result
        }))
      } catch (error) {
        ctx.log({ type: "info", step: step.index, message: `screenshot text check unavailable: ${String(error).slice(0, 160)}` })
      }
    }
    if (assertions.some(assertion => assertion.kind === "judge") && !results.some(result => result.status === "fail")) {
      results = await evaluate(observation, true)
    }
    current.assertions = results
    current.screenshot = observation.screenshot
    current.postObservation = observation
    if (!current.preObservation && state.observation) current.preObservation = state.observation
    rememberTransition(step.index, {
      preObs: current.preObservation,
      postObs: observation,
    })
    if (step.evidence) {
      const scope = step.evidence === "dialog"
        ? flatten(observation.root).find(node => node.role === "dialog" || node.role === "alertdialog")
        : observation.root
      if (scope) current.evidence = { scope: step.evidence, text: `${evidenceText(scope)}${observation.truncated ? "\n[snapshot truncated: the page has more elements than the snapshot limit]" : ""}` }
    }
    const failed = results.filter(result => result.status === "fail")
    if (failed.length) {
      current.status = "failed"
      current.error = failed.map(result => `${result.assertion.kind}: ${result.detail}`).join("; ")
      if (state.proposal?.plannedBy === "skill" && ctx.skills) {
        const match = ctx.skills.lookupMatch(ctx.appId, step.instruction ?? step.description, state.observation?.root ?? observation.root)
        if (match) ctx.skills.recordFailure(match.id)
      }
      // Back can restore a recycled list with the next record outside the rendered window.
      // Re-checking the same tree will not reveal it; hunt, then verify again without pressing Back twice.
      const missingAfterBack = current.action?.type === "back" && failed.some(result => result.assertion.kind === "textContains")
      // A detail can keep a listing value below the first viewport. Absence on that first tree
      // is not yet a listing/detail contradiction.
      const missingOnDetail = /^Verify the detail shows /.test(step.description) && failed.some(result => result.assertion.kind === "textContains")
      if ((missingAfterBack || missingOnDetail) && state.attempt < ctx.maxAttempts) {
        ctx.log({ type: "verify", step: step.index, message: `failed: ${current.error}` })
        return new Command({ update: { current, observation, lastError: current.error }, goto: "recover" })
      }
    } else if (results.some(result => result.status === "unverifiable")) {
      current.status = "incomplete"
      current.error = "expectation could not be verified (no model judge configured)"
    } else {
      current.status = "passed"
      const proposal = state.proposal
      const previous = state.observation
      // Coordinate taps are never remembered: canvas screens all look alike to screen matching.
      if (proposal && previous && ctx.skills && proposal.action.type !== "tapPoint" && !isCanvasScreen(previous.root)) {
        if (proposal.plannedBy === "skill") {
          const match = ctx.skills.lookupMatch(ctx.appId, step.instruction ?? step.description, previous.root)
          if (match) ctx.skills.recordSuccess(match.id, observation.root)
        } else if (["heuristic", "model", "human"].includes(proposal.plannedBy)) {
          const spec = toSpec(proposal.action, previous)
          if (spec) ctx.skills.remember(ctx.appId, step.instruction ?? step.description, previous.root, spec, undefined, observation.root)
        }
      }
    }
    ctx.log({ type: "verify", step: step.index, message: `${current.status}${current.error ? `: ${current.error}` : ""}` })
    return new Command({ update: { current, observation }, goto: "advance" })
  }

  const recover = async (state: RunStateValue) => {
    const step = stepAt(state.stepIndex)
    const attempt = state.attempt + 1
    const current = { ...state.current ?? newReport(step) }

    // A list item that is not on screen yet: reveal more (Load More) or scroll toward it.
    // Making progress does not use up an attempt; a scroll that shows nothing new does.
    // Lists get a larger budget: unlabelled shelves between items can take several empty screens.
    const itemBudget = Math.max(ctx.maxAttempts, 6)
    if (step.item && state.lastError?.startsWith("item_not_visible:") && attempt <= itemBudget) {
      const item = step.item
      const direction = state.lastError.split(":")[1] === "up" ? "up" : "down"
      const moves = current.recoveries.filter(entry => /^(revealed|scrolled)/.test(entry)).length
      if (moves < 60) {
        let note = `scrolled ${direction} toward item ${item.ordinal + 1}`
        const listed = await driver.observe()
        const more = direction === "down" && step.revealWith ? resolveQuery(listed.root, step.revealWith) : undefined
        if (more?.ok) {
          await driver.perform({ type: "tap", target: { snapshotId: listed.snapshotId, elementId: more.node.id } })
          note = `revealed more items via ${describeQuery(step.revealWith!)}`
        } else {
          const listed = await driver.observe()
          const hosts = flatten(listed.root).filter(node => node.scrollable === true || node.role === "scrollview")
          const host = hosts.sort((a, b) => ((b.bounds?.width ?? 0) * (b.bounds?.height ?? 0)) - ((a.bounds?.width ?? 0) * (a.bounds?.height ?? 0)))[0]
          await driver.perform({
            type: "scroll",
            direction,
            amount: 0.6,
            ...(host ? { target: { snapshotId: listed.snapshotId, elementId: host.id } } : {}),
          })
        }
        current.recoveries = [...current.recoveries, note]
        ctx.log({ type: "recover", step: step.index, message: note })
        // New rows render asynchronously: wait (bounded) for the item or for anything new.
        const before = locateItem(item, listed, state.lists)
        const deadline = Date.now() + (more?.ok ? 10_000 : 2_500)
        let observation = await driver.observe()
        let after = locateItem(item, observation, state.lists)
        while (!after.node && after.learned <= before.learned && Date.now() < deadline) {
          await new Promise(resolve => setTimeout(resolve, 600))
          observation = await driver.observe()
          after = locateItem(item, observation, state.lists)
        }
        const progressed = Boolean(after.node) || direction === "up" || after.learned > before.learned
        return new Command({ update: { observation, current, lists: after.lists, proposal: null, attempt: progressed ? state.attempt : attempt }, goto: "plan" })
      }
    }
    if (attempt > ctx.maxAttempts) {
      if (ctx.interactive && !state.guidance) return new Command({ update: { attempt, current }, goto: "askGuidance" })
      current.status = step.spec || step.item ? "failed" : "incomplete"
      current.error = state.lastError ?? "could not perform step"
      return new Command({ update: { current, attempt }, goto: "advance" })
    }
    const notFound = /not_found|nothing matches|not in the current snapshot|element_not_found|cannot|could not|not on screen/.test(state.lastError ?? "")
    const resumeAfterHunt = (current.action?.type === "back" && current.result?.ok) || /^Verify the detail shows /.test(step.description) ? "verify" : "plan"

    ctx.log({ type: "recover", step: step.index, message: `attempt ${attempt}/${ctx.maxAttempts}: ${state.lastError ?? ""}`.slice(0, 400) })
    if (attempt === 1 && notFound && await closeCoveringOverlay(current, "the step's target was not visible")) {
      const observation = await driver.observe()
      return new Command({ update: { attempt, observation, current, proposal: null }, goto: resumeAfterHunt })
    }

    // A detail can show the record name on the first viewport and a listing value only after
    // scrolling. Re-checking the scrolled tree would lose the name. Remember every viewport.
    if (/^Verify the detail shows /.test(step.description) && attempt <= ctx.maxAttempts) {
      const needed = step.assertions.filter(assertion => assertion.kind === "textContains").map(assertion => assertion.text)
      let observation = await driver.observe()
      const found = new Set<string>()
      const note = (root: UiNode) => {
        for (const text of needed) if (screenHasAllLabels(root, [text])) found.add(text)
      }
      note(observation.root)
      // The step description quotes a shortened title; the identity assertion keeps the full name.
      const identity = step.assertions.find(assertion => assertion.kind === "textContains" && assertion.provenance === "user_requirement")
      const title = identity?.kind === "textContains" ? identity.text : huntLabelsFromInstruction(step.description)[0]
      const scrollDetail = async (direction: "up" | "down") => {
        const hosts = flatten(observation.root).filter(node => node.scrollable === true || node.role === "scrollview")
        const host = hosts.sort((a, b) => ((b.bounds?.width ?? 0) * (b.bounds?.height ?? 0)) - ((a.bounds?.width ?? 0) * (a.bounds?.height ?? 0)))[0]
        if (!host) return false
        await driver.perform({ type: "scroll", direction, amount: 0.55, target: { snapshotId: observation.snapshotId, elementId: host.id } })
        observation = await driver.observe()
        return true
      }
      if (needed.length && title && found.has(title) && needed.some(text => !found.has(text)) && await scrollDetail("down")) {
        note(observation.root)
        for (let i = 0; i < 5 && needed.some(text => !found.has(text)); i++) {
          if (!await scrollDetail("down")) break
          note(observation.root)
        }
        if (needed.every(text => found.has(text))) {
          for (let up = 0; up < 6; up++) await scrollDetail("up")
          current.assertions = (current.assertions ?? []).map(result =>
            result.assertion.kind === "textContains" && found.has(result.assertion.text)
              ? { ...result, status: "pass" as const, detail: `text contains "${result.assertion.text}" on the detail` }
              : result,
          )
          current.status = current.assertions.some(result => result.status === "fail") ? "failed" : "passed"
          current.error = current.status === "passed" ? undefined : current.error
          current.postObservation = observation
          current.recoveries = [...current.recoveries, `scrolled the detail and found ${needed.find(text => text !== title) ?? title}`]
          ctx.log({ type: "recover", step: step.index, message: `detail scroll collected ${found.size} listing value(s)` })
          if (current.status === "passed") return new Command({ update: { attempt, observation, current, proposal: null }, goto: "advance" })
        } else {
          current.recoveries = [...current.recoveries, `detail scroll missed ${needed.filter(text => !found.has(text)).slice(0, 3).join("|")}`]
          for (let up = 0; up < 6; up++) await scrollDetail("up")
        }
      }
      // The failed verification already recorded the missing text. Re-checking the same first
      // viewport cannot reveal a value the bounded scroll did not find, and it spends the
      // session budget that the remaining records still need.
      current.status = "failed"
      current.error = current.error ?? state.lastError ?? undefined
      return new Command({ update: { attempt, observation, current, proposal: null }, goto: "advance" })
    }

    // Scroll-hunt for in-app controls named in the step (e.g. product Share) before
    // falling back to browser chrome or giving up — do not skip the page content.
    const huntLabels = huntLabelsFromInstruction(step.instruction ?? step.description)
    /** `seen` is the latest observation when nothing was done since; it saves reading the screen twice. */
    const scrollListing = async (direction: "up" | "down", amount: number, seen?: Observation): Promise<Observation> => {
      const listed = seen ?? await driver.observe()
      const hosts = flatten(listed.root).filter(node => node.scrollable === true || node.role === "scrollview")
      const host = hosts.sort((a, b) => ((b.bounds?.width ?? 0) * (b.bounds?.height ?? 0)) - ((a.bounds?.width ?? 0) * (a.bounds?.height ?? 0)))[0]
      await driver.perform({
        type: "scroll",
        direction,
        amount,
        ...(host ? { target: { snapshotId: listed.snapshotId, elementId: host.id } } : {}),
      })
      return driver.observe()
    }
    if (notFound && huntLabels.length && attempt <= ctx.maxAttempts) {
      let observation = await driver.observe()
      // Every quoted label must be present. A collection heading that is already on screen
      // must not cancel the hunt for a record that is still outside the rendered window.
      if (!screenHasAllLabels(observation.root, huntLabels)) {
        const scrolls = Math.min(5, 2 + attempt)
        for (let i = 0; i < scrolls; i++) {
          observation = await scrollListing("down", 0.55, observation)
          if (screenHasAllLabels(observation.root, huntLabels)) {
            current.recoveries = [...current.recoveries, `scrolled to find ${huntLabels[0]}`]
            ctx.log({ type: "recover", step: step.index, message: `scroll-hunt found "${huntLabels[0]}" after ${i + 1} scroll(s)` })
            return new Command({ update: { attempt, observation, current, proposal: null }, goto: resumeAfterHunt })
          }
        }
        current.recoveries = [...current.recoveries, `scroll-hunt missed ${huntLabels.slice(0, 3).join("|")}`]
        // A recycled list often returns from a detail at the top, or leaves the hunt below the
        // record. Restore the start of the list, then hunt down again — bounded.
        for (let up = 0; up < 6; up++) observation = await scrollListing("up", 0.9, observation)
        observation = await driver.observe()
        for (let i = 0; i < 8; i++) {
          if (screenHasAllLabels(observation.root, huntLabels)) {
            current.recoveries = [...current.recoveries, `restored the list and found ${huntLabels[0]}`]
            return new Command({ update: { attempt, observation, current, proposal: null }, goto: resumeAfterHunt })
          }
          observation = await scrollListing("down", 0.55)
        }
      }
    } else if (attempt === 2 && notFound) {
      await scrollListing("down", 0.5)
    } else {
      await new Promise(resolve => setTimeout(resolve, 800))
    }
    const observation = await driver.observe()
    return new Command({ update: { attempt, observation, current, proposal: null }, goto: resumeAfterHunt })
  }

  const guidance = async (state: RunStateValue) => {
    const step = stepAt(state.stepIndex)
    const request: HumanRequest = { kind: "guidance", stepIndex: state.stepIndex, description: step.description, problem: state.lastError ?? "could not plan this step", screen: state.observation?.app.location ?? "" }
    const answer = interrupt(request) as HumanResponse
    if (answer.kind !== "guidance") return new Command({ goto: "askGuidance" })
    const current = { ...state.current ?? newReport(step) }
    if (answer.abort) return new Command({ update: { current: { ...current, status: "incomplete", error: "aborted by tester" }, stopReason: "aborted by tester" }, goto: "advance" })
    if (answer.skip || !answer.text.trim()) {
      current.status = "skipped"
      current.error = `skipped by tester: ${state.lastError ?? ""}`
      return new Command({ update: { current }, goto: "advance" })
    }
    ctx.log({ type: "info", step: step.index, message: `guidance: ${answer.text}` })
    const observation = await driver.observe()
    return new Command({ update: { guidance: answer.text, attempt: 0, observation, current }, goto: "plan" })
  }

  const targetSelect = async (state: RunStateValue) => {
    const observation = state.observation!
    const step = stepAt(state.stepIndex)
    const current = { ...state.current!, preObservation: state.current?.preObservation ?? observation }
    // Recover the ambiguous query from lastError detail when possible; otherwise from step.spec/instruction parse.
    const instruction = step.instruction ?? step.description
    const parsed = step.spec
      ? { spec: step.spec }
      : instruction
        ? parseInstruction(instruction, step.data)
        : undefined
    const query = (parsed?.spec as Record<string, unknown> | undefined)?.target as ElementQuery | undefined
      ?? (step.spec as Record<string, unknown> | undefined)?.target as ElementQuery | undefined
    if (!query) {
      current.status = "incomplete"
      current.error = "ambiguous target but no query available for human selection"
      return new Command({ update: { current }, goto: "advance" })
    }
    const match = resolveQuery(observation.root, query)
    const candidates = !match.ok && match.reason === "ambiguous" ? match.candidates : queryAll(observation.root, query)
    if (candidates.length < 2) {
      return new Command({ update: { current, lastError: state.lastError }, goto: "recover" })
    }
    const request: HumanRequest = {
      kind: "targetSelection",
      stepIndex: state.stepIndex,
      description: step.description,
      querySummary: describeQuery(query),
      candidates: candidates.slice(0, 12).map(node => {
        const ancestors = findAncestors(observation.root, node.id)
        const container = ancestors.slice().reverse().find(a => ["dialog", "form", "region", "group", "section", "list", "navigation"].includes(a.role))
        return {
          elementId: node.id,
          role: node.role,
          name: labelOf(node) || node.text || node.testId || node.id,
          container: container ? `${container.role}${container.name ? ` "${container.name}"` : ""}` : undefined,
          testId: node.testId,
        }
      }),
      screenshotPath: observation.screenshot?.path,
    }
    const answer = interrupt(request) as HumanResponse
    if (answer.kind !== "targetSelection" || answer.skip || !answer.selectedElementId) {
      current.status = "incomplete"
      current.error = "ambiguous target was not resolved by a human"
      return new Command({ update: { current }, goto: "advance" })
    }
    if (!findNode(observation.root, answer.selectedElementId)) {
      current.status = "incomplete"
      current.error = `selected element ${answer.selectedElementId} is no longer in the current snapshot`
      return new Command({ update: { current }, goto: "advance" })
    }
    const baseSpec = (parsed?.spec ?? step.spec ?? { type: "tap", target: query }) as ActionSpec
    const action = reportSafeAction(
      { ...baseSpec, target: { snapshotId: observation.snapshotId, elementId: answer.selectedElementId } } as Action,
      observation,
    )
    const proposal: Proposal = {
      action,
      summary: summarize(action, observation) + " (human-selected target)",
      plannedBy: "human",
    }
    ctx.log({ type: "plan", step: step.index, message: `${proposal.summary}` })
    return new Command({ update: { current, proposal, lastError: null }, goto: "admit" })
  }

  const humanWait = async (state: RunStateValue) => {
    const step = stepAt(state.stepIndex)
    const request: HumanRequest = { kind: "humanAction", stepIndex: state.stepIndex, actionKind: step.human!.kind, instructions: step.human!.instructions }
    if (!ctx.interactive) {
      return new Command({ update: { current: { ...state.current!, status: "blocked", error: `needs a person: ${step.human!.instructions}` } }, goto: "advance" })
    }
    const answer = interrupt(request) as HumanResponse
    const current = { ...state.current!, plannedBy: "human" as const }
    if (answer.kind !== "humanAction" || !answer.done) {
      return new Command({ update: { current: { ...current, status: "blocked", error: "human action not completed" } }, goto: "advance" })
    }
    current.approvals = [...current.approvals, { decision: "approved", source: "human", risk: "reversible", at: now(), note: answer.note ?? "done" }]
    return new Command({ update: { current, proposal: null }, goto: "verify" })
  }

  const advance = async (state: RunStateValue) => {
    const current = { ...state.current!, endedAt: now() }
    ctx.log({ type: "step-end", step: current.index, message: current.status })
    const next = state.stepIndex + 1
    const soft = stepAt(state.stepIndex).continueOnFailure && current.status !== "blocked"
    const stop = state.stopReason ?? (!soft && ["failed", "blocked", "skipped"].includes(current.status) ? `stopped after step ${current.index + 1} ${current.status}` : null)
    const reset = { steps: [current], current: null, proposal: null, guidance: null, lastError: null, attempt: 0, stepIndex: next, stopReason: stop }
    if (stop || next >= ir.steps.length) return new Command({ update: reset, goto: "finish" })
    return new Command({ update: reset, goto: "plan" })
  }

  const finish = async () => ({})

  return new StateGraph(RunState)
    .addNode("setup", setup, { ends: ["observe", "finish"] })
    .addNode("observe", observe, { ends: ["plan", "finish", "deviceGate"] })
    .addNode("deviceGate", deviceGate, { ends: ["observe", "finish"] })
    .addNode("plan", plan, { ends: ["admit", "recover", "humanWait", "verify", "deviceGate", "targetSelect"] })
    .addNode("admit", admit, { ends: ["execute", "approval", "sensitiveInput", "advance", "recover"] })
    .addNode("approval", approval, { ends: ["execute", "plan", "advance", "approval"] })
    .addNode("sensitiveInput", sensitiveInput, { ends: ["verify", "advance"] })
    .addNode("targetSelect", targetSelect, { ends: ["admit", "advance", "recover"] })
    .addNode("execute", execute, { ends: ["verify", "recover", "advance"] })
    .addNode("verify", verify, { ends: ["advance"] })
    .addNode("recover", recover, { ends: ["plan", "askGuidance", "advance"] })
    .addNode("askGuidance", guidance, { ends: ["plan", "advance", "askGuidance"] })
    .addNode("humanWait", humanWait, { ends: ["verify", "advance"] })
    .addNode("advance", advance, { ends: ["plan", "finish"] })
    .addNode("finish", finish)
    .addEdge(START, "setup")
    .addEdge("finish", END)
}
