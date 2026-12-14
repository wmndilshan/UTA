import { HumanMessage, SystemMessage, type BaseMessage, type MessageContent } from "@langchain/core/messages"
import type { z } from "zod"
import { chatModel, type ModelSpec } from "./models"

export interface JsonRequest {
  system: string
  user: string
  /** PNG screenshots for vision judging. */
  images?: Buffer[]
}

export interface LlmUsage {
  calls: number
  inputTokens?: number
  outputTokens?: number
  totalTokens?: number
}

/** Pulls the first balanced JSON object or array out of free text (models sometimes wrap it in prose or fences). */
export function extractJson(text: string): unknown {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/)
  const source = fenced ? fenced[1]! : text
  const start = source.search(/[[{]/)
  if (start < 0) throw new Error("no JSON in model output")
  const open = source[start]!
  const close = open === "{" ? "}" : "]"
  let depth = 0
  let inString = false
  for (let i = start; i < source.length; i++) {
    const ch = source[i]
    if (inString) {
      if (ch === "\\") i++
      else if (ch === '"') inString = false
      continue
    }
    if (ch === '"') inString = true
    else if (ch === open) depth++
    else if (ch === close && --depth === 0) return JSON.parse(source.slice(start, i + 1))
  }
  throw new Error("unterminated JSON in model output")
}

function textOf(content: MessageContent): string {
  if (typeof content === "string") return content
  return content.map(part => ("text" in part && typeof part.text === "string" ? part.text : "")).join("")
}

/**
 * Asks for JSON and validates it with zod, retrying once with the validation error.
 * Deliberately avoids provider "structured output" modes so it behaves the same on
 * every provider (some current models reject forced tool choice).
 */
export async function completeJson<T extends z.ZodTypeAny>(
  spec: ModelSpec,
  request: JsonRequest,
  schema: T,
  usage?: LlmUsage,
): Promise<z.infer<T>> {
  const model = await chatModel(spec)
  const userContent: MessageContent = request.images?.length
    ? [
        ...request.images.map(image => ({ type: "image_url" as const, image_url: { url: `data:image/png;base64,${image.toString("base64")}` } })),
        { type: "text" as const, text: request.user },
      ]
    : request.user
  const messages: BaseMessage[] = [
    new SystemMessage(`${request.system}\n\nReply with a single JSON value only. No prose, no code fences.`),
    new HumanMessage({ content: userContent }),
  ]
  let lastError = ""
  let lastText = ""
  for (let attempt = 0; attempt < 2; attempt++) {
    const reply = await model.invoke(messages)
    if (usage) {
      usage.calls++
      const meta = (reply as any).usage_metadata || (reply as any).response_metadata?.tokenUsage || (reply as any).response_metadata?.usage
      if (meta) {
        const inTok = meta.input_tokens ?? meta.promptTokens ?? meta.prompt_tokens ?? 0
        const outTok = meta.output_tokens ?? meta.completionTokens ?? meta.completion_tokens ?? 0
        usage.inputTokens = (usage.inputTokens ?? 0) + inTok
        usage.outputTokens = (usage.outputTokens ?? 0) + outTok
        usage.totalTokens = (usage.totalTokens ?? 0) + (inTok + outTok)
      }
    }
    const text = textOf(reply.content)
    lastText = text
    try {
      const parsed = schema.safeParse(extractJson(text))
      if (parsed.success) return parsed.data
      lastError = parsed.error.issues.map(issue => `${issue.path.join(".") || "(root)"}: ${issue.message}`).join("; ")
    } catch (error) {
      lastError = String(error)
    }
    messages.push(reply, new HumanMessage(`Your previous reply was invalid: ${lastError}. Reply again with corrected JSON only.`))
  }
  throw new Error(`model ${spec} did not return valid JSON: ${lastError} — reply began: ${lastText.replace(/\s+/g, " ").slice(0, 200)}`)
}
