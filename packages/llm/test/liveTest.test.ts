import { writeFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it, vi } from "vitest"
import { tempDir } from "../../tools/test/tempDir"
import { assertLiveKey, credentialBlocker, liveApiKey } from "./liveTest"

/**
 * Exercises only the key lookup and the gate. Nothing here constructs a chat model or opens a
 * connection, so the paid suite's gate is verified without a key or a network.
 */

function envFile(content: string): string {
  const path = join(tempDir("uta-live-"), ".env")
  writeFileSync(path, content)
  return path
}

describe("liveApiKey", () => {
  it("prefers the environment variable and leaves it alone", () => {
    const env: Record<string, string | undefined> = { OPENAI_API_KEY: " unit-test-key " }
    const publish = vi.fn()
    expect(liveApiKey({ env, envFiles: [], publish })).toBe("unit-test-key")
    expect(publish).not.toHaveBeenCalled()
  })

  it("takes the key from .env and hands it to the chat client's environment", () => {
    // The client is built without a key and the OpenAI SDK reads process.env, so a key found
    // in the file has to be published, exactly as the per-file loaders this replaces did.
    const env: Record<string, string | undefined> = {}
    const file = envFile("DEEPSEEK_API_KEY=other\nOPENAI_API_KEY=unit-test-key\nUTA_MODEL_FAST=openai:gpt-4o-mini\n")
    expect(liveApiKey({ env, envFiles: [file] })).toBe("unit-test-key")
    expect(env.OPENAI_API_KEY).toBe("unit-test-key")
  })

  it("reads a quoted or exported key and trims it", () => {
    const env: Record<string, string | undefined> = {}
    const file = envFile("  export OPENAI_API_KEY = \"quoted unit-test-key\"  \n")
    expect(liveApiKey({ env, envFiles: [file] })).toBe("quoted unit-test-key")
  })

  it("returns undefined when neither the environment nor .env has a key", () => {
    const env: Record<string, string | undefined> = { DEEPSEEK_API_KEY: "not-openai" }
    const file = envFile("DEEPSEEK_API_KEY=other\nOPENAI_API_KEY=\n")
    const missing = join(tempDir("uta-live-"), "absent.env")
    expect(liveApiKey({ env, envFiles: [missing, file] })).toBeUndefined()
    expect(env.OPENAI_API_KEY).toBeUndefined()
  })
})

describe("liveTest gate", () => {
  it("throws [BLOCKED] when the lookup finds no key", () => {
    expect(() => assertLiveKey(() => undefined)).toThrow(
      /^\[BLOCKED\] OPENAI_API_KEY is not set \(environment or \.env\)\. The live LLM suite calls the paid OpenAI API/,
    )
  })

  it("passes when a key is found, without inspecting it", () => {
    // Finding a key is not validating it: an expired one is the provider's error to report.
    expect(() => assertLiveKey(() => "expired-looking-key")).not.toThrow()
  })

  it("resolves the key when the test runs, not when the file is collected", () => {
    let keys = 0
    const lookup = () => (++keys > 1 ? "unit-test-key" : undefined)
    expect(lookup()).toBeUndefined()
    expect(() => assertLiveKey(lookup)).not.toThrow()
    expect(keys).toBe(2)
  })
})

describe("credentialBlocker", () => {
  it("reports a key the API rejected as [BLOCKED], by HTTP status", () => {
    const blocked = credentialBlocker(Object.assign(new Error("Request failed with status code 401"), { status: 401 }))
    expect(blocked?.message).toMatch(/^\[BLOCKED\] OPENAI_API_KEY is not valid\. .*HTTP 401.*expired or was revoked\./)
    expect(credentialBlocker({ status: 403 })?.message).toMatch(/HTTP 403.*lacks access/)
  })

  it("sees the status through wrapped causes", () => {
    const inner = Object.assign(new Error("401"), { status: 401 })
    expect(credentialBlocker(new Error("wrapped", { cause: inner }))?.message).toMatch(/^\[BLOCKED\]/)
  })

  it("leaves every other failure alone — only the credential is a blocker", () => {
    // Rate limits, bad requests, transport errors and assertion failures are real results of
    // the run; relabelling any of them as a blocker would hide a defect.
    expect(credentialBlocker(Object.assign(new Error("429"), { status: 429 }))).toBeUndefined()
    expect(credentialBlocker(Object.assign(new Error("400"), { status: 400 }))).toBeUndefined()
    expect(credentialBlocker(Object.assign(new Error("500"), { status: 500 }))).toBeUndefined()
    expect(credentialBlocker(new TypeError("fetch failed"))).toBeUndefined()
    expect(credentialBlocker(new Error("expected 3 to be 4"))).toBeUndefined()
    expect(credentialBlocker(undefined)).toBeUndefined()
    expect(credentialBlocker(null)).toBeUndefined()
    expect(credentialBlocker("401")).toBeUndefined()
  })

  it("stops walking a cause chain that never ends", () => {
    const loop: { cause?: unknown; status?: number } = { status: 500 }
    loop.cause = loop
    expect(credentialBlocker(loop)).toBeUndefined()
  })
})
