/**
 * Workspace tools independent E2E against disposable fixtures (A–E).
 *
 * `fixtures/scripts/materialize.sh` copies the phase into a temp dir and runs
 * `scripts/setup-git-fixtures.sh` there: setup rewrites sources and re-inits nested
 * repos, so it must never run against the checked-in fixtures.
 */
import { execFileSync } from "node:child_process"
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { QAToolRegistry } from "../src/registry"
import { processCleanupOwned } from "../src/process/autProcess"
import type { ToolExecutionContext } from "../src/types"
import { tempDir } from "./tempDir"
import { materializeFixture } from "./materializeFixture"

// Disposable copy, made in beforeAll rather than here: a throw during collection skips teardown.
let root = ""
const registry = new QAToolRegistry()

function ctx(workspace: string): ToolExecutionContext {
  const stateDir = tempDir("uta-p13-")
  return { workspaceRoot: workspace, stateDir, allowInteractiveApproval: false }
}

describe("fixture E2E", () => {
  beforeAll(() => {
    root = materializeFixture("tool-orchestration")
  })

  afterAll(async () => {
    // Works from the in-process registry and ignores the context, so teardown needs no directory.
    await processCleanupOwned({ workspaceRoot: root, stateDir: "", allowInteractiveApproval: false })
  })

  it("Scenario 1: discover and run tests on fixture A (expects failure)", async () => {
    const workspace = join(root, "a-node-api")
    const c = ctx(workspace)
    const discovered = await registry.call("test_discover", { cwd: workspace }, c)
    expect(discovered.status).toBe("success")
    const commands = (discovered.data as { commands: unknown[] }).commands
    expect(commands.length).toBeGreaterThan(0)

    const exec = await registry.call("test_execute", { cwd: workspace, timeoutMs: 60_000 }, c)
    expect(exec.status).toBe("success")
    const parsed = (exec.data as { parsed: { exitCode: number | null; failedNames: string[] } }).parsed
    expect(parsed.exitCode).not.toBe(0)
  }, 90_000)

  it("Scenario 2: diagnose failing test with git + source", async () => {
    const workspace = join(root, "a-node-api")
    const c = ctx(workspace)
    const status = await registry.call("git_status", { cwd: workspace }, c)
    expect(status.status).toBe("success")
    expect((status.data as { dirty?: boolean }).dirty).toBe(true)

    const search = await registry.call("file_search", { pattern: "calcPayment" }, c)
    expect(search.status).toBe("success")
    const matches = (search.data as { matches: Array<{ path: string }> }).matches
    expect(matches.some(m => m.path.includes("payment"))).toBe(true)

    const read = await registry.call("file_read", { path: "src/payment.js" }, c)
    expect(read.status).toBe("success")
    expect(String((read.data as { content: string }).content)).toMatch(/double-applies|BUG/i)
  })

  it("Scenario 3: git regression analysis on fixture C", async () => {
    const workspace = join(root, "c-git-regression")
    const c = ctx(workspace)
    const baseline = readFileSync(join(workspace, ".baseline-sha"), "utf8").trim()
    const head = readFileSync(join(workspace, ".regression-sha"), "utf8").trim()
    const compare = await registry.call("git_compare", { cwd: workspace, base: baseline, head }, c)
    expect(compare.status).toBe("success")
    const impact = await registry.call("test_impact", { cwd: workspace, base: baseline }, c)
    expect(impact.status).toBe("success")
    const changed = (impact.data as { changedFiles: string[] }).changedFiles
    expect(changed.some(f => f.includes("total.js"))).toBe(true)

    const exec = await registry.call("test_execute", { cwd: workspace }, c)
    const parsed = (exec.data as { parsed: { exitCode: number | null } }).parsed
    expect(parsed.exitCode).not.toBe(0)
  }, 90_000)

  it("Scenario 4: memory reuse across sessions with stale marking", async () => {
    const workspace = join(root, "e-memory")
    const stateDir = tempDir("uta-mem-e-")
    const c1: ToolExecutionContext = { workspaceRoot: workspace, stateDir, allowInteractiveApproval: false }
    const info = await registry.call("git_repository_info", { cwd: workspace }, c1)
    const commits = execFileSync("git", ["-C", workspace, "log", "--reverse", "--format=%H"], { encoding: "utf8" })
      .trim().split("\n")
    const revA = commits[0]!
    const revB = commits[1]!

    await registry.call("memory_store", {
      scope: "qa",
      repositoryId: workspace,
      sourceRevision: revA,
      title: "All tests passed at A",
      content: "baseline green",
      confidence: "verified",
      tags: ["baseline"],
    }, c1)

    const c2: ToolExecutionContext = { workspaceRoot: workspace, stateDir, allowInteractiveApproval: false }
    const search = await registry.call("memory_search", {
      query: "baseline",
      repositoryId: workspace,
      currentRevision: revB,
    }, c2)
    const records = (search.data as { records: Array<{ stale?: boolean; title: string }> }).records
    expect(records.length).toBeGreaterThan(0)
    expect(records[0]?.stale).toBe(true)
    expect(info.status).toBe("success")
  })

  it("Scenario 5: start AUT, readiness, smoke, cleanup", async () => {
    const workspace = join(root, "d-long-service")
    const c = ctx(workspace)
    const started = await registry.call("process_start", {
      executable: "node",
      args: ["server.mjs"],
      cwd: workspace,
      purpose: "fixture-d e2e",
      readinessUrl: "http://127.0.0.1:4583/health",
      readinessTimeoutMs: 15_000,
      env: { PORT: "4583", STARTUP_DELAY_MS: "150" },
    }, c)
    expect(started.status).toBe("success")
    expect((started.data as { ready: boolean }).ready).toBe(true)
    const smoke = await fetch("http://127.0.0.1:4583/smoke")
    expect(await smoke.text()).toBe("smoke-ok")
    const cleanup = await registry.call("process_cleanup", {}, c)
    expect(cleanup.status).toBe("success")
  }, 30_000)

  it("Scenario 6: HITL blocks destructive command when unattended", async () => {
    const workspace = join(root, "a-node-api")
    const result = await registry.call("command_run", {
      executable: "git",
      args: ["reset", "--hard"],
      purpose: "should require approval",
    }, ctx(workspace))
    expect(result.status).toBe("blocked")
    expect(result.error?.code).toBe("approval_required")
  })

  it("Scenario 7: multi-tool orchestration workflow", async () => {
    const workspace = join(root, "a-node-api")
    const c = ctx(workspace)
    const steps: Array<{ tool: string; status: string }> = []
    for (const [tool, input] of [
      ["test_discover", { cwd: workspace }],
      ["git_repository_info", { cwd: workspace }],
      ["git_status", { cwd: workspace }],
      ["test_impact", { cwd: workspace }],
      ["file_search", { pattern: "calcPayment" }],
      ["test_execute", { cwd: workspace, timeoutMs: 60_000 }],
    ] as const) {
      const result = await registry.call(tool, input, c)
      steps.push({ tool, status: result.status })
    }
    const revision = ((await registry.call("git_repository_info", { cwd: workspace }, c)).data as { commit?: string })?.commit
    const mem = await registry.call("memory_store", {
      scope: "qa",
      repositoryId: workspace,
      sourceRevision: revision,
      title: "Payment defect from multi-tool run",
      content: "calcPayment double-applies tax; verified via test_execute failure",
      confidence: "reported",
      tags: ["workspace-tools", "multi-tool"],
    }, c)
    steps.push({ tool: "memory_store", status: mem.status })
    expect(steps.find(s => s.tool === "test_discover")?.status).toBe("success")
    expect(steps.find(s => s.tool === "test_execute")?.status).toBe("success")
    expect(mem.status).toBe("success")
    expect(existsSync(join(c.stateDir, "qa-memory"))).toBe(true)
  }, 90_000)

  it("Scenario B: python fixture discovery", async () => {
    const workspace = join(root, "b-python")
    const discovered = await registry.call("test_discover", { cwd: workspace }, ctx(workspace))
    expect((discovered.data as { frameworks: string[] }).frameworks).toContain("pytest")
  })
})
