import { describe, expect, it } from "vitest"
import { PassThrough } from "node:stream"
import { TerminalHuman } from "../src/human"

/** A terminal nobody types into, and a sink that swallows the prompts. */
function silentTerminal(timeoutMs?: number): TerminalHuman {
  const input = new PassThrough()
  const output = new PassThrough()
  return new TerminalHuman({ input, output, timeoutMs })
}

describe("TerminalHuman approval timeout", () => {
  it("refuses an approval that is never answered, and says why", async () => {
    const started = Date.now()
    const answer = await silentTerminal(40).ask({
      kind: "approval",
      stepIndex: 0,
      description: 'Tap "Delete account"',
      action: 'tap Delete account',
      risk: "destructive",
    })
    expect(Date.now() - started).toBeLessThan(2_000)
    expect(answer).toEqual({ kind: "approval", decision: "reject", note: "no answer within 40 ms" })
  })

  it("skips a guidance request nobody answers instead of guessing", async () => {
    const answer = await silentTerminal(30).ask({ kind: "guidance", stepIndex: 1, description: "step", problem: "stuck" })
    expect(answer).toEqual({ kind: "guidance", text: "", skip: true })
  })

  it("takes no case review as approval when nobody answers", async () => {
    const answer = await silentTerminal(30).ask({ kind: "reviewCases", cases: [{ key: "C-1", title: "One", steps: ["Tap Go"] }] })
    expect(answer).toEqual({ kind: "reviewCases", approvedKeys: [] })
  })

  it("still returns a typed answer when a person answers in time", async () => {
    const input = new PassThrough()
    const output = new PassThrough()
    const human = new TerminalHuman({ input, output, timeoutMs: 2_000 })
    const pending = human.ask({ kind: "approval", stepIndex: 0, description: "Delete", action: "tap Delete", risk: "destructive" })
    input.write("a\n")
    expect(await pending).toEqual({ kind: "approval", decision: "approve" })
  })
})
