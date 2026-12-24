/**
 * Finds a visible close / dismiss control inside an overlay layer and clicks it.
 * Selector list adapted from browser-agent's dismiss tool.
 * Only a control that belongs to an overlay is clicked: a "Skip" or "Continue shopping"
 * button in the page itself is page content, however safe its label looks. When nothing
 * is open the caller falls back to Escape.
 * Consent "accept cookies" is last-resort only when force=true.
 * A string, not a function, so tsx's __name helpers never reach the page.
 */
export const DISMISS_OVERLAY_SCRIPT = `((force) => {
  const selectors = [
    "[aria-label*='close' i]", "[aria-label*='dismiss' i]", "[title*='close' i]", "[data-dismiss]", "[data-bs-dismiss]",
    ".btn-close", ".close", "[class*='modal-close']", "[class*='close-button']", "[class*='closeButton']", "[class*='popup-close']", "[class*='dismiss']",
    "[class*='newsletter'] button[class*='close']", "[id*='newsletter'] button[class*='close']"
  ]
  const forceOnly = [
    "#onetrust-accept-btn-handler", "#accept-recommended-btn-handler", ".css-dismiss",
    "[aria-label*='Accept cookies' i]", "[aria-label*='accept cookies' i]",
    "button[id*='cookie' i]", "button[class*='cookie' i]"
  ]
  const safeLabels = /^(dismiss|close|not now|no,? thanks|maybe later|later|skip|continue shopping|continue without (signing|sign) ?in|got it|ok,? thanks|no thanks)$/i
  const visible = el => { const r = el.getBoundingClientRect(); const s = getComputedStyle(el); return r.width > 0 && r.height > 0 && s.visibility !== "hidden" && s.display !== "none" }
  const inOverlay = el => {
    for (let n = el; n && n !== document.body; n = n.parentElement) {
      const s = getComputedStyle(n)
      const cls = typeof n.className === "string" ? n.className : ""
      if (n.tagName === "DIALOG" || n.getAttribute("role") === "dialog" || n.getAttribute("aria-modal") === "true" || /modal|popup|overlay|lightbox|dialog|cookie|consent|banner|interstitial|newsletter|toast|snackbar/i.test(cls) || s.position === "fixed") return true
    }
    return false
  }
  const glyphs = [...document.querySelectorAll("button, [role=button], a, span, div, i")].filter(el => el.children.length === 0 && /^([×✕✖xX]|close|dismiss)$/i.test((el.textContent || "").trim()))
  const labeled = [...document.querySelectorAll("button, [role=button], a, input[type=button], input[type=submit]")].filter(el => safeLabels.test((el.textContent || el.getAttribute("value") || el.getAttribute("aria-label") || "").trim()))
  const candidates = [
    ...selectors.flatMap(sel => [...document.querySelectorAll(sel)]),
    ...glyphs,
    ...labeled,
    ...(force ? forceOnly.flatMap(sel => [...document.querySelectorAll(sel)]) : []),
  ]
  const dismissed = []
  for (const el of candidates) {
    if (visible(el) && inOverlay(el)) {
      el.click()
      const desc = (el.getAttribute("aria-label") || el.textContent || (typeof el.className === "string" && el.className) || el.tagName).toString().replace(/\\s+/g, " ").trim().slice(0, 80)
      dismissed.push(desc)
      if (!force) return desc
    }
  }
  return dismissed.length > 0 ? dismissed.join(", ") : null
})`
