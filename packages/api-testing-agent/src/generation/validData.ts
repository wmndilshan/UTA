/**
 * Valid request generation.
 *
 * Deterministic, schema-driven generation of conforming values. Priority:
 * schema-level const/enum > example/default > synthesized values. All sizes
 * are bounded so payloads never explode.
 */

import type { ApiOperation, JsonSchema, ParameterSpec } from '../domain/models.js';
import type { Rng } from './rng.js';

const MAX_DEPTH = 5;
const WORD_CHARS = 'abcdefghijklmnopqrstuvwxyz';

export interface GeneratedRequest {
  pathParams: Record<string, string>;
  query: Record<string, string | number | boolean | undefined>;
  headers: Record<string, string>;
  body?: unknown;
  contentType?: string;
  usedExample: boolean;
}

export function word(rng: Rng, length?: number): string {
  const len = length ?? rng.int(5, 10);
  let out = '';
  for (let i = 0; i < len; i++) {
    out += WORD_CHARS[rng.int(0, WORD_CHARS.length - 1)];
  }
  return out;
}

function hex(rng: Rng, count: number): string {
  let out = '';
  const digits = '0123456789abcdef';
  for (let i = 0; i < count; i++) {
    out += digits[rng.int(0, 15)];
  }
  return out;
}

export function uuidV4(rng: Rng): string {
  return `${hex(rng, 8)}-${hex(rng, 4)}-4${hex(rng, 3)}-a${hex(rng, 3)}-${hex(rng, 12)}`;
}

function isoDate(rng: Rng): string {
  const year = rng.int(2024, 2026);
  const month = rng.int(1, 12);
  const day = rng.int(1, 28);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${year}-${pad(month)}-${pad(day)}`;
}

function isoDateTime(rng: Rng): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${isoDate(rng)}T${pad(rng.int(0, 23))}:${pad(rng.int(0, 59))}:${pad(rng.int(0, 59))}Z`;
}

const FORMAT_GENERATORS: Record<string, (rng: Rng) => string> = {
  email: (rng) => `${word(rng, 6)}.${word(rng, 6)}@example.test`,
  idn_email: (rng) => `${word(rng, 6)}@example.test`,
  uuid: uuidV4,
  'date-time': isoDateTime,
  date: isoDate,
  time: () => '12:30:45Z',
  duration: () => 'PT1H30M',
  uri: (rng) => `https://${word(rng, 6)}.example.test/${word(rng, 4)}`,
  uriReference: (rng) => `/${word(rng, 4)}/${word(rng, 4)}`,
  iri: (rng) => `https://example.test/${word(rng, 4)}`,
  uriTemplate: (rng) => `https://example.test/{${word(rng, 4)}}`,
  ipv4: () => '192.0.2.10',
  ipv6: () => '2001:db8::10',
  hostname: () => 'api.example.test',
  'idn-hostname': () => 'api.example.test',
  password: (rng) => `Pw-${word(rng, 10)}-${rng.int(100, 999)}`,
  byte: () => 'aGVsbG8gd29ybGQ=',
  binary: () => 'binary-payload-0123456789',
  regex: () => '^[a-z]+$',
  jsonpointer: () => '/data/0/id'
};

function isMarkerSchema(schema: JsonSchema): boolean {
  return schema['x-circular'] === true || schema['x-truncated'] === true;
}

export function schemaTypes(schema: JsonSchema): string[] {
  if (schema['type'] !== undefined) {
    return Array.isArray(schema['type']) ? [...schema['type']] : [String(schema['type'])];
  }
  if (schema['properties'] !== undefined || schema['required'] !== undefined) return ['object'];
  if (schema['items'] !== undefined || schema['prefixItems'] !== undefined) return ['array'];
  if (schema['enum'] !== undefined) {
    const first = schema['enum'].find((e) => e !== null);
    if (first !== undefined) return [typeof first === 'number' ? (Number.isInteger(first) ? 'integer' : 'number') : typeof first];
  }
  if (schema['const'] !== undefined && schema['const'] !== null) {
    return [typeof schema['const'] === 'number' ? 'number' : typeof schema['const']];
  }
  return ['string'];
}

function mergeAllOf(schema: JsonSchema): JsonSchema {
  const parts = (schema['allOf'] as JsonSchema[] | undefined) ?? [];
  const merged: Record<string, unknown> = { ...schema };
  delete merged['allOf'];
  const properties: Record<string, unknown> = { ...((merged['properties'] as Record<string, unknown> | undefined) ?? {}) };
  const required = new Set<string>((merged['required'] as string[] | undefined) ?? []);
  let type: string[] | undefined = merged['type'] !== undefined ? (Array.isArray(merged['type']) ? [...(merged['type'] as string[])] : [String(merged['type'])]) : undefined;

  for (const part of parts) {
    const resolved = part['allOf'] !== undefined ? mergeAllOf(part) : part;
    for (const [key, value] of Object.entries(resolved['properties'] ?? {})) {
      const existing = properties[key];
      properties[key] = existing && typeof existing === 'object' && typeof value === 'object'
        ? { ...(existing as object), ...(value as object) }
        : value;
    }
    for (const req of (resolved['required'] as string[] | undefined) ?? []) required.add(req);
    if (resolved['minimum'] !== undefined) merged['minimum'] = Math.max(Number(merged['minimum'] ?? -Infinity), Number(resolved['minimum']));
    if (resolved['maximum'] !== undefined) merged['maximum'] = Math.min(Number(merged['maximum'] ?? Infinity), Number(resolved['maximum']));
    if (resolved['minLength'] !== undefined) merged['minLength'] = Math.max(Number(merged['minLength'] ?? 0), Number(resolved['minLength']));
    if (resolved['maxLength'] !== undefined) merged['maxLength'] = Math.min(Number(merged['maxLength'] ?? Infinity), Number(resolved['maxLength']));
    if (resolved['items'] !== undefined && merged['items'] === undefined) merged['items'] = resolved['items'];
    if (resolved['enum'] !== undefined) {
      merged['enum'] = (merged['enum'] as unknown[] | undefined)
        ? (merged['enum'] as unknown[]).filter((v) => (resolved['enum'] as unknown[]).includes(v))
        : resolved['enum'];
    }
    if (resolved['type'] !== undefined) {
      const partTypes = Array.isArray(resolved['type']) ? [...(resolved['type'] as string[])] : [String(resolved['type'])];
      type = type ? type.filter((t) => partTypes.includes(t) || t === 'null') : partTypes;
    }
  }
  merged['properties'] = properties;
  merged['required'] = [...required];
  if (type) merged['type'] = type;
  return merged as unknown as JsonSchema;
}

function computeLower(schema: JsonSchema, integer: boolean): number | undefined {
  const exclusiveMin = schema['exclusiveMinimum'] !== undefined ? Number(schema['exclusiveMinimum']) : undefined;
  const min = schema['minimum'] !== undefined ? Number(schema['minimum']) : undefined;
  if (exclusiveMin !== undefined) return exclusiveMin + (integer ? 1 : 0.5);
  return min;
}

function computeUpper(schema: JsonSchema, integer: boolean): number | undefined {
  const exclusiveMax = schema['exclusiveMaximum'] !== undefined ? Number(schema['exclusiveMaximum']) : undefined;
  const max = schema['maximum'] !== undefined ? Number(schema['maximum']) : undefined;
  if (exclusiveMax !== undefined) return exclusiveMax - (integer ? 1 : 0.5);
  return max;
}

function generateNumber(schema: JsonSchema, rng: Rng, integer: boolean): number {
  const rawLower = computeLower(schema, integer);
  const rawUpper = computeUpper(schema, integer);
  let lower: number;
  let upper: number;
  if (rawLower === undefined && rawUpper === undefined) {
    lower = 1;
    upper = 99;
  } else if (rawLower === undefined) {
    upper = rawUpper as number;
    lower = Math.min(upper, 1) - 10;
  } else if (rawUpper === undefined) {
    lower = rawLower;
    upper = lower + 99;
  } else {
    lower = rawLower;
    upper = rawUpper;
  }
  if (lower > upper) return lower;
  const multipleOf = schema['multipleOf'] !== undefined ? Number(schema['multipleOf']) : undefined;
  if (multipleOf !== undefined && multipleOf > 0) {
    const start = Math.ceil(lower / multipleOf) * multipleOf;
    if (start <= upper) return start;
    return lower;
  }
  if (integer) return rng.int(Math.ceil(lower), Math.floor(upper));
  return rng.float(lower, upper);
}

function generateString(schema: JsonSchema, rng: Rng): string {
  const format = schema['format'] !== undefined ? String(schema['format']) : undefined;
  let value: string | undefined;
  if (format !== undefined) {
    const generator = FORMAT_GENERATORS[format];
    if (generator) value = generator(rng);
  }
  if (value === undefined) {
    const minLength = schema['minLength'] !== undefined ? Number(schema['minLength']) : undefined;
    const maxLength = schema['maxLength'] !== undefined ? Number(schema['maxLength']) : undefined;
    let lo = Math.max(minLength ?? 5, 1);
    let hi = Math.min(maxLength ?? lo + 8, Math.max(lo + 8, lo));
    if (maxLength !== undefined && maxLength < lo) lo = hi = maxLength;
    if (hi < lo) hi = lo;
    value = word(rng, rng.int(lo, hi));
    const pattern = schema['pattern'] !== undefined ? String(schema['pattern']) : undefined;
    if (pattern !== undefined) {
      value = matchPatternBestEffort(pattern, rng, value);
    }
  }
  return value;
}

/** Best-effort pattern satisfaction; documented limitation for exotic regexes. */
function matchPatternBestEffort(pattern: string, rng: Rng, fallback: string): string {
  const candidates = [fallback, word(rng, 8), `abc123`, `123456`, `a-b_c`, `ABCDEF`, word(rng, 12)];
  try {
    const re = new RegExp(pattern);
    for (const candidate of candidates) {
      if (re.test(candidate)) return candidate;
    }
    // Try a couple of deterministic variations before giving up.
    for (let i = 0; i < 5; i++) {
      const candidate = `${word(rng, 8)}${rng.int(0, 999)}`;
      if (re.test(candidate)) return candidate;
    }
  } catch {
    // Invalid regex in the contract: use the fallback and let validation report it.
  }
  return fallback;
}

export function generateValidValue(schema: JsonSchema | undefined, rng: Rng, depth = 0): unknown {
  if (schema === undefined || schema === null) return word(rng, 6);
  if (isMarkerSchema(schema)) return {};
  if (depth > MAX_DEPTH) return {};

  if (schema['allOf'] !== undefined && schema['allOf'] !== null) {
    return generateValidValue(mergeAllOf(schema), rng, depth);
  }
  if (schema['anyOf'] !== undefined || schema['oneOf'] !== undefined) {
    const branches = (schema['anyOf'] ?? schema['oneOf']) as JsonSchema[];
    const viable = branches.filter((b) => !schemaTypes(b).includes('null'));
    const chosen = viable.length > 0 ? rng.pick(viable) : branches[0];
    return generateValidValue(chosen, rng, depth + 1);
  }

  if (schema['const'] !== undefined) return schema['const'];
  if (schema['enum'] !== undefined) {
    const values = schema['enum'].filter((v) => v !== null);
    return values.length > 0 ? rng.pick(values) : null;
  }
  if (schema['example'] !== undefined) return schema['example'];
  if (schema['default'] !== undefined) return schema['default'];

  const types = schemaTypes(schema).filter((t) => t !== 'null');
  const type = types[0] ?? 'string';
  switch (type) {
    case 'string':
      return generateString(schema, rng);
    case 'integer':
      return generateNumber(schema, rng, true);
    case 'number':
      return generateNumber(schema, rng, false);
    case 'boolean':
      return rng.bool();
    case 'array':
      return generateArray(schema, rng, depth);
    case 'object':
      return generateObject(schema, rng, depth);
    default:
      return word(rng, 6);
  }
}

function generateArray(schema: JsonSchema, rng: Rng, depth: number): unknown[] {
  const prefixItems = (schema['prefixItems'] as JsonSchema[] | undefined) ?? [];
  const items = schema['items'];
  const minItems = schema['minItems'] !== undefined ? Number(schema['minItems']) : 0;
  const maxItems = schema['maxItems'] !== undefined ? Number(schema['maxItems']) : undefined;

  const out: unknown[] = prefixItems.map((itemSchema, i) => generateValidValue(itemSchema, rng, depth + 1));
  if (items === false) return out;

  const additionalTarget = Math.max(minItems, prefixItems.length + rng.int(1, 3), 1);
  const target = Math.min(additionalTarget, maxItems ?? additionalTarget, prefixItems.length + 5);
  const itemSchema = items && items !== true ? (items as JsonSchema) : { type: 'string' };
  while (out.length < target) {
    out.push(generateValidValue(itemSchema, rng, depth + 1));
  }
  if (out.length > (maxItems ?? out.length)) out.length = maxItems as number;
  return out;
}

function generateObject(schema: JsonSchema, rng: Rng, depth: number): Record<string, unknown> {
  const properties = (schema['properties'] as Record<string, JsonSchema> | undefined) ?? {};
  const required = new Set((schema['required'] as string[] | undefined) ?? []);
  const out: Record<string, unknown> = {};
  for (const [name, propertySchema] of Object.entries(properties)) {
    const include = required.has(name) || rng.next() < 0.5;
    if (include) {
      out[name] = generateValidValue(propertySchema, rng, depth + 1);
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Request-level generation
// ---------------------------------------------------------------------------

export function preferredBodyMediaType(op: ApiOperation): { mediaType: string; schema?: JsonSchema; example?: unknown } | undefined {
  const content = op.requestBody?.content;
  if (!content) return undefined;
  const jsonKey = Object.keys(content).find((mt) => /^application\/(.*\+)?json$/i.test(mt));
  const key = jsonKey ?? Object.keys(content).find((mt) => content[mt]?.schema !== undefined);
  if (key === undefined) return undefined;
  const media = content[key];
  if (!media) return undefined;
  const exampleValue = media.example ?? Object.values(media.examples ?? {})[0]?.value;
  return { mediaType: key, schema: media.schema, example: exampleValue };
}

function generateParamValue(param: ParameterSpec, rng: Rng): string | number | boolean | undefined {
  if (param.example !== undefined && typeof param.example !== 'object') return param.example as string | number | boolean;
  const schema = param.schema;
  if (!schema) return word(rng, 6);
  const value = generateValidValue(schema, rng);
  if (value === null || value === undefined) return undefined;
  if (typeof value === 'object') return JSON.stringify(value);
  return value as string | number | boolean;
}

export function generateValidRequest(op: ApiOperation, rng: Rng, opts?: { useExamples?: boolean }): GeneratedRequest {
  const useExamples = opts?.useExamples ?? true;
  const pathParams: Record<string, string> = {};
  const query: Record<string, string | number | boolean | undefined> = {};
  const headers: Record<string, string> = {};

  for (const param of op.parameters) {
    const value = generateParamValue(param, rng);
    if (param.in === 'path') {
      pathParams[param.name] = value === undefined ? word(rng, 6) : String(value);
    } else if (param.in === 'query') {
      if (param.required || rng.next() < 0.35) {
        query[param.name] = value;
      }
    } else if (param.in === 'header' && param.required && value !== undefined) {
      headers[param.name] = String(value);
    }
  }

  let body: unknown;
  let contentType: string | undefined;
  let usedExample = false;
  const media = preferredBodyMediaType(op);
  if (media !== undefined && op.requestBody !== undefined) {
    contentType = media.mediaType;
    if (useExamples && media.example !== undefined) {
      body = media.example;
      usedExample = true;
    } else if (media.schema !== undefined) {
      body = generateValidValue(media.schema, rng);
    } else {
      body = {};
    }
  }

  return { pathParams, query, headers, body, contentType, usedExample };
}
