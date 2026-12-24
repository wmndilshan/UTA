import { existsSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { afterAll, describe, expect, it } from "vitest"
import { classifyCommand, riskClassNeedsApproval } from "../src/policy/commandPolicy"
import { resolveInWorkspace } from "../src/policy/paths"
import { runCommand, commandCancel, commandStatus } from "../src/command/runner"
import { discoverTestCommands, parseTestOutput } from "../src/testRunner/discover"
import { memoryStore, memorySearch, memoryList } from "../src/memory/qaMemory"
import { QAToolRegistry } from "../src/registry"
import { processStart, processCleanupOwned } from "../src/process/autProcess"
import type { ToolExecutionContext } from "../src/types"
import { tempDir } from "./tempDir"

const FIXTURES = join(process.cwd(), "fixtures/phase13")

function ctx(root: string, state?: string): ToolExecutionContext {
  const stateDir = state ?? tempDir("uta-tools-state-")
  mkdirSync(stateDir, { recursive: true })
  return { workspaceRoot: root, stateDir, allowInteractiveApproval: false }
}

describe("Phase 13 command policy", () => {
  it("classifies git read-only vs mutating", () => {
    expect(classifyCommand("git", ["status"]).riskClass).toBe("READ_ONLY_INSPECTION")
    expect(classifyCommand("git", ["reset", "--hard"]).requiresApproval).toBe(true)
    expect(classifyCommand("git", ["push", "origin", "main"]).riskClass).toBe("NETWORK_OPERATION")
    expect(classifyCommand("pnpm", ["test"]).riskClass).toBe("TEST_EXECUTION")
  })

  it("blocks risky classes when unattended", () => {
    expect(riskClassNeedsApproval("DESTRUCTIVE_OPERATION", true)).toBe(true)
    expect(riskClassNeedsApproval("READ_ONLY_INSPECTION", true)).toBe(false)
  })
})

describe("Phase 13 workspace paths", () => {
  it("rejects symlink escapes", () => {
    const root = tempDir("uta-ws-")
    const outside = tempDir("uta-out-")
    writeFileSync(join(outside, "secret.txt"), "nope")
    symlinkSync(outside, join(root, "escape"))
    const result = resolveInWorkspace(root, "escape/secret.txt")
    expect(result.ok).toBe(false)
  })
})

describe("Phase 13 command runner", () => {
  it("runs echo and captures output", async () => {
    const root = tempDir("uta-cmd-")
    const result = await runCommand({ executable: "echo", args: ["hello-uta"], purpose: "unit" }, ctx(root))
    expect(result.status).toBe("success")
    expect(result.data?.stdout.trim()).toBe("hello-uta")
    expect(result.data?.exitCode).toBe(0)
  })

  it("classifies nonzero exit without crashing", async () => {
    const root = tempDir("uta-cmd-")
    const result = await runCommand({ executable: "node", args: ["-e", "process.exit(7)"] }, ctx(root))
    expect(result.status).toBe("success")
    expect(result.data?.exitCode).toBe(7)
  })

  it("times out and cancels long-running process", async () => {
    const root = tempDir("uta-cmd-")
    const result = await runCommand({
      executable: "node",
      args: ["-e", "setTimeout(()=>{}, 60000)"],
      timeoutMs: 400,
    }, ctx(root))
    expect(["timeout", "success"]).toContain(result.status)
    expect(result.data?.timedOut || result.status === "timeout").toBeTruthy()
  })

  it("blocks destructive commands without HITL", async () => {
    const root = tempDir("uta-cmd-")
    // Aimed at a sentinel inside our own disposable directory. Should the block ever regress,
    // nothing real is destroyed, and the surviving sentinel is what proves the command never ran.
    const victim = join(root, "victim")
    mkdirSync(victim)
    writeFileSync(join(victim, "sentinel"), "still here")
    const result = await runCommand({ executable: "rm", args: ["-rf", victim] }, ctx(root))
    expect(result.status).toBe("blocked")
    expect(result.error?.code).toBe("approval_required")
    expect(existsSync(join(victim, "sentinel"))).toBe(true)
  })

  it("cancels a background process", async () => {
    const root = tempDir("uta-cmd-")
    const started = await runCommand({
      executable: "node",
      args: ["-e", "setInterval(()=>{}, 1000)"],
      background: true,
      timeoutMs: 0,
    }, ctx(root))
    expect(started.data?.handleId).toBeTruthy()
    const cancelled = await commandCancel(started.data!.handleId)
    expect(["cancelled", "success"]).toContain(cancelled.status)
    const status = commandStatus(started.data!.handleId)
    expect(status.data?.running).toBe(false)
  })
})

describe("Phase 13 test discovery", () => {
  it("discovers node test script for fixture A", () => {
    const result = discoverTestCommands(ctx(join(FIXTURES, "a-node-api")))
    expect(result.status).toBe("success")
    expect(result.data?.commands.length).toBeGreaterThan(0)
    expect(result.data?.commands[0]?.source).toMatch(/package\.json/)
  })

  it("discovers pytest for fixture B", () => {
    const result = discoverTestCommands(ctx(join(FIXTURES, "b-python")))
    expect(result.status).toBe("success")
    expect(result.data?.frameworks).toContain("pytest")
    expect(result.data?.commands[0]?.executable).toBe("pytest")
  })

  it("parses failing test output", () => {
    const parsed = parseTestOutput("node", "npm test", "FAIL calcPayment\n1 failed", "", 1)
    expect(parsed.exitCode).toBe(1)
    expect(parsed.failedNames.length).toBeGreaterThan(0)
  })
})

describe("Phase 13 QA memory", () => {
  it("stores, retrieves, and marks stale on revision change", () => {
    const root = tempDir("uta-mem-")
    const c = ctx(root)
    const stored = memoryStore(c, {
      scope: "qa",
      title: "Payment tax double-applied",
      content: "calcPayment doubles tax when rate>0",
      repositoryId: "fixture-e",
      sourceRevision: "AAA",
      confidence: "verified",
      tags: ["payment"],
    })
    expect(stored.status).toBe("success")
    const fresh = memorySearch(c, "payment", { repositoryId: "fixture-e", currentRevision: "AAA" })
    expect(fresh.data?.records[0]?.stale).toBe(false)
    const stale = memorySearch(c, "payment", { repositoryId: "fixture-e", currentRevision: "BBB" })
    expect(stale.data?.records[0]?.stale).toBe(true)
    const listed = memoryList(c, { repositoryId: "fixture-e" })
    expect(listed.data?.records.length).toBe(1)
  })

  it("redacts secrets from stored content", () => {
    const root = tempDir("uta-mem-")
    const stored = memoryStore(ctx(root), {
      scope: "session",
      title: "creds",
      content: "password=supersecret token=abc",
      repositoryId: "r1",
    })
    expect(stored.data?.content).toMatch(/REDACTED/)
    expect(stored.data?.content).not.toMatch(/supersecret/)
  })
})

describe("Phase 13 registry + AUT process", () => {
  const handles: string[] = []
  afterAll(async () => {
    const root = join(FIXTURES, "d-long-service")
    await processCleanupOwned(ctx(root))
  })

  it("lists registered tools", () => {
    const names = new QAToolRegistry().list().map(t => t.name)
    expect(names).toContain("command_run")
    expect(names).toContain("git_diff")
    expect(names).toContain("test_execute")
    expect(names).toContain("memory_store")
    expect(names).toContain("process_start")
  })

  it("starts fixture D, waits for readiness, then cleans up", async () => {
    const root = join(FIXTURES, "d-long-service")
    const c = ctx(root)
    const started = await processStart(c, {
      executable: "node",
      args: ["server.mjs"],
      cwd: root,
      purpose: "fixture-d",
      readinessUrl: "http://127.0.0.1:4582/health",
      readinessTimeoutMs: 15_000,
      env: { PORT: "4582", STARTUP_DELAY_MS: "200" },
    })
    if (started.data?.handleId) handles.push(started.data.handleId)
    expect(started.status).toBe("success")
    expect(started.data?.ready).toBe(true)
    const smoke = await fetch("http://127.0.0.1:4582/smoke")
    expect(smoke.status).toBe(200)
    const cleanup = await processCleanupOwned(c)
    expect(cleanup.status).toBe("success")
  }, 30_000)
})
