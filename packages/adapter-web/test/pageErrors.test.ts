import { describe, expect, it } from "vitest"
import { classifyPageError, formatPageError } from "../src/pageErrors"

describe("pageerror classification", () => {
  it("treats network fetch noise as transient", () => {
    expect(classifyPageError("Failed to fetch")).toBe("transient")
    expect(classifyPageError("NetworkError when attempting to fetch resource.")).toBe("transient")
    expect(classifyPageError("ResizeObserver loop limit exceeded")).toBe("transient")
    expect(classifyPageError("Loading chunk 5 failed")).toBe("transient")
  })

  it("keeps real exceptions fatal", () => {
    expect(classifyPageError("TypeError: Cannot read properties of null")).toBe("fatal")
    expect(classifyPageError("Uncaught ReferenceError: x is not defined")).toBe("fatal")
  })

  it("routes formatted lines to the right signal bucket", () => {
    expect(formatPageError("Failed to fetch")).toMatchObject({ bucket: "consoleErrors" })
    expect(formatPageError("TypeError: boom")).toMatchObject({ bucket: "crashes" })
  })
})
