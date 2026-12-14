import type { Page } from "playwright"
import type { TypingMode } from "@uta/core"

const DELAYS: Record<TypingMode, [number, number]> = {
  slow: [70, 180],
  normal: [25, 90],
  fast: [5, 25],
  email: [20, 70],
  password: [20, 75],
  search: [30, 110],
}

function randInt(min: number, max: number): number {
  return Math.floor(Math.random() * (max - min + 1)) + min
}

/** Character-by-character typing with human-like delays (ported from browser-agent). */
export async function humanType(page: Page, value: string, mode: TypingMode = "normal"): Promise<void> {
  const chars = Array.from(value)
  if (!chars.length) return
  const [minDelay, maxDelay] = DELAYS[mode]
  for (let i = 0; i < chars.length; i++) {
    const char = chars[i]!
    const nextChar = chars[i + 1]
    await page.keyboard.type(char, { delay: randInt(minDelay, maxDelay) })
    const isAlphaNum = /[a-zA-Z0-9]/.test(char)
    const nextIsAlphaNum = nextChar ? /[a-zA-Z0-9]/.test(nextChar) : false
    if (isAlphaNum && nextIsAlphaNum && Math.random() < 0.18) {
      await new Promise(resolve => setTimeout(resolve, randInt(15, 45)))
    }
  }
}
