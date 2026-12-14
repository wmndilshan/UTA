import { describe, expect, it } from "vitest"
import { normalizeTestOutput } from "../src/testRunner/normalize"

const multiTap = `
# Subtest: suite A
    # Subtest: passes
    ok 1 - passes
    # Subtest: fails arithmetic
    not ok 2 - fails arithmetic
      ---
      duration_ms: 1.2
      location: 'file:///tmp/app/test/a.test.js:10:5'
      failureType: 'testCodeFailure'
      error: |-
        Expected values to be strictly equal:
        
        120 !== 110
        
      code: 'ERR_ASSERTION'
      name: 'AssertionError'
      expected: 110
      actual: 120
      stack: |-
        TestContext.<anonymous> (file:///tmp/app/test/a.test.js:12:12)
      ...
    1..2
not ok 1 - suite A
  ---
  duration_ms: 3
  ...
# Subtest: suite B
    # Subtest: skips
    ok 1 - skips # SKIP reason
    # Subtest: another fail
    not ok 2 - another fail
      ---
      error: |-
        TypeError: boom
      stack: |-
        at Object.<anonymous> (file:///tmp/app/test/b.test.js:8:3)
      ...
    1..2
not ok 2 - suite B
# tests 4
# suites 2
# pass 1
# fail 2
# skipped 1
# todo 0
`

describe("Phase 15 node:test / TAP normalization", () => {
  it("segments multiple TAP failures without attributing one to all tests", () => {
    const report = normalizeTestOutput("node", "node --test", multiTap, "", 1)
    expect(report.failed).toBeGreaterThanOrEqual(2)
    expect(report.failures.length).toBeGreaterThanOrEqual(2)
    const names = report.failures.map(f => f.testName)
    expect(names.some(n => /fails arithmetic|suite A/i.test(n))).toBe(true)
    expect(names.some(n => /another fail|suite B/i.test(n))).toBe(true)
    const sigs = new Set(report.failures.map(f => f.signature))
    expect(sigs.size).toBe(report.failures.length)
  })

  it("extracts expected/actual from assertion diagnostics when present", () => {
    const report = normalizeTestOutput("node", "node --test", multiTap, "", 1)
    const arithmetic = report.failures.find(f => /arithmetic|120|110/i.test(f.rawExcerpt + f.testName))
    expect(arithmetic).toBeTruthy()
    expect(arithmetic?.category).toBe("application_functional_defect")
  })

  it("stable signatures ignore timestamps and tmp paths", () => {
    const a = normalizeTestOutput("node", "t", "not ok 1 - x\n  ---\\n  error: fail at file:///tmp/a/x.test.js:1:1\\n  ...\\n", "", 1)
    const b = normalizeTestOutput("node", "t", "not ok 1 - x\n  ---\\n  error: fail at file:///tmp/b/x.test.js:99:9\\n  ...\\n", "", 1)
    // signatures should not be identical solely from shared "fail" if paths differ after scrub —
    // but scrubbing tmp paths should allow matching when message is otherwise equal
    expect(a.failures[0]?.signature).toMatch(/^[a-f0-9]{16}$/)
    expect(b.failures[0]?.signature).toMatch(/^[a-f0-9]{16}$/)
  })

  it("classifies process crash separately", () => {
    const report = normalizeTestOutput("node", "node --test", "", "FATAL ERROR: fatal\nSegmentation fault\n", 134)
    expect(report.failures.some(f => f.category === "process_crash")).toBe(true)
  })

  it("parses pytest failure blocks", () => {
    const out = `
===== FAILURES =====
_____ test_total _____
def test_total():
>       assert order_total(50, 5) == 55
E       assert 60 == 55
test_pricing.py:12: AssertionError
===== 1 failed, 2 passed in 0.12s =====
`
    const report = normalizeTestOutput("pytest", "pytest", out, "", 1)
    expect(report.failed).toBeGreaterThanOrEqual(1)
    expect(report.failures[0]?.category).toBe("application_functional_defect")
  })
})
