import { describe, expect, it } from "vitest"
import { existsSync, mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { tiersFromEnv } from "@uta/llm"
import { loadEnv } from "../src/env"
import { tempDir } from "../../../packages/tools/test/tempDir"

/**
 * A throwaway directory tree with its own .env, so discovery is tested against known
 * content: never the developer's real file, and never a real key.
 */
function envTree(lines: string[]): { root: string; deep: string } {
  const root = tempDir("uta-env-")
  writeFileSync(join(root, ".env"), `${lines.join("\n")}\n`)
  let deep = root
  for (let level = 0; level < 3; level++) {
    deep = join(deep, `level-${level}`)
    mkdirSync(deep)
  }
  return { root, deep }
}

/** Runs `run` with UTA_ENV_FILE unset, so it cannot redirect discovery to some other file. */
function withoutEnvFileOverride<T>(run: () => T): T {
  const saved = process.env.UTA_ENV_FILE
  delete process.env.UTA_ENV_FILE
  try {
    return run()
  } finally {
    if (saved === undefined) delete process.env.UTA_ENV_FILE
    else process.env.UTA_ENV_FILE = saved
  }
}

/** Runs `run` with `name` unset in the environment, and puts it back afterwards. */
function withoutVariable<T>(name: string, run: () => T): T {
  const saved = process.env[name]
  delete process.env[name]
  try {
    return run()
  } finally {
    if (saved === undefined) delete process.env[name]
    else process.env[name] = saved
  }
}

describe("loadEnv configuration discovery", () => {
  it("discovers .env when invoked from an arbitrary subdirectory", () => {
    const { root, deep } = envTree(["UTA_TEST_DISCOVERY_PROBE=found"])
    withoutVariable("UTA_TEST_DISCOVERY_PROBE", () => {
      const res = withoutEnvFileOverride(() => loadEnv(deep))
      expect(res).toEqual({ loaded: true, path: join(root, ".env") })
      expect(existsSync(res.path!)).toBe(true)
      expect(process.env.UTA_TEST_DISCOVERY_PROBE).toBe("found")
    })
  })

  it("populates OpenAI tiers when OPENAI_API_KEY is present without exposing the secret", () => {
    const { root, deep } = envTree(["OPENAI_API_KEY=test-fake-key"])
    withoutVariable("OPENAI_API_KEY", () => {
      const res = withoutEnvFileOverride(() => loadEnv(deep))
      expect(res.path).toBe(join(root, ".env"))
      // The key came from the file, not from the machine running the test.
      expect(process.env.OPENAI_API_KEY).toBe("test-fake-key")
      // Only what this test loaded decides the tiers: other keys on the machine must not.
      const tiers = tiersFromEnv({ OPENAI_API_KEY: process.env.OPENAI_API_KEY })
      expect(tiers).toBeDefined()
      expect(tiers?.fast).toBe("openai:gpt-4o-mini")
      expect(tiers?.strong).toBe("openai:gpt-4o")
      expect(tiers?.vision).toBe("openai:gpt-4o-mini")
    })
  })

  it("supports explicit UTA_ENV_FILE override", () => {
    const tmp = tempDir("uta-test-env-")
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
