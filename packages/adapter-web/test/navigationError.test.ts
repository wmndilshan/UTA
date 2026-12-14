import { describe, expect, it } from "vitest"
import { isNavigationError } from "../src/navigationError"

describe("isNavigationError", () => {
  it("detects playwright navigation teardown messages", () => {
    expect(isNavigationError(new Error("Execution context was destroyed, most likely because of a navigation"))).toBe(true)
    expect(isNavigationError(new Error("frame was detached"))).toBe(true)
    expect(isNavigationError("Target page, context or browser has been closed")).toBe(true)
  })

  it("ignores unrelated failures", () => {
    expect(isNavigationError(new Error("Timeout 8000ms exceeded"))).toBe(false)
    expect(isNavigationError(null)).toBe(false)
  })
})
