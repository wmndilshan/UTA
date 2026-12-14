import type { Page } from "playwright"

// Playwright waits for document.fonts.ready inside screenshot(). A font that never
// finishes loading consumes the whole timeout, and the capture itself never runs.
process.env.PW_TEST_SCREENSHOT_NO_FONTS_READY ??= "1"

type ShotOptions = NonNullable<Parameters<Page["screenshot"]>[0]>

/** Viewport (or clipped) PNG that does not block on web fonts or CSS animations. */
export async function captureViewport(page: Page, options: ShotOptions = {}): Promise<Buffer> {
  const shot = () =>
    page.screenshot({
      type: "png",
      animations: "disabled",
      caret: "hide",
      timeout: 10_000,
      ...options,
      fullPage: options.fullPage ?? false,
    })

  try {
    return await shot()
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    if (!/Timeout/i.test(message)) throw error
    return await shot()
  }
}
