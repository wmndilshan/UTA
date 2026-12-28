import { join } from "node:path"
import { beforeAll, describe, expect, it } from "vitest"
import { tempDir } from "../../tools/test/tempDir"
import { Gateway } from "../src/gateway"

describe("Gateway tool catalogue and dispatch", () => {
  // Built in beforeAll, not in the describe body: a throw during collection would skip teardown.
  let gateway: Gateway

  beforeAll(() => {
    const dir = tempDir("uta-gw-test-")
    gateway = new Gateway({
      createDriver: () => { throw new Error("not implemented for unit test") },
      casesDir: join(dir, "cases"),
      runsDir: join(dir, "runs"),
      stateDir: join(dir, "state"),
    })
  })

  it("registers all required tools in the catalogue", () => {
    const names = gateway.tools.map(t => t.name)
    expect(names).toContain("device_observe")
    expect(names).toContain("device_act")
    expect(names).toContain("device_stop")
    expect(names).toContain("list_cases")
    expect(names).toContain("run_case")
    expect(names).toContain("run_smoke")
    expect(names).toContain("explore")
    expect(names).toContain("investigate_defect")
    expect(names).toContain("build_knowledge_model")
    expect(names).toContain("generate_stateful_suite")
    expect(names).toContain("list_targets")
    expect(names).toContain("detect_captcha")
    expect(names).toContain("human_takeover")
    expect(names).toContain("extract_data")
    // Workspace QA tools
    expect(names).toContain("command_run")
    expect(names).toContain("git_status")
    expect(names).toContain("test_discover")
    expect(names).toContain("memory_search")
    expect(names).toContain("process_start")
    expect(names).toContain("investigate_failures")
    expect(names).toContain("api_discover_routes")
    expect(names).toContain("api_run_tests")
    expect(names).toContain("api_get_report")
    expect(names).toContain("api_replay")
  })

  it("refuses extract_data without an active session", async () => {
    const res = await gateway.call("extract_data", { itemSelector: ".card" }) as { ok: boolean; error?: string }
    expect(res.ok).toBe(false)
    expect(res.error).toMatch(/device_observe/)
  })

  it("lists available web browser targets via list_targets", async () => {
    const targets = await gateway.call("list_targets", { platform: "web" }) as any[]
    expect(targets).toHaveLength(3)
    expect(targets.map(t => t.target)).toEqual(["chromium", "firefox", "webkit"])
  })

  it("reports no active session cleanly via detect_captcha", async () => {
    const res = await gateway.call("detect_captcha", {}) as any
    expect(res).toMatchObject({ detected: false, message: expect.stringMatching(/No active session/) })
  })

  it("reports no active session cleanly via human_takeover", async () => {
    const res = await gateway.call("human_takeover", { instructions: "Complete the CAPTCHA", completed: false }) as any
    expect(res).toMatchObject({ ok: false, status: "no_session" })
  })

  it("verifies tool risks are classified correctly", () => {
    const observeTool = gateway.tools.find(t => t.name === "device_observe")
    expect(observeTool?.risk).toBe("readOnly")

    const actTool = gateway.tools.find(t => t.name === "device_act")
    expect(actTool?.risk).toBe("reversible")

    const reproTool = gateway.tools.find(t => t.name === "investigate_defect")
    expect(reproTool?.risk).toBe("reversible")
  })
})
