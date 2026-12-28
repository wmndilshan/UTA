import { z } from "zod"
import type { Action, ActionSpec } from "./action"
import type { Observation, UiNode } from "./ui"
import { findNode, labelOf, visibleText } from "./ui"
import { primaryLabel } from "./semantics"

/** Risk tiers from the iOS DeviceControlPolicy. */
export const Risk = z.enum(["readOnly", "reversible", "destructive"])
export type Risk = z.infer<typeof Risk>

export const RunMode = z.enum(["auto", "review-destructive", "step-by-step"])
export type RunMode = z.infer<typeof RunMode>

const DESTRUCTIVE_WORDS = /\b(delete|remove|erase|destroy|log ?out|sign ?out|uninstall|reset|wipe|pay|purchase|buy now|place order|confirm order|transfer|send money|deactivate|close account|unsubscribe|restart|reboot|shut ?down|power off|factory|format|clear (?:data|cache|storage|history)|revoke|disable|uninstall updates|install|update now)\b/i

const GENERIC_CONFIRM_WORDS = /^(confirm|continue|yes|ok|proceed|submit|accept|agree)$/i

const READ_ONLY_TYPES = new Set<Action["type"]>([
  "wait",
  "waitFor",
  "scroll",
  "swipe",
  "hideKeyboard",
  "hover",
  "handleNextDialog",
  "dismissOverlay",
  "reload",
  "goForward",
])

export function isDestructiveLabel(label: string): boolean {
  return DESTRUCTIVE_WORDS.test(label)
}

/** Labels that change stored state even when they are not on the destructive-word list. */
const MUTATING_WORDS =
  /\b(save|submit|update|create|add|approve|reject|publish|unpublish|favorite|favourite|unfavorite|unfavourite|like|unlike|follow|unfollow|edit|archive|restore|upload|import|invite|assign|apply|share|toggle|enable|disable)\b/i

const READ_ONLY_CONTROL =
  /\b(open|view|details?|preview|show|back|close|cancel|search|filter|sort|load\s*more|show\s*more|see\s*more|view\s*more|next|previous|older|newer|more)\b/i

const SEARCH_FIELD = /\b(search|filter|find|query|look\s*up)\b/i

const READ_ONLY_ACTION_TYPES = new Set<Action["type"]>([
  ...READ_ONLY_TYPES,
  "back",
  "navigate",
  "launchApp",
  "terminateApp",
  "pressKey",
  "openDeepLink",
])

export interface ReadOnlyDecision {
  allow: boolean
  reason: string
}

/**
 * Whether an action may run while the objective forbids changing application state.
 * Unknown or potentially mutating controls fail closed: a human approval does not widen
 * a read-only authorization.
 */
export function readOnlyDecision(
  action: Action | ActionSpec,
  element?: UiNode,
  observation?: Observation,
): ReadOnlyDecision {
  if (action.type === "launchApp" && action.reset) {
    return { allow: false, reason: "launchApp with reset clears application data" }
  }
  if (action.type === "evaluateScript" && action.readOnly === false) {
    return { allow: false, reason: "a mutating script is not allowed in a read-only session" }
  }
  if (action.type === "clearStorage" || action.type === "uploadFile" || action.type === "drag" || action.type === "clearText") {
    return { allow: false, reason: `${action.type} can change application state` }
  }
  if (action.type === "tapPoint") {
    return { allow: false, reason: "a coordinate tap has no observed control to prove it is read-only" }
  }
  if (READ_ONLY_ACTION_TYPES.has(action.type) && action.type !== "pressKey") {
    return { allow: true, reason: `${action.type} does not write application data` }
  }
  if (action.type === "pressKey") {
    const key = action.key.toLowerCase()
    if (["escape", "back", "tab", "arrowup", "arrowdown", "arrowleft", "arrowright", "home", "end"].includes(key)) {
      return { allow: true, reason: `pressKey ${action.key} is navigation` }
    }
    return { allow: false, reason: `pressKey ${action.key} is not a known read-only key` }
  }
  if (action.type === "typeText") {
    if (!element) return { allow: false, reason: "typing needs the observed field to prove it is a search or filter" }
    const descriptor = `${labelOf(element)} ${element.placeholder ?? ""} ${element.role}`
    if (element.role === "searchbox" || SEARCH_FIELD.test(descriptor)) {
      return { allow: true, reason: "typing into a search or filter field" }
    }
    return { allow: false, reason: `typing into "${labelOf(element) || element.role}" may change stored data` }
  }
  if (action.type === "selectOption") {
    if (!element) return { allow: false, reason: "selecting an option needs the observed control" }
    const descriptor = `${labelOf(element)} ${element.role}`
    if (SEARCH_FIELD.test(descriptor) || /\b(sort|filter|show|status|view)\b/i.test(descriptor)) {
      return { allow: true, reason: "selecting a read-only filter or sort option" }
    }
    return { allow: false, reason: `selectOption on "${labelOf(element) || element.role}" may change stored data` }
  }
  if (action.type === "tap" || action.type === "doubleTap" || action.type === "longPress") {
    if (!element) return { allow: false, reason: "a tap needs the observed control to prove it is read-only" }
    return tapReadOnly(element, observation)
  }
  if (action.type === "hover" || action.type === "handleNextDialog" || action.type === "dismissOverlay") {
    return { allow: true, reason: `${action.type} inspects or dismisses without writing` }
  }
  return { allow: false, reason: `${action.type} is not a known read-only action` }
}

function tapReadOnly(element: UiNode, observation?: Observation): ReadOnlyDecision {
  const label = primaryLabel(element) || labelOf(element)
  if (isDestructiveLabel(label)) {
    return { allow: false, reason: `"${label}" is a state-changing control` }
  }
  if (element.role === "switch" || element.role === "checkbox" || element.role === "radio") {
    return { allow: false, reason: `toggling a ${element.role} can persist a setting` }
  }
  // A navigation entry may be named after the section it opens ("Publish & sync") without
  // itself performing that write. Buttons with the same words stay blocked below.
  if (element.role === "link" || element.role === "tab" || element.role === "menuitem") {
    return { allow: true, reason: `${element.role} "${label}" is navigation` }
  }
  if (MUTATING_WORDS.test(label)) {
    return { allow: false, reason: `"${label}" is a state-changing control` }
  }
  if (READ_ONLY_CONTROL.test(label)) {
    return { allow: true, reason: `"${label}" is a read-only control` }
  }
  // A record container a person taps to open its detail: several readable values, not a caption
  // that names a write. Nested Save/Delete stay blocked by the mutating-label check above.
  if (element.clickable && (element.role === "button" || element.role === "listitem" || element.role === "article" || element.role === "row" || element.role === "generic")) {
    const values = visibleText(element).split("\n").map(line => line.trim()).filter(Boolean)
    if (values.length >= 2 || (label && label.length >= 28)) {
      return { allow: true, reason: "opening a record container is read-only navigation" }
    }
  }
  if (observation) {
    const node = findNode(observation.root, element.id)
    if (node && (node.role === "link" || node.href)) return { allow: true, reason: "following a link is read-only navigation" }
  }
  return { allow: false, reason: `"${label || element.role}" is not a known read-only action` }
}

/** Fields whose contents must be entered by a person and never logged by UTA. */
export function isSensitiveField(element?: UiNode): boolean {
  if (!element) return false
  const descriptor = [element.nativeClass, element.name, element.placeholder, element.testId, element.resourceId]
    .filter(Boolean).join(" ").toLowerCase()
  return element.nativeClass?.toLowerCase() === "password" ||
    /password|passcode|pin|one[- ]?time|otp|security code|cvv|cvc|verification code|secret|token/.test(descriptor)
}

export interface RiskContext {
  container?: UiNode
  dialogTitle?: string
  screenLocation?: string
  surroundingText?: string
}

/**
 * Classifies an action. The element (when known) and its container context matter:
 * tapping "Delete account" or tapping a generic "Confirm" / "Continue" button inside
 * a destructive confirmation dialog is destructive even though tapping in general is reversible.
 */
export function classifyRisk(
  action: Action | ActionSpec,
  element?: UiNode,
  declared?: Risk,
  context?: RiskContext
): Risk {
  let risk: Risk = READ_ONLY_TYPES.has(action.type) ? "readOnly" : "reversible"
  if (action.type === "launchApp" && action.reset) risk = "destructive"
  if (action.type === "clearStorage") risk = "destructive"
  if (action.type === "evaluateScript") risk = action.readOnly !== false ? "readOnly" : "destructive"
  if (element) {
    const elementLabel = `${labelOf(element)} ${element.testId ?? ""}`
    if (isDestructiveLabel(elementLabel)) {
      risk = "destructive"
    } else if (GENERIC_CONFIRM_WORDS.test(labelOf(element).trim())) {
      const contextText = [
        context?.dialogTitle,
        context?.surroundingText,
        context?.container ? visibleText(context.container) : "",
      ].filter(Boolean).join(" ")
      if (contextText && isDestructiveLabel(contextText)) {
        risk = "destructive"
      }
    }
  }
  if (action.type === "typeText" && action.submit && element && isDestructiveLabel(labelOf(element))) risk = "destructive"
  // A coordinate tap has no element; judge it by what the planner said it is tapping.
  if (action.type === "tapPoint" && isDestructiveLabel(action.reason)) risk = "destructive"
  // A case author may raise risk but never lower it (iOS rule: models fill values, never drop gates).
  if (declared && rank(declared) > rank(risk)) risk = declared
  return risk
}

function rank(risk: Risk): number {
  return risk === "readOnly" ? 0 : risk === "reversible" ? 1 : 2
}

export type ApprovalDecision = "allow" | "ask" | "deny"

export function decideApproval(risk: Risk, mode: RunMode, options: { allowDestructive?: boolean } = {}): ApprovalDecision {
  if (risk === "readOnly") return "allow"
  if (mode === "step-by-step") return "ask"
  if (risk === "reversible") return "allow"
  if (options.allowDestructive) return "allow"
  // Unattended runs cannot ask a person, so destructive steps are refused, not guessed.
  return mode === "auto" ? "deny" : "ask"
}
