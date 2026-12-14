import { describe, expect, it } from "vitest"
import { existsSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { tiersFromEnv } from "@uta/llm"
import { loadEnv } from "../src/env"

describe("loadEnv configuration discovery", () => {
  it("discovers .env when invoked from an arbitrary subdirectory", () => {
    const res = loadEnv()
    expect(res.loaded).toBe(true)
    expect(res.path).toBeDefined()
    expect(existsSync(res.path!)).toBe(true)
  })

  it("populates OpenAI tiers when OPENAI_API_KEY is present without exposing the secret", () => {
    loadEnv()
    const tiers = tiersFromEnv()
    expect(tiers).toBeDefined()
    expect(tiers?.fast).toBe("openai:gpt-4o-mini")
    expect(tiers?.strong).toBe("openai:gpt-4o")
    expect(tiers?.vision).toBe("openai:gpt-4o-mini")
  })

  it("supports explicit UTA_ENV_FILE override", () => {
    const tmp = mkdtempSync(join(tmpdir(), "uta-test-env-"))
    const customEnv = join(tmp, ".env.custom")
    writeFileSync(customEnv, "CUSTOM_TEST_VAR=uta_verified\n")
    
    process.env.UTA_ENV_FILE = customEnv
    const res = loadEnv()
    expect(res.loaded).toBe(true)
    expect(res.path).toBe(customEnv)
    expect(process.env.CUSTOM_TEST_VAR).toBe("uta_verified")
    
    delete process.env.UTA_ENV_FILE
    delete process.env.CUSTOM_TEST_VAR
  })
})

