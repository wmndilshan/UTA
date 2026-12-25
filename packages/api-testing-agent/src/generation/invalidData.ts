/**
 * Negative (invalid) request generation.
 *
 * Each mutation violates exactly ONE constraint and records whether that
 * constraint is documented in the authoritative contract. Documented
 * violations that the server accepts become validation_gap findings;
 * undocumented ones stay INCONCLUSIVE observations.
 */

import type { ApiOperation, JsonSchema, ViolationDescriptor } from '../domain/models.js';
import type { Rng } from './rng.js';
import type { GeneratedRequest } from './validData.js';
import { schemaTypes } from './validData.js';
import { cloneRequest, fieldPathToSegments, removeDeep, setDeep } from './requestMutation.js';

export interface NegativeCase {
  request: GeneratedRequest;
  violation: ViolationDescriptor;
  /** Lower rank = higher priority when the case budget is tight. */
  rank: number;
}

interface Mutation {
  violation: ViolationDescriptor;
  rank: number;
  apply: (request: GeneratedRequest) => void;
}

const STRICT_FORMATS: Record<string, string> = {
  email: 'not-an-email',
  idn_email: 'not-an-email',
  uuid: 'not-a-uuid',
  date: 'not-a-date',
  'date-time': 'not-a-datetime',
  time: 'not-a-time',
  uri: 'not a uri',
  uriReference: 'not a uri',
  ipv4: '999.999.999.999',
  ipv6: 'not-an-ipv6',
  hostname: 'not_a_hostname'
};

function typeMismatchValue(types: string[]): unknown {
  if (types.includes('string')) return 42;
  if (types.includes('integer')) return 'not-an-integer';
  if (types.includes('number')) return 'not-a-number';
  if (types.includes('boolean')) return 'not-a-boolean';
  if (types.includes('array')) return { not: 'an-array' };
  if (types.includes('object')) return 'not-an-object';
  return 'wrong-type';
}

function collectPrimitiveMutations(schema: JsonSchema | undefined, field: string, mutations: Mutation[], isUrlParam = false): void {
  if (!schema) return;
  const types = schemaTypes(schema);
  // String URL params are strings on the wire: "type" and "null" mutations
  // are meaningless after serialization and would only produce false alarms.
  const wireMeaningless = isUrlParam && types.includes('string');

  if (types.length > 0 && !types.includes('unknown') && !wireMeaningless) {
    mutations.push({
      violation: {
        kind: 'type',
        field,
        documented: true,
        expected: `${field} must be of type ${types.join('|')}`,
        actual: 'wrong type'
      },
      rank: 2,
      apply: (request) => applyBodyOrQuery(request, field, typeMismatchValue(types))
    });
  }

  const enumValues = schema['enum'] as Array<string | number | boolean | null> | undefined;
  if (enumValues !== undefined && enumValues.length > 0) {
    const first = enumValues.find((v) => v !== null);
    const badValue = typeof first === 'number' ? (Math.max(...enumValues.filter((v) => typeof v === 'number')) + 1) : 'zz-not-an-enum-value';
    mutations.push({
      violation: {
        kind: 'enum',
        field,
        documented: true,
        expected: `${field} must be one of ${enumValues.map((v) => JSON.stringify(v)).join(', ')}`,
        actual: JSON.stringify(badValue)
      },
      rank: 2,
      apply: (request) => applyBodyOrQuery(request, field, badValue)
    });
  }

  const format = schema['format'] !== undefined ? String(schema['format']) : undefined;
  if (format !== undefined && STRICT_FORMATS[format] !== undefined) {
    mutations.push({
      violation: {
        kind: 'format',
        field,
        documented: true,
        expected: `${field} must be a valid ${format}`,
        actual: STRICT_FORMATS[format]
      },
      rank: 2,
      apply: (request) => applyBodyOrQuery(request, field, STRICT_FORMATS[format])
    });
  }

  const minLength = schema['minLength'] !== undefined ? Number(schema['minLength']) : undefined;
  if (minLength !== undefined && minLength > 0) {
    mutations.push({
      violation: {
        kind: 'minLength',
        field,
        documented: true,
        expected: `${field} must have at least ${minLength} characters`,
        actual: 'empty string'
      },
      rank: 3,
      apply: (request) => applyBodyOrQuery(request, field, '')
    });
  }

  const maxLength = schema['maxLength'] !== undefined ? Number(schema['maxLength']) : undefined;
  if (maxLength !== undefined) {
    mutations.push({
      violation: {
        kind: 'maxLength',
        field,
        documented: true,
        expected: `${field} must have at most ${maxLength} characters`,
        actual: `${Math.min(maxLength + 1, 300)} characters`
      },
      rank: 3,
      apply: (request) => applyBodyOrQuery(request, field, 'x'.repeat(Math.min(maxLength + 1, 300)))
    });
  }

  if (schema['pattern'] !== undefined) {
    mutations.push({
      violation: {
        kind: 'pattern',
        field,
        documented: true,
        expected: `${field} must match pattern ${String(schema['pattern'])}`,
        actual: 'zz-pattern-violation!'
      },
      rank: 3,
      apply: (request) => applyBodyOrQuery(request, field, 'zz-pattern-violation!')
    });
  }

  // Numeric bounds.
  if (types.includes('integer') || types.includes('number')) {
    const integer = types.includes('integer');
    const minimum = schema['minimum'] !== undefined ? Number(schema['minimum']) : undefined;
    const exclusiveMinimum = schema['exclusiveMinimum'] !== undefined ? Number(schema['exclusiveMinimum']) : undefined;
    const maximum = schema['maximum'] !== undefined ? Number(schema['maximum']) : undefined;
    const exclusiveMaximum = schema['exclusiveMaximum'] !== undefined ? Number(schema['exclusiveMaximum']) : undefined;

    if (minimum !== undefined) {
      const bad = integer ? minimum - 1 : minimum - 0.5;
      mutations.push({
        violation: { kind: 'minimum', field, documented: true, expected: `${field} must be >= ${minimum}`, actual: String(bad) },
        rank: 3,
        apply: (request) => applyBodyOrQuery(request, field, bad)
      });
    } else if (exclusiveMinimum !== undefined) {
      mutations.push({
        violation: { kind: 'exclusive-minimum', field, documented: true, expected: `${field} must be > ${exclusiveMinimum}`, actual: String(exclusiveMinimum) },
        rank: 3,
        apply: (request) => applyBodyOrQuery(request, field, exclusiveMinimum)
      });
    }
    if (maximum !== undefined) {
      const bad = integer ? maximum + 1 : maximum + 0.5;
      mutations.push({
        violation: { kind: 'maximum', field, documented: true, expected: `${field} must be <= ${maximum}`, actual: String(bad) },
        rank: 3,
        apply: (request) => applyBodyOrQuery(request, field, bad)
      });
    } else if (exclusiveMaximum !== undefined) {
      mutations.push({
        violation: { kind: 'exclusive-maximum', field, documented: true, expected: `${field} must be < ${exclusiveMaximum}`, actual: String(exclusiveMaximum) },
        rank: 3,
        apply: (request) => applyBodyOrQuery(request, field, exclusiveMaximum)
      });
    }
  }

  if (!types.includes('null') && !wireMeaningless) {
    mutations.push({
      violation: { kind: 'null', field, documented: true, expected: `${field} must not be null`, actual: 'null' },
      rank: 4,
      apply: (request) => applyBodyOrQuery(request, field, null)
    });
  }

  // Array-specific.
  if (types.includes('array')) {
    const minItems = schema['minItems'] !== undefined ? Number(schema['minItems']) : undefined;
    const maxItems = schema['maxItems'] !== undefined ? Number(schema['maxItems']) : undefined;
    if (minItems !== undefined && minItems > 0) {
      mutations.push({
        violation: { kind: 'minItems', field, documented: true, expected: `${field} must have at least ${minItems} items`, actual: 'empty array' },
        rank: 3,
        apply: (request) => applyBodyOrQuery(request, field, [])
      });
    }
    if (maxItems !== undefined) {
      const over = Math.min(maxItems + 1, 10);
      mutations.push({
        violation: { kind: 'maxItems', field, documented: true, expected: `${field} must have at most ${maxItems} items`, actual: `${over} items` },
        rank: 3,
        apply: (request) => applyBodyOrQuery(request, field, Array.from({ length: over }, (_, i) => `item-${i}`))
      });
    }
    const items = schema['items'];
    if (items && items !== true && typeof items === 'object' && !Array.isArray(items)) {
      const itemTypes = schemaTypes(items as JsonSchema);
      mutations.push({
        violation: {
          kind: 'type',
          field: `${field}[0]`,
          documented: true,
          expected: `items of ${field} must be of type ${itemTypes.join('|')}`,
          actual: 'wrong item type'
        },
        rank: 4,
        apply: (request) => applyBodyOrQuery(request, `${field}[0]`, typeMismatchValue(itemTypes))
      });
    }
  }
}

function applyBodyOrQuery(request: GeneratedRequest, field: string, value: unknown): void {
  if (field.startsWith('query.')) {
    request.query[field.slice(6)] = value as string | number | boolean | undefined;
    return;
  }
  if (field.startsWith('header.')) {
    request.headers[field.slice(7)] = value === null ? 'null' : String(value);
    return;
  }
  if (request.body === undefined || request.body === null || typeof request.body !== 'object') {
    request.body = value;
    return;
  }
  setDeep(request.body as Record<string, unknown>, fieldPathToSegments(field), value);
}

function collectBodyMutations(op: ApiOperation, mutations: Mutation[]): void {
  const mediaType = op.requestBody?.content;
  if (!mediaType) return;
  const jsonKey = Object.keys(mediaType).find((mt) => /^application\/(.*\+)?json$/i.test(mt));
  if (jsonKey === undefined) return;
  const schema = mediaType[jsonKey]?.schema;
  if (!schema) return;

  const types = schemaTypes(schema);
  if (types.includes('object')) {
    const properties = (schema['properties'] as Record<string, JsonSchema> | undefined) ?? {};
    const required = new Set((schema['required'] as string[] | undefined) ?? []);
    for (const [name, propertySchema] of Object.entries(properties)) {
      const field = `body.${name}`;
      if (required.has(name)) {
        mutations.push({
          violation: {
            kind: 'missing-required',
            field,
            documented: true,
            expected: `${field} is required`,
            actual: 'field removed'
          },
          rank: 1,
          apply: (request) => {
            if (request.body !== undefined && typeof request.body === 'object' && !Array.isArray(request.body)) {
              removeDeep(request.body as Record<string, unknown>, fieldPathToSegments(field));
            }
          }
        });
      }
      collectPrimitiveMutations(propertySchema, field, mutations);
    }
    if (schema['additionalProperties'] === false) {
      mutations.push({
        violation: {
          kind: 'additional-properties',
          field: 'body.xUnexpectedExtraField',
          documented: true,
          expected: 'body must not contain properties beyond the documented schema',
          actual: 'added unexpected property'
        },
        rank: 4,
        apply: (request) => {
          if (request.body !== undefined && typeof request.body === 'object' && !Array.isArray(request.body)) {
            (request.body as Record<string, unknown>)['xUnexpectedExtraField'] = 'surprise';
          }
        }
      });
    }
  } else {
    collectPrimitiveMutations(schema, 'body', mutations);
  }
}

function collectParamMutations(op: ApiOperation, mutations: Mutation[]): void {
  for (const param of op.parameters) {
    if (param.in === 'path') {
      // Path parameters are URL strings; type/format semantics are ambiguous.
      // Negative mutations against path params are intentionally skipped.
      continue;
    }
    const field = `${param.in}.${param.name}`;
    if (param.in === 'query' && param.required) {
      mutations.push({
        violation: {
          kind: 'missing-parameter',
          field,
          documented: true,
          expected: `${field} is a required parameter`,
          actual: 'parameter removed'
        },
        rank: 1,
        apply: (request) => delete request.query[param.name]
      });
    }
    collectPrimitiveMutations(param.schema, field, mutations, true);
  }
}

function collectTransportMutations(op: ApiOperation, mutations: Mutation[]): void {
  if (op.requestBody === undefined) return;
  const hasJson = Object.keys(op.requestBody.content).some((mt) => /json/i.test(mt));
  if (hasJson) {
    mutations.push({
      violation: {
        kind: 'malformed',
        field: 'body',
        documented: false,
        expected: 'malformed JSON should be rejected with 4xx',
        actual: 'sent syntactically invalid JSON'
      },
      rank: 5,
      apply: (request) => {
        request.body = '{this is not valid json';
        request.contentType = 'application/json';
      }
    });
    mutations.push({
      violation: {
        kind: 'content-type',
        field: 'body',
        documented: false,
        expected: 'unsupported content type should be rejected with 415',
        actual: 'sent text/plain to a JSON endpoint'
      },
      rank: 5,
      apply: (request) => {
        request.body = 'plain text body';
        request.contentType = 'text/plain';
      }
    });
  }
}

export function generateNegativeCases(
  op: ApiOperation,
  base: GeneratedRequest,
  _rng: Rng,
  opts: { maxCases: number }
): NegativeCase[] {
  const mutations: Mutation[] = [];
  collectBodyMutations(op, mutations);
  collectParamMutations(op, mutations);
  collectTransportMutations(op, mutations);

  mutations.sort((a, b) => a.rank - b.rank || a.violation.field.localeCompare(b.violation.field));

  const cases: NegativeCase[] = [];
  for (const mutation of mutations.slice(0, Math.max(0, opts.maxCases))) {
    const request = cloneRequest(base);
    mutation.apply(request);
    cases.push({ request, violation: mutation.violation, rank: mutation.rank });
  }
  return cases;
}
