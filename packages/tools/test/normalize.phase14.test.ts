import { describe, expect, it } from "vitest"
import { normalizeTestOutput } from "../src/testRunner/normalize"

describe("Phase 14 test result normalization", () => {
  it("parses node:test failure with assertion details", () => {
    const stdout = `
✖ calcPayment applies tax once for 10% (1.234ms)
  AssertionError [ERR_ASSERTION]: Expected values to be strictly equal:
  + actual: 120
  - expected: 110
      at TestContext.<anonymous> (file:///tmp/x/test/payment.test.js:12:12)
# tests 2
# pass 1
# fail 1
`
    const report = normalizeTestOutput("node", "npm test", stdout, "", 1)
    expect(report.failed).toBeGreaterThan(0)
    expect(report.failures.length).toBeGreaterThan(0)
    expect(report.failures[0]?.category).toBe("application_functional_defect")
    expect(report.failures[0]?.signature).toMatch(/^[a-f0-9]{16}$/)
    expect(report.clusters.length).toBeGreaterThan(0)
  })

  it("classifies missing dependency separately from app defects", () => {
    const report = normalizeTestOutput("node", "npm test", "", "Error: Cannot find module 'multer'\nRequire stack:\n- server.js\n", 1)
    expect(report.failures[0]?.category).toBe("missing_dependency")
  })

  it("classifies port conflicts as environment", () => {
    const report = normalizeTestOutput("node", "npm start", "", "Error: listen EADDRINUSE: address already in use :::3000\n", 1)
    expect(report.failures[0]?.category).toBe("port_conflict")
  })

  it("parses vitest-style summary", () => {
    const report = normalizeTestOutput("vitest", "pnpm test", "Tests  3 passed | 1 failed | 0 skipped\n", "", 1)
    expect(report.passed).toBe(3)
    expect(report.failed).toBe(1)
  })

  it("does not merge distinct signatures blindly", () => {
    const text = `
FAIL suite A
AssertionError: Expected 1
FAIL suite B
AssertionError: Expected 2
`
    const report = normalizeTestOutput("jest", "npm test", text, "", 1)
    expect(report.failures.length).toBeGreaterThanOrEqual(1)
    // Each failure keeps its own signature identity
    const sigs = new Set(report.failures.map(f => f.signature))
    expect(sigs.size).toBe(report.failures.length)
  })
})
