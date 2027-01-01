import { describe, expect, it } from "vitest"
import { extractJson, resolveProvider, tiersFromEnv } from "../src"

describe("LLM json extraction and model tier resolution", () => {
  it("extracts clean JSON from raw, fenced, and prose-wrapped strings", () => {
    expect(extractJson('{"action":"tap"}')).toEqual({ action: "tap" })
    expect(extractJson('Here is the plan:\n```json\n{"action":"tap","x":10}\n```\nDone.')).toEqual({ action: "tap", x: 10 })
    expect(extractJson('Some text before {"nested":{"items":[1,2,3]}} and after')).toEqual({ nested: { items: [1, 2, 3] } })
    expect(() => extractJson("no json here")).toThrow("no JSON in model output")
    expect(() => extractJson('{"unclosed": "brace"')).toThrow("unterminated JSON in model output")
  })

  it("resolves tiers correctly from environment variables", () => {
    const openaiEnv = { OPENAI_API_KEY: "test-fake-key" }
    const tiers = tiersFromEnv(openaiEnv)
    expect(tiers).toBeDefined()
    expect(tiers?.fast).toBe("openai:gpt-4o-mini")
    expect(tiers?.strong).toBe("openai:gpt-4o")
    expect(tiers?.vision).toBe("openai:gpt-4o-mini")
  })

  it("honors UTA_PROVIDER over other keys", () => {
    const env = {
      OPENAI_API_KEY: "openai-key",
      DEEPSEEK_API_KEY: "deepseek-key",
      UTA_PROVIDER: "deepseek",
    }
    expect(resolveProvider(env)).toBe("deepseek")
    expect(tiersFromEnv(env)?.fast).toBe("deepseek:deepseek-flash")
  })

  it("allows explicit model tier overrides", () => {
    const customEnv = {
      OPENAI_API_KEY: "test-fake-key",
      UTA_MODEL_FAST: "openai:gpt-4o-mini" as const,
      UTA_MODEL_STRONG: "openai:o3-mini" as const,
    }
    const tiers = tiersFromEnv(customEnv)
    expect(tiers?.fast).toBe("openai:gpt-4o-mini")
    expect(tiers?.strong).toBe("openai:o3-mini")
  })

  it("returns undefined when no provider API keys are present", () => {
    expect(tiersFromEnv({})).toBeUndefined()
  })
})

