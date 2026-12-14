import { createInterface } from "node:readline/promises"
import type { HumanChannel, HumanRequest, HumanResponse } from "@uta/core"

const colors = { yellow: "\x1b[33m", red: "\x1b[31m", cyan: "\x1b[36m", bold: "\x1b[1m", reset: "\x1b[0m" }

/** Terminal HITL: approvals, "do this on the device now", and guidance when the agent is stuck. */
export class TerminalHuman implements HumanChannel {
  async ask(request: HumanRequest): Promise<HumanResponse> {
    const rl = createInterface({ input: process.stdin, output: process.stdout })
    try {
      switch (request.kind) {
        case "approval": {
          const color = request.risk === "destructive" ? colors.red : colors.yellow
          console.log(`\n${color}${colors.bold}APPROVAL NEEDED${colors.reset} step ${request.stepIndex + 1}: ${request.description}`)
          console.log(`  action: ${request.action}   risk: ${color}${request.risk}${colors.reset}`)
          const answer = (await rl.question("  [a]pprove / [r]eject / [e]dit (type an instruction): ")).trim()
          if (/^a/i.test(answer) || answer === "y") return { kind: "approval", decision: "approve" }
          if (/^e/i.test(answer)) {
            const note = (await rl.question("  instruction (e.g. Tap \"Cancel\"): ")).trim()
            return { kind: "approval", decision: "edit", note }
          }
          return { kind: "approval", decision: "reject", note: answer.replace(/^r\w*\s*/i, "") || undefined }
        }
        case "humanAction": {
          const sensitive = /sensitive|password|secret|otp|pin|cvv/i.test(`${request.actionKind} ${request.instructions}`)
          console.log(`\n${colors.cyan}${colors.bold}WAITING FOR YOU${colors.reset} (${request.actionKind}): ${request.instructions}`)
          if (sensitive) console.log(`  ${colors.yellow}Never type the secret into this terminal or chat; enter it only in the visible browser.${colors.reset}`)
          const answer = (await rl.question("  press Enter when done, or type 'skip': ")).trim()
          return { kind: "humanAction", done: !/^s/i.test(answer), note: answer || undefined }
        }
        case "guidance": {
          console.log(`\n${colors.yellow}${colors.bold}AGENT IS STUCK${colors.reset} step ${request.stepIndex + 1}: ${request.description}`)
          console.log(`  problem: ${request.problem.slice(0, 600)}`)
          const text = (await rl.question("  tell me what to do (e.g. Tap \"About phone\"), 'skip' or 'abort': ")).trim()
          if (/^abort$/i.test(text)) return { kind: "guidance", text: "", abort: true }
          if (!text || /^skip$/i.test(text)) return { kind: "guidance", text: "", skip: true }
          return { kind: "guidance", text }
        }
        case "reviewCases": {
          console.log(`\n${colors.bold}REVIEW GENERATED CASES${colors.reset}`)
          const approved: string[] = []
          for (const testCase of request.cases) {
            console.log(`\n  ${colors.bold}${testCase.key}${colors.reset}: ${testCase.title}`)
            testCase.steps.forEach((step, index) => console.log(`    ${index + 1}. ${step}`))
            const answer = (await rl.question("  keep? [Y/n/q] ")).trim()
            if (/^q/i.test(answer)) break
            if (!/^n/i.test(answer)) approved.push(testCase.key)
          }
          return { kind: "reviewCases", approvedKeys: approved }
        }
        case "targetSelection": {
          console.log(`\n${colors.yellow}${colors.bold}AMBIGUOUS TARGET${colors.reset} step ${request.stepIndex + 1}: ${request.description}`)
          console.log(`  query: ${request.querySummary}`)
          request.candidates.forEach((candidate, index) => {
            console.log(
              `  [${index + 1}] ${candidate.role} "${candidate.name}"` +
                `${candidate.container ? ` in ${candidate.container}` : ""}` +
                `${candidate.testId ? ` testId=${candidate.testId}` : ""}` +
                ` id=${candidate.elementId}`,
            )
          })
          if (request.screenshotPath) console.log(`  screenshot: ${request.screenshotPath}`)
          const answer = (await rl.question("  pick number, element id, or 'skip': ")).trim()
          if (!answer || /^s/i.test(answer)) return { kind: "targetSelection", skip: true }
          const asIndex = Number(answer)
          if (Number.isInteger(asIndex) && asIndex >= 1 && asIndex <= request.candidates.length) {
            return { kind: "targetSelection", selectedElementId: request.candidates[asIndex - 1]!.elementId }
          }
          const byId = request.candidates.find(c => c.elementId === answer)
          if (byId) return { kind: "targetSelection", selectedElementId: byId.elementId }
          return { kind: "targetSelection", selectedElementId: answer }
        }
      }
    } finally {
      rl.close()
    }
  }
}
