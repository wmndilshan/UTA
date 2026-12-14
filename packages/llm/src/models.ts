import type { BaseChatModel } from "@langchain/core/language_models/chat_models"

/** "provider:model", e.g. "anthropic:claude-opus-5-5", "openai:gpt-5.4-mini", "google:gemini-2.5-flash", "deepseek:deepseek-chat". */
export type ModelSpec = `${"anthropic" | "openai" | "google" | "deepseek"}:${string}`
export type ModelProvider = "anthropic" | "openai" | "google" | "deepseek"

export interface ModelTiers {
  /** Cheap model for step planning and drafting. */
  fast: ModelSpec
  /** Escalation target when the fast model's plan fails admission or verification. */
  strong: ModelSpec
  /** Screenshot judge; must accept image input. */
  vision?: ModelSpec
}

const DEFAULTS: Record<ModelProvider, ModelTiers> = {
  anthropic: { fast: "anthropic:claude-haiku-5-5", strong: "anthropic:claude-opus-5-5", vision: "anthropic:claude-opus-5-5" },
  openai: { fast: "openai:gpt-4o-mini", strong: "openai:gpt-4o", vision: "openai:gpt-4o-mini" },
  google: { fast: "google:gemini-2.5-flash", strong: "google:gemini-2.5-pro", vision: "google:gemini-2.5-flash" },
  deepseek: { fast: "deepseek:deepseek-chat", strong: "deepseek:deepseek-reasoner" },
}

const KEY_FOR: Record<ModelProvider, string> = {
  anthropic: "ANTHROPIC_API_KEY",
  openai: "OPENAI_API_KEY",
  google: "GOOGLE_API_KEY",
  deepseek: "DEEPSEEK_API_KEY",
}

function providerFromSpec(spec: string | undefined): ModelProvider | undefined {
  const name = spec?.split(":")[0]
  return name === "anthropic" || name === "openai" || name === "google" || name === "deepseek" ? name : undefined
}

/** Resolve which provider to use: UTA_PROVIDER → model pin → first available API key. */
export function resolveProvider(env: NodeJS.ProcessEnv = process.env): ModelProvider | undefined {
  const pinned = env.UTA_PROVIDER?.trim().toLowerCase() as ModelProvider | undefined
  if (pinned && pinned in DEFAULTS) {
    if (!env[KEY_FOR[pinned]]) return undefined
    return pinned
  }
  const fromModel =
    providerFromSpec(env.UTA_MODEL_FAST) ??
    providerFromSpec(env.UTA_MODEL_STRONG) ??
    providerFromSpec(env.UTA_MODEL_VISION)
  if (fromModel && env[KEY_FOR[fromModel]]) return fromModel

  if (env.ANTHROPIC_API_KEY) return "anthropic"
  if (env.OPENAI_API_KEY) return "openai"
  if (env.GOOGLE_API_KEY) return "google"
  if (env.DEEPSEEK_API_KEY) return "deepseek"
  return undefined
}

/**
 * Picks tiers from UTA_MODEL_FAST / UTA_MODEL_STRONG / UTA_MODEL_VISION, else from
 * UTA_PROVIDER / whichever provider key is present. Returns undefined when no model
 * is configured: the agent then runs deterministic steps only and hands the rest to a person.
 */
export function tiersFromEnv(env: NodeJS.ProcessEnv = process.env): ModelTiers | undefined {
  const provider = resolveProvider(env)
  const base = provider ? DEFAULTS[provider] : undefined
  const fast = (env.UTA_MODEL_FAST as ModelSpec | undefined) ?? base?.fast
  const strong = (env.UTA_MODEL_STRONG as ModelSpec | undefined) ?? base?.strong ?? fast
  if (!fast || !strong) return undefined
  const vision = (env.UTA_MODEL_VISION as ModelSpec | undefined) ?? base?.vision
  return { fast, strong, vision }
}

const cache = new Map<ModelSpec, BaseChatModel>()

/** Builds a LangChain chat model. Providers load lazily so unused SDKs cost nothing. */
export async function chatModel(spec: ModelSpec): Promise<BaseChatModel> {
  const cached = cache.get(spec)
  if (cached) return cached
  const [provider, ...rest] = spec.split(":")
  const model = rest.join(":")
  let instance: BaseChatModel
  switch (provider) {
    case "anthropic": {
      const { ChatAnthropic } = await import("@langchain/anthropic")
      // No temperature: current Claude models reject sampling parameters.
      instance = new ChatAnthropic({ model, maxTokens: 16_000, maxRetries: 2 })
      break
    }
    case "openai": {
      const { ChatOpenAI } = await import("@langchain/openai")
      // No temperature: GPT-5-family models only accept the default.
      instance = new ChatOpenAI({ model, maxRetries: 2, timeout: 120_000 })
      break
    }
    case "google": {
      const { ChatGoogle } = await import("@langchain/google/node")
      instance = new ChatGoogle({ model, temperature: 0, maxRetries: 2 })
      break
    }
    case "deepseek": {
      const { ChatDeepSeek } = await import("@langchain/deepseek")
      instance = new ChatDeepSeek({ model, temperature: 0, maxRetries: 2 })
      break
    }
    default:
      throw new Error(`unknown model provider in "${spec}" (use anthropic:, openai:, google: or deepseek:)`)
  }
  cache.set(spec, instance)
  return instance
}
