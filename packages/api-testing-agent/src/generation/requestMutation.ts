/**
 * Shared request mutation helpers for negative and boundary generation.
 */

import type { GeneratedRequest } from './validData.js';

export function deepClone<T>(value: T): T {
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map((v) => deepClone(v)) as unknown as T;
  const out: Record<string, unknown> = {};
  for (const [key, v] of Object.entries(value as Record<string, unknown>)) {
    out[key] = deepClone(v);
  }
  return out as unknown as T;
}

export function cloneRequest(request: GeneratedRequest): GeneratedRequest {
  return {
    pathParams: { ...request.pathParams },
    query: { ...request.query },
    headers: { ...request.headers },
    body: deepClone(request.body),
    contentType: request.contentType,
    usedExample: request.usedExample
  };
}

export function fieldPathToSegments(field: string): string[] {
  const bodyPath = field.startsWith('body.') ? field.slice(5) : field;
  return bodyPath
    .replace(/\[(\d+)\]/g, '.$1')
    .split('.')
    .filter((s) => s.length > 0);
}

export function setDeep(root: Record<string, unknown>, segments: string[], value: unknown): void {
  let current: Record<string, unknown> | unknown[] = root;
  for (let i = 0; i < segments.length - 1; i++) {
    const seg = segments[i] as string;
    const nextSeg = segments[i + 1] as string;
    const container = current as Record<string, unknown>;
    let next = container[seg];
    if (next === null || typeof next !== 'object') {
      next = /^\d+$/.test(nextSeg) ? [] : {};
      container[seg] = next;
    }
    current = next as Record<string, unknown> | unknown[];
  }
  const last = segments[segments.length - 1] as string;
  (current as Record<string, unknown>)[last] = value;
}

export function removeDeep(root: Record<string, unknown>, segments: string[]): void {
  if (segments.length === 0) return;
  let current: unknown = root;
  for (let i = 0; i < segments.length - 1; i++) {
    const seg = segments[i] as string;
    if (current === null || typeof current !== 'object') return;
    current = (current as Record<string, unknown>)[seg];
  }
  if (current === null || typeof current !== 'object') return;
  const last = segments[segments.length - 1] as string;
  if (Array.isArray(current)) {
    const idx = Number(last);
    if (Number.isInteger(idx)) current.splice(idx, 1);
    return;
  }
  delete (current as Record<string, unknown>)[last];
}
