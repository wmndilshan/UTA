import { createServer, type Server } from "node:http"
import { readFileSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs"
import { execFile } from "node:child_process"
import { promisify } from "node:util"
import { basename, resolve } from "node:path"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { exportDefectRegressionScript } from "../../testgen/src"
import { tempDir } from "../../tools/test/tempDir"

let server: Server
let baseUrl = ""
// Created in beforeAll, not here: a throw during collection would skip teardown and leak it.
let modeFile = ""
const execFileAsync = promisify(execFile)

const complexHtml = readFileSync(resolve(__dirname, "../../../fixtures/web/complex-app.html"), "utf8")
const correctedHtml = complexHtml.replace(
  /const isCorrected = [^;]+;/,
  "const isCorrected = true; // generated red-green corrected variant",
)

beforeAll(async () => {
  modeFile = resolve(tempDir("uta-red-green-"), "mode")
  server = createServer((req, res) => {
    if (req.url?.startsWith("/inventory")) {
      const currentMode = readFileSync(modeFile, "utf8")
      res.writeHead(200, { "content-type": "text/html" }).end(currentMode === "corrected" ? correctedHtml : complexHtml)
      return
    }
    res.writeHead(404).end("not found")
  })
  await new Promise<void>(resolveListen => server.listen(0, "127.0.0.1", resolveListen))
  const address = server.address() as { port: number }
  baseUrl = `http://127.0.0.1:${address.port}`
  writeFileSync(modeFile, "defective")
})

afterAll(async () => {
  await new Promise<void>(resolveClose => server.close(() => resolveClose()))
})

describe("generated Playwright red/green regression", () => {
  it("runs the same exporter output against defective and corrected variants", async () => {
    const script = exportDefectRegressionScript({
      defect: {
        id: "generated-negative-price",
        kind: "boundary_validation_bypass",
        title: "Negative price must be rejected",
        severity: "high",
        status: "confirmed",
        description: "A negative price must show the price validation message.",
      },
      targetUrl: `${baseUrl}/inventory`,
      reproductionSteps: [
        { action: "Enter product name", do: { type: "typeText", target: { role: "textbox", name: "prod-name" }, text: "Generated Widget", clear: true, submit: false } },
        { action: "Enter negative price", do: { type: "typeText", target: { role: "spinbutton", name: "prod-price" }, text: "-50.00", clear: true, submit: false } },
        { action: "Submit", do: { type: "tap", target: { role: "button", name: "Save Product" } }, expect: [{ kind: "visible", query: { text: "Price must be greater than 0" } }] },
      ],
    })
    // Evidence for humans to inspect; under the ignored run-output dir so a test run never dirties the checkout.
    const evidenceDir = resolve(__dirname, "../../../.runs/evidence")
    mkdirSync(evidenceDir, { recursive: true })
    const runnerDir = tempDir("uta-playwright-regression-")
    const adapterDependencies = resolve(__dirname, "../node_modules")
    symlinkSync(adapterDependencies, resolve(runnerDir, "node_modules"), "junction")
    const scriptPath = resolve(runnerDir, "generated-negative-price.spec.ts")
    writeFileSync(scriptPath, script)
    writeFileSync(resolve(evidenceDir, "generated-negative-price.spec.ts"), script)

    // Run the CLI with node directly: the .bin shim is a POSIX script execFile cannot launch on Windows.
    const runner = resolve(__dirname, "../node_modules/playwright/cli.js")
    const run = async (variant: "defective" | "corrected") => {
      writeFileSync(modeFile, variant)
      try {
        // Playwright matches test-file filters against forward-slash paths; a Windows backslash
        // absolute path matches nothing. cwd is runnerDir, so the basename selects the spec.
        const result = await execFileAsync(process.execPath, [runner, "test", basename(scriptPath), "--reporter=line"], {
          cwd: runnerDir,
          env: { ...process.env, CI: "1" },
          encoding: "utf8",
        })
        return { passed: true, output: `${result.stdout}${result.stderr}` }
      } catch (error) {
        const err = error as { stdout?: string; stderr?: string; status?: number }
        return { passed: false, output: `${err.stdout ?? ""}${err.stderr ?? ""}`, status: err.status }
      }
    }

    const red = await run("defective")
    const green = await run("corrected")
    expect(red.passed).toBe(false)
    expect(red.output).toContain("generated-negative-price")
    expect(green.passed).toBe(true)
  }, 60_000)
})
