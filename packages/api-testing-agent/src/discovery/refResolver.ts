/**
 * Cycle-safe $ref expansion and OpenAPI 3.0 -> JSON Schema 2020-12
 * normalization.
 *
 * Schemas are expanded inline with a bounded depth and cycle truncation so
 * that the resulting model is plain data (serializable) while realistic
 * recursive schemas (e.g. nested comments) still work to a useful depth.
 */

import type { JsonSchema, SpecWarning } from '../domain/models.js';
import { SpecInvalidError } from '../domain/errors.js';
import type { DocumentStore } from './loader.js';

const MAX_SCHEMA_DEPTH = 24;

export interface RefContext {
  store: DocumentStore;
  doc: unknown;
  locationKey: string;
  baseDir?: string;
  originUrl?: string;
  /** Major.minor of the spec (e.g. '3.0') controlling $ref sibling semantics. */
  version: string;
  warnings: SpecWarning[];
}

export interface SplitRef {
  documentRef: string | null;
  pointer: string;
}

export function splitRef(ref: string): SplitRef {
  const hashIndex = ref.indexOf('#');
  if (hashIndex === -1) {
    return { documentRef: ref, pointer: '' };
  }
  if (hashIndex === 0) {
    return { documentRef: null, pointer: ref.slice(1) };
  }
  return { documentRef: ref.slice(0, hashIndex), pointer: ref.slice(hashIndex + 1) };
}

export function decodePointerSegment(segment: string): string {
  return segment.replaceAll('~1', '/').replaceAll('~0', '~');
}

export function resolvePointer(doc: unknown, pointer: string, refForError: string): unknown {
  if (pointer === '' || pointer === '/') return doc;
  const segments = pointer.replace(/^\//, '').split('/').map(decodePointerSegment);
  let current: unknown = doc;
  for (const segment of segments) {
    if (current === null || current === undefined) {
      throw new SpecInvalidError(`Unresolvable $ref '${refForError}': '${segment}' not found`);
    }
    if (Array.isArray(current)) {
      const idx = Number(segment);
      if (!Number.isInteger(idx) || idx < 0 || idx >= current.length) {
        throw new SpecInvalidError(`Unresolvable $ref '${refForError}': index '${segment}' out of range`);
      }
      current = current[idx];
    } else if (typeof current === 'object') {
      const next = (current as Record<string, unknown>)[segment];
      if (next === undefined && !(segment in (current as Record<string, unknown>))) {
        throw new SpecInvalidError(`Unresolvable $ref '${refForError}': '${segment}' not found`);
      }
      current = next;
    } else {
      throw new SpecInvalidError(`Unresolvable $ref '${refForError}': cannot descend into ${typeof current}`);
    }
  }
  return current;
}

function versionAtLeast(actual: string, wanted: string): boolean {
  const [aMajor = 0, aMinor = 0] = actual.split('.').map((n) => Number(n));
  const [wMajor = 0, wMinor = 0] = wanted.split('.').map((n) => Number(n));
  if (aMajor !== wMajor) return aMajor > wMajor;
  return aMinor >= wMinor;
}

/**
 * Normalize an OpenAPI 3.0-style schema in place to 2020-12 semantics:
 * - nullable -> type array including 'null'
 * - exclusiveMinimum/Maximum boolean form -> numeric form
 * - items array (tuple) -> prefixItems (+ additionalItems folded into items)
 */
function normalizeTo202012(record: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...record };

  if (out['nullable'] === true) {
    const type = out['type'];
    if (typeof type === 'string') {
      out['type'] = [type, 'null'];
    } else if (Array.isArray(type)) {
      out['type'] = type.includes('null') ? type : [...type, 'null'];
    } else {
      out['type'] = ['null'];
    }
  }
  delete out['nullable'];

  if (out['exclusiveMinimum'] === true) {
    out['exclusiveMinimum'] = out['minimum'];
    delete out['minimum'];
  } else if (out['exclusiveMinimum'] === false) {
    delete out['exclusiveMinimum'];
  }
  if (out['exclusiveMaximum'] === true) {
    out['exclusiveMaximum'] = out['maximum'];
    delete out['maximum'];
  } else if (out['exclusiveMaximum'] === false) {
    delete out['exclusiveMaximum'];
  }

  if (Array.isArray(out['items'])) {
    out['prefixItems'] = out['items'];
    const additional = out['additionalItems'];
    delete out['additionalItems'];
    if (additional === false) {
      out['items'] = false;
    } else if (additional === true || additional === undefined) {
      delete out['items'];
    } else {
      out['items'] = additional;
    }
  }

  return out;
}

/**
 * Expand all $ref pointers in a schema (async: external documents may need
 * loading). Cycles are truncated with an explicit marker.
 */
export async function expandSchema(
  schema: unknown,
  ctx: RefContext,
  depth = 0,
  seen: readonly string[] = []
): Promise<JsonSchema | undefined> {
  if (schema === null || schema === undefined) return undefined;
  if (schema === true) return {};
  if (schema === false) return { not: {} };
  if (typeof schema !== 'object' || Array.isArray(schema)) {
    throw new SpecInvalidError(`Schema must be an object, received ${typeof schema}`);
  }
  if (depth > MAX_SCHEMA_DEPTH) {
    return { description: 'schema truncated: depth limit reached' };
  }

  const record = schema as Record<string, unknown>;
  const ref = typeof record['$ref'] === 'string' ? (record['$ref'] as string) : undefined;

  if (ref !== undefined) {
    const { documentRef, pointer } = splitRef(ref);
    let doc = ctx.doc;
    let locationKey = ctx.locationKey;
    if (documentRef !== null) {
      const loaded = await ctx.store.loadDocument(documentRef);
      doc = loaded.doc;
      locationKey = loaded.key;
    }
    const refKey = `${locationKey}#${pointer}`;
    if (seen.includes(refKey)) {
      return { description: `circular $ref ${ref} truncated`, 'x-circular': true };
    }
    if (depth >= MAX_SCHEMA_DEPTH - 2) {
      return { description: 'schema truncated: depth limit reached', 'x-truncated': true };
    }
    const target = resolvePointer(doc, pointer, ref);
    const targetCtx: RefContext = { ...ctx, doc, locationKey };
    const expanded = await expandSchema(target, targetCtx, depth + 1, [...seen, refKey]);
    const hasSiblings = Object.keys(record).some((k) => k !== '$ref');
    if (hasSiblings) {
      if (versionAtLeast(ctx.version, '3.1')) {
        // 3.1+: $ref siblings are applied alongside the referenced schema.
        const siblingExpanded = await expandSchema(
          (() => {
            const { ...rest } = record;
            delete (rest as Record<string, unknown>)['$ref'];
            return rest;
          })(),
          ctx,
          depth + 1,
          seen
        );
        return { ...(expanded ?? {}), ...(siblingExpanded ?? {}) } as JsonSchema;
      }
      ctx.warnings.push({
        code: 'ref-siblings-ignored',
        message: `3.0 document: fields alongside $ref '${ref}' are ignored per OpenAPI 3.0 semantics`,
        severity: 'warning'
      });
    }
    return expanded;
  }

  const normalized = normalizeTo202012(record);
  const out: Record<string, unknown> = { ...normalized };

  // Recurse into nested schema-valued keywords.
  const properties = out['properties'];
  if (properties && typeof properties === 'object' && !Array.isArray(properties)) {
    const expandedProps: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(properties as Record<string, unknown>)) {
      expandedProps[key] = await expandSchema(value, ctx, depth + 1, seen);
    }
    out['properties'] = expandedProps;
  }

  for (const keyword of ['items', 'additionalProperties', 'not'] as const) {
    const value = out[keyword];
    if (value !== null && value !== undefined && typeof value === 'object' && !Array.isArray(value)) {
      out[keyword] = await expandSchema(value, ctx, depth + 1, seen);
    }
  }

  for (const keyword of ['allOf', 'anyOf', 'oneOf', 'prefixItems'] as const) {
    const value = out[keyword];
    if (Array.isArray(value)) {
      const expanded: unknown[] = [];
      for (const entry of value) {
        expanded.push(await expandSchema(entry, ctx, depth + 1, seen));
      }
      out[keyword] = expanded;
    }
  }

  return out as unknown as JsonSchema;
}
