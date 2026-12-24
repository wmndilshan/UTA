import { existsSync, readFileSync } from "node:fs"
import { resolve } from "node:path"
import { it } from "vitest"

/**
 * The OpenAI key for the paid, live suite: the `OPENAI_API_KEY` environment variable, else
 * the one in the repository's `.env`. Returns undefined when neither provides a key.
 *
 * A key taken from `.env` is also published to `process.env`, because the chat client
 * (`chatModel` in ../src/models.ts) is built without a key and the OpenAI SDK reads it from
 * there. Resolution is injectable so the lookup itself can be unit-tested.
 *
 * Finding a key is not validating it. This suite never spends a request just to check a key:
 * an expired or revoked one is recognised only when a call the suite was making anyway is
 * refused (see `credentialBlocker`).
 */
export function liveApiKey(
  options: { env?: Record<string, string | undefined>; envFiles?: string[]; publish?: (key: string) => void } = {},
): string | undefined {
  const env = options.env ?? process.env
  const fromEnvironment = env.OPENAI_API_KEY?.trim()
  if (fromEnvironment) return fromEnvironment
  for (const envFile of options.envFiles ?? [resolve(__dirname, "../../../.env")]) {
    if (!existsSync(envFile)) continue
    const match = readFileSync(envFile, "utf-8").match(/^\s*(?:export\s+)?OPENAI_API_KEY\s*=\s*(.+?)\s*$/m)
    const key = match?.[1]?.trim().replace(/^["']|["']$/g, "")
    if (key) {
      // The tests assert nothing about the key itself; only the client needs it.
      ;(options.publish ?? ((value: string) => { env.OPENAI_API_KEY = value }))(key)
      return key
    }
  }
  return undefined
}

/**
 * A `[BLOCKED]` error when `error` is the OpenAI API refusing the key, else undefined.
 * Recognised by HTTP status (401/403) so it does not depend on how the SDK or LangChain
 * wraps the error, and so this module need not import the SDK.
 */
export function credentialBlocker(error: unknown): Error | undefined {
  let status: unknown
  for (let depth = 0; error && typeof error === "object" && depth < 5; depth++) {
    const candidate = (error as { status?: unknown }).status
    if (typeof candidate === "number") status = candidate
    error = (error as { cause?: unknown }).cause
  }
  if (status !== 401 && status !== 403) return undefined
  const hint = status === 401
    ? "The key was found but the API rejected it as invalid (HTTP 401) — it has expired or was revoked."
    : "The key was found but the API refused it (HTTP 403) — it lacks access to the requested model."
  return new Error(
    "[BLOCKED] OPENAI_API_KEY is not valid. " + hint + " Renew the key in .env or the environment to run this suite.",
  )
}

/**
 * A paid, live test. Only `pnpm test:live` (vitest.live.config.ts) ever collects this suite,
 * and without an API key it fails loudly instead of skipping: an opt-in suite must never look
 * green while running nothing. The key is resolved when the test runs, never while the file
 * is being collected. A key the API refuses is reported the same way, as `[BLOCKED]`.
 */
export function liveTest(name: string, fn: () => Promise<void>, timeout: number): void {
  it(name, async () => {
    assertLiveKey(liveApiKey)
    try {
      await fn()
    } catch (error) {
      throw credentialBlocker(error) ?? error
    }
  }, timeout)
}

/** Throws `[BLOCKED]` unless the lookup finds a key. On its own so it needs no environment to be tested. */
export function assertLiveKey(resolveKey: () => string | undefined): void {
  if (!resolveKey()) {
    throw new Error(
      "[BLOCKED] OPENAI_API_KEY is not set (environment or .env). The live LLM suite calls the " +
        "paid OpenAI API and never runs without a key.",
    )
  }
}
