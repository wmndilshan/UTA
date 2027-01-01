import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { randomUUID } from "node:crypto"
import { rankText } from "./rank"
import { failResult, okResult, type QAToolResult, type ToolExecutionContext } from "../types"

export type MemoryScope = "session" | "repository" | "qa" | "recovery"
export type MemoryConfidence = "verified" | "reported" | "hypothesis"

export interface QAMemoryRecord {
  id: string
  scope: MemoryScope
  repositoryId?: string
  sourceRevision?: string
  title: string
  content: string
  evidence: string[]
  confidence: MemoryConfidence
  createdAt: string
  updatedAt: string
  tags?: string[]
  stale?: boolean
}

interface MemoryStoreFile {
  version: 1
  records: QAMemoryRecord[]
}

function storePath(ctx: ToolExecutionContext, repositoryId?: string): string {
  const dir = join(ctx.stateDir, "qa-memory")
  mkdirSync(dir, { recursive: true })
  const name = (repositoryId ?? "default").replace(/[^a-zA-Z0-9._-]+/g, "_").slice(0, 80)
  return join(dir, `${name}.json`)
}

function load(path: string): MemoryStoreFile {
  if (!existsSync(path)) return { version: 1, records: [] }
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as MemoryStoreFile
    if (!parsed?.records || !Array.isArray(parsed.records)) return { version: 1, records: [] }
    return { version: 1, records: parsed.records }
  } catch {
    return { version: 1, records: [] }
  }
}

function saveAtomic(path: string, store: MemoryStoreFile): void {
  const tmp = `${path}.${process.pid}.tmp`
  writeFileSync(tmp, JSON.stringify(store, null, 2) + "\n")
  renameSync(tmp, path)
}

function redact(content: string): string {
  return content
    .replace(/(password|token|api[_-]?key|secret|authorization)\s*[:=]\s*\S+/gi, "$1=[REDACTED]")
    .replace(/\b[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g, "[REDACTED_JWT]")
}

export function memoryStore(
  ctx: ToolExecutionContext,
  input: {
    scope: MemoryScope
    title: string
    content: string
    repositoryId?: string
    sourceRevision?: string
    evidence?: string[]
    confidence?: MemoryConfidence
    tags?: string[]
  },
): QAToolResult<QAMemoryRecord> {
  const started = Date.now()
  const path = storePath(ctx, input.repositoryId)
  const store = load(path)
  const now = (ctx.now?.() ?? new Date()).toISOString()
  const record: QAMemoryRecord = {
    id: randomUUID(),
    scope: input.scope,
    repositoryId: input.repositoryId,
    sourceRevision: input.sourceRevision,
    title: redact(input.title).slice(0, 200),
    content: redact(input.content).slice(0, 20_000),
    evidence: (input.evidence ?? []).slice(0, 20),
    confidence: input.confidence ?? "reported",
    createdAt: now,
    updatedAt: now,
    tags: input.tags,
  }
  store.records.push(record)
  // Bound growth
  if (store.records.length > 2000) store.records = store.records.slice(-1500)
  saveAtomic(path, store)
  return okResult(record, started, [path])
}

export function memorySearch(
  ctx: ToolExecutionContext,
  query: string,
  options: { repositoryId?: string; scope?: MemoryScope; limit?: number; currentRevision?: string } = {},
): QAToolResult<{ records: QAMemoryRecord[] }> {
  const started = Date.now()
  const path = storePath(ctx, options.repositoryId)
  const store = load(path)
  const limit = options.limit ?? 20
  const candidates = store.records
    .filter(r => !options.scope || r.scope === options.scope)
    .filter(r => !options.repositoryId || r.repositoryId === options.repositoryId)
    // Newest first, so equally good matches come back in that order.
    .reverse()
    .map(r => {
      const stale = Boolean(options.currentRevision && r.sourceRevision && r.sourceRevision !== options.currentRevision)
      return { ...r, stale }
    })
  const records = (query.trim() ? rankText(candidates.map(r => ({ id: r.id, title: r.title, body: `${r.content} ${(r.tags ?? []).join(" ")}`, record: r })), query).map(hit => hit.record) : candidates)
    .slice(0, limit)
  return okResult({ records }, started, [path])
}

export function memoryGet(ctx: ToolExecutionContext, id: string, repositoryId?: string): QAToolResult<QAMemoryRecord> {
  const started = Date.now()
  const path = storePath(ctx, repositoryId)
  const store = load(path)
  const record = store.records.find(r => r.id === id)
  if (!record) return failResult("not_found", `memory record ${id} not found`, started)
  return okResult(record, started, [path])
}

export function memoryUpdate(
  ctx: ToolExecutionContext,
  id: string,
  patch: Partial<Pick<QAMemoryRecord, "title" | "content" | "confidence" | "evidence" | "tags" | "stale" | "sourceRevision">>,
  repositoryId?: string,
): QAToolResult<QAMemoryRecord> {
  const started = Date.now()
  const path = storePath(ctx, repositoryId)
  const store = load(path)
  const idx = store.records.findIndex(r => r.id === id)
  if (idx < 0) return failResult("not_found", `memory record ${id} not found`, started)
  const prev = store.records[idx]!
  const next: QAMemoryRecord = {
    ...prev,
    ...patch,
    title: patch.title ? redact(patch.title) : prev.title,
    content: patch.content ? redact(patch.content) : prev.content,
    updatedAt: (ctx.now?.() ?? new Date()).toISOString(),
  }
  store.records[idx] = next
  saveAtomic(path, store)
  return okResult(next, started, [path])
}

export function memoryForget(ctx: ToolExecutionContext, id: string, repositoryId?: string): QAToolResult<{ deleted: boolean }> {
  const started = Date.now()
  const path = storePath(ctx, repositoryId)
  const store = load(path)
  const before = store.records.length
  store.records = store.records.filter(r => r.id !== id)
  saveAtomic(path, store)
  return okResult({ deleted: store.records.length < before }, started, [path])
}

export function memoryList(
  ctx: ToolExecutionContext,
  options: { repositoryId?: string; scope?: MemoryScope; limit?: number } = {},
): QAToolResult<{ records: QAMemoryRecord[] }> {
  const started = Date.now()
  const path = storePath(ctx, options.repositoryId)
  const store = load(path)
  const records = store.records
    .filter(r => !options.scope || r.scope === options.scope)
    .slice(-(options.limit ?? 50))
    .reverse()
  return okResult({ records }, started, [path])
}

export function memoryCheckpoint(ctx: ToolExecutionContext, repositoryId?: string): QAToolResult<{ checkpointPath: string; count: number }> {
  const started = Date.now()
  const path = storePath(ctx, repositoryId)
  const store = load(path)
  const checkpointPath = `${path}.checkpoint.${Date.now()}.json`
  saveAtomic(checkpointPath, store)
  return okResult({ checkpointPath, count: store.records.length }, started, [checkpointPath])
}

export function memoryRestore(ctx: ToolExecutionContext, checkpointPath: string, repositoryId?: string): QAToolResult<{ restored: number }> {
  const started = Date.now()
  if (!existsSync(checkpointPath)) return failResult("not_found", "checkpoint not found", started)
  // Only restore checkpoints under stateDir
  if (!checkpointPath.startsWith(ctx.stateDir)) {
    return failResult("path_escape", "checkpoint must live under stateDir", started)
  }
  const store = load(checkpointPath)
  const path = storePath(ctx, repositoryId)
  saveAtomic(path, store)
  return okResult({ restored: store.records.length }, started, [path])
}
