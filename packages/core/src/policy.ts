import { z } from "zod"
import type { Action, ActionSpec } from "./action"
import type { UiNode } from "./ui"
import { labelOf, visibleText } from "./ui"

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
