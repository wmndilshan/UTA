import type { ActionSpec, Assertion, ElementQuery } from "@uta/core"

/**
 * Deterministic reading of common plain-language steps ("Tap \"Sign in\"",
 * "Enter \"a@b.c\" into Email", "Scroll down"). It runs before any model, so
 * routine cases cost nothing and give the same plan every time. Anything it
 * cannot read is left to the model planner or a person.
 */
const QUOTED = /["“'‘]([^"”'’]+)["”'’]/

const ROLE_WORDS: Record<string, string> = {
  button: "button", link: "link", tab: "tab", "menu item": "menuitem", checkbox: "checkbox",
  switch: "switch", toggle: "switch", radio: "radio", option: "radio", field: "textbox", input: "textbox", textbox: "textbox",
}

function queryFrom(phrase: string): ElementQuery | undefined {
  let text = phrase.trim().replace(/[.!]+$/, "")
  const quoted = text.match(QUOTED)?.[1]
  let role: string | undefined
  const roleMatch = text.match(/\s+(button|link|tab|menu item|checkbox|radio|option|switch|toggle|field|input|textbox)$/i)
  if (roleMatch) {
    role = ROLE_WORDS[roleMatch[1]!.toLowerCase()]
    text = text.slice(0, roleMatch.index)
  }
  const testId = text.match(/(?:test ?id|testid|id)\s*[=:]?\s*["']?([\w.:/-]+)["']?/i)?.[1]
  if (testId && /\b(test ?id|testid)\b/i.test(text)) return { testId }
  const label = (quoted ?? text.replace(/^(?:on\s+)?(?:the\s+)?/i, "")).trim()
  if (!label) return undefined
  // Field labels ("Email") are matched loosely; button labels exactly when quoted.
  if (role === "textbox") return { role: "textbox", text: label }
  return quoted ? { ...(role ? { role } : {}), name: label } : { ...(role ? { role } : {}), text: label }
}

export interface ParsedInstruction {
  spec: ActionSpec
  /** For text queries, a looser fallback when the exact name is absent. */
  fallback?: ActionSpec
}

export function parseInstruction(instruction: string, data?: string | Record<string, string>): ParsedInstruction | undefined {
  const step = instruction.trim()
  const value = typeof data === "string" ? data : undefined
  let match: RegExpMatchArray | null

  if ((match = step.match(/^(?:open|go to|navigate to|visit|load)\s+(?:the\s+)?(?:url\s+|page\s+)?["']?((?:https?:\/\/|\/)\S*?)["']?\.?$/i))) {
    return { spec: { type: "navigate", url: match[1]! } }
  }
  if ((match = step.match(/^(?:open|deep ?link(?: to)?)\s+["']?([a-z][\w+.-]*:\/\/\S+?)["']?$/i))) {
    return { spec: { type: "openDeepLink", url: match[1]! } }
  }
  if (/^(?:launch|open|start|relaunch)\s+(?:the\s+)?app(?:lication)?\b/i.test(step)) {
    return { spec: { type: "launchApp", reset: /\b(fresh|clean|reset|clear)\b/i.test(step) } }
  }
  if (/^(?:close|quit|kill|terminate)\s+(?:the\s+)?app/i.test(step)) return { spec: { type: "terminateApp" } }
  if (/^(?:go back|navigate back|press back|tap back|back)\b/i.test(step)) return { spec: { type: "back" } }
  if (/^(?:hide|dismiss|close)\s+(?:the\s+)?keyboard/i.test(step)) return { spec: { type: "hideKeyboard" } }
  if ((match = step.match(/^scroll\s+(up|down|left|right)(?:\s+(?:in|on)\s+(.+))?/i))) {
    const target = match[2] ? queryFrom(match[2]) : undefined
    return { spec: { type: "scroll", direction: match[1]!.toLowerCase() as "up", amount: 0.6, ...(target ? { target } : {}) } }
  }
  if ((match = step.match(/^swipe\s+(up|down|left|right)/i))) return { spec: { type: "swipe", direction: match[1]!.toLowerCase() as "up" } }
  if ((match = step.match(/^wait(?:\s+for)?\s+(\d+(?:\.\d+)?)\s*(ms|milliseconds?|s|secs?|seconds?)\b/i))) {
    const amount = Number(match[1])
    return { spec: { type: "wait", ms: Math.round(/^ms|milli/i.test(match[2]!) ? amount : amount * 1000) } }
  }
  if ((match = step.match(/^press\s+(?:the\s+)?(enter|return|tab|escape|esc|home|search|back)\b(?:\s+key)?/i))) {
    const key = match[1]!.toLowerCase()
    if (key === "back") return { spec: { type: "back" } }
    return { spec: { type: "pressKey", key: key === "return" ? "Enter" : key[0]!.toUpperCase() + key.slice(1) } }
  }
  // type "text" into <field>   |   enter <field> as "text"   |   enter <field> (value from data)
  if ((match = step.match(/^(?:type|enter|input|fill(?:\s+in)?|write)\s+["“']([^"”']*)["”']\s+(?:in|into|on)\s+(?:the\s+)?(.+?)$/i))) {
    const target = queryFrom(`${match[2]!.replace(/\s+(?:field|box|input)$/i, "")} field`)
    if (target) return { spec: { type: "typeText", target, text: match[1]!, clear: true, submit: false } }
  }
  if ((match = step.match(/^(?:type|enter|input|fill(?:\s+in)?)\s+(?:the\s+|an?\s+|your\s+)?(.+?)(?:\s+(?:as|with|=)\s+["“']([^"”']*)["”'])?$/i))) {
    const text = match[2] ?? value
    const target = queryFrom(`${match[1]!.replace(/\s+(?:field|box|input)$/i, "")} field`)
    if (text !== undefined && target) return { spec: { type: "typeText", target, text, clear: true, submit: false } }
  }
  if ((match = step.match(/^(?:clear)\s+(?:the\s+)?(.+?)(?:\s+field)?$/i))) {
    const target = queryFrom(`${match[1]} field`)
    if (target) return { spec: { type: "clearText", target } }
  }
  if (/^(?:close|dismiss|hide)\s+(?:the\s+|any\s+)?(?:pop-?up|modal|overlay|notice|banner|announcement)s?\b/i.test(step)) {
    return { spec: { type: "dismissOverlay", escape: true } }
  }
  if ((match = step.match(/^(accept|confirm|dismiss|cancel)\s+(?:the\s+)?(?:next\s+)?(?:dialog|alert|confirm(?:ation)?|prompt)(?:\s+(?:with|and enter)\s+["“']([^"”']*)["”'])?/i))) {
    return { spec: { type: "handleNextDialog", accept: /^(accept|confirm)/i.test(match[1]!), ...(match[2] !== undefined ? { promptText: match[2] } : {}) } }
  }
  if ((match = step.match(/^(?:hover|mouse ?over)\s+(?:over\s+|on\s+)?(.+)$/i))) {
    const target = queryFrom(match[1]!)
    if (target) return { spec: { type: "hover", target } }
  }
  if ((match = step.match(/^(?:upload|attach)\s+["“']([^"”']+)["”']\s+(?:to|into|in|using)\s+(?:the\s+)?(.+)$/i))) {
    const target = queryFrom(match[2]!)
    if (target) return { spec: { type: "uploadFile", target, files: match[1]!.split(/\s*,\s*/) } }
  }
  if ((match = step.match(/^(?:select|choose|pick)\s+["“']([^"”']+)["”']\s+(?:in|from)\s+(?:the\s+)?(.+)$/i))) {
    const target = queryFrom(match[2]!)
    if (target) return { spec: { type: "selectOption", target, option: match[1]! } }
  }
  if ((match = step.match(/^(?:long[- ]?press|press and hold)\s+(?:on\s+)?(.+)$/i))) {
    const target = queryFrom(match[1]!)
    if (target) return { spec: { type: "longPress", target, durationMs: 800 } }
  }
  if ((match = step.match(/^double[- ]?(?:tap|click)\s+(?:on\s+)?(.+)$/i))) {
    const target = queryFrom(match[1]!)
    if (target) return { spec: { type: "doubleTap", target } }
  }
  if ((match = step.match(/^(?:tap|click|press|select|choose|open|toggle|check|uncheck)\s+(?:on\s+)?(.+)$/i))) {
    const target = queryFrom(match[1]!)
    if (!target) return undefined
    const fallback: ActionSpec | undefined = target.name ? { type: "tap", target: { text: target.name } } : undefined
    return { spec: { type: "tap", target }, fallback }
  }
  return undefined
}

/**
 * Turns an expected result into deterministic assertions when it is explicit
 * enough. Returns `complete: false` when part of the sentence still needs a judge.
 */
export function parseExpectation(expected: string): { assertions: Assertion[]; complete: boolean } {
  const assertions: Assertion[] = []
  const text = expected.trim()
  const quoted = [...text.matchAll(/["“]([^"”]+)["”]/g)].map(match => match[1]!)
  const negative = /\b(not|no longer|disappears?|hidden|gone|absent)\b/i.test(text)
  for (const value of quoted) {
    if (/^\//.test(value) || /^https?:/.test(value)) assertions.push({ kind: "locationMatches", pattern: escapeRegExp(value) })
    else if (negative) assertions.push({ kind: "notVisible", query: { text: value } })
    else assertions.push({ kind: "textContains", text: value })
  }
  if (/\b(no|without)\s+(crash|crashes|errors?)\b|does(?:n't| not)\s+crash/i.test(text)) assertions.push({ kind: "noCrash" })
  const url = text.match(/\b(?:url|page|location|path)\s+(?:is|contains|matches|should be)\s+(\S+)/i)?.[1]
  if (url && !quoted.includes(url)) assertions.push({ kind: "locationMatches", pattern: escapeRegExp(url.replace(/["'.]+$/, "")) })
  // Sentences that only name quoted text ("“Welcome” is shown") are fully covered.
  const residue = text.replace(/["“][^"”]+["”]/g, "").replace(/\b(is|are|should|be|shown|displayed|visible|appears?|the|a|an|text|message|label|page|screen|and|no|not|longer|crash(es)?|errors?|url|contains|matches|location|path)\b/gi, "").replace(/[^a-z]/gi, "")
  const complete = assertions.length > 0 && residue.length < 4
  return { assertions, complete }
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
}
