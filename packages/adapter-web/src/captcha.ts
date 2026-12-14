import type { Page } from "playwright"

export interface CaptchaDetectionResult {
  detected: boolean
  reason?: string
}

export const CAPTCHA_URL_PATTERNS = /captcha|validateCaptcha|challenge|bot-detection|\/waf\/|\/distil_r_captcha/i
export const CAPTCHA_TITLE_PATTERNS = /captcha|bot-check|security-check|just a moment|ddos-guard|attention required/i
export const CAPTCHA_TEXT_PATTERNS = /prove you(?:'|’)re human|robot check|verify you are human|i(?:'|’)m not a robot|security challenge|press and hold/i

export async function detectWebCaptcha(page: Page): Promise<CaptchaDetectionResult> {
  const url = page.url()
  if (CAPTCHA_URL_PATTERNS.test(url)) {
    return { detected: true, reason: `URL indicates CAPTCHA/bot challenge: ${url}` }
  }

  const title = (await page.title().catch(() => "")).toLowerCase()
  if (CAPTCHA_TITLE_PATTERNS.test(title)) {
    return { detected: true, reason: `Page title indicates CAPTCHA/bot challenge: ${title}` }
  }

  const domCheck = await page.evaluate(() => {
    try {
      const selectors = [
        "iframe[src*='recaptcha']",
        "iframe[src*='hcaptcha']",
        "iframe[src*='turnstile']",
        "iframe[src*='challenges.cloudflare']",
        ".g-recaptcha",
        ".h-captcha",
        ".cf-turnstile",
        "#cf-challenge-running",
        "#challenge-form",
        "[data-sitekey]",
      ]
      for (const sel of selectors) {
        const el = document.querySelector(sel)
        if (el) {
          const rect = el.getBoundingClientRect()
          if (rect.width > 0 && rect.height > 0) {
            return { hasWidget: true, widget: sel }
          }
        }
      }
      const bodyText = (document.body?.innerText || "").slice(0, 5000)
      return { hasWidget: false, widget: "", bodyText }
    } catch {
      return { hasWidget: false, widget: "", bodyText: "" }
    }
  }).catch(() => ({ hasWidget: false, widget: "", bodyText: "" }))

  if (domCheck.hasWidget && domCheck.widget) {
    return { detected: true, reason: `CAPTCHA widget found on page: ${domCheck.widget}` }
  }

  if (domCheck.bodyText && CAPTCHA_TEXT_PATTERNS.test(domCheck.bodyText)) {
    return { detected: true, reason: "CAPTCHA challenge text detected in page content" }
  }

  return { detected: false }
}
