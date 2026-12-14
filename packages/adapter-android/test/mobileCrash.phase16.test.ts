import { describe, expect, it } from "vitest"
import { associateCrashWithAction, extractCrashEvents } from "../src/mobileCrash"

describe("Phase 16 mobile crash attribution", () => {
  it("extracts package-scoped FATAL EXCEPTION", () => {
    const log = `
11-28 02:00:00.000  1234  1234 E AndroidRuntime: FATAL EXCEPTION: main
11-28 02:00:00.001  1234  1234 E AndroidRuntime: Process: com.uta.phase16.fixture, PID: 1234
11-28 02:00:00.002  1234  1234 E AndroidRuntime: java.lang.RuntimeException: UTA_PHASE16_INTENTIONAL_TEST_CRASH
`
    const events = extractCrashEvents(log, "com.uta.phase16.fixture")
    expect(events.length).toBeGreaterThan(0)
    expect(events[0]?.classification).toBe("APPLICATION_CRASH")
    const assoc = associateCrashWithAction({
      events,
      actionDescription: "tap Trigger Test Crash",
      actionStartedAtMs: Date.now() - 1000,
      actionEndedAtMs: Date.now(),
    })
    expect(assoc.confidence).toBe("CONFIRMED")
  })

  it("ignores unrelated packages", () => {
    const log = `FATAL EXCEPTION: main\nProcess: com.other.app, PID: 1\n`
    expect(extractCrashEvents(log, "com.uta.phase16.fixture")).toHaveLength(0)
  })
})
