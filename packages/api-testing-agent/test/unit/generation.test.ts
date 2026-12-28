import { describe, expect, it } from 'vitest';
import type { ApiOperation, JsonSchema } from '../../src/domain/models.js';
import { createRng } from '../../src/generation/rng.js';
import { generateValidValue, generateValidRequest } from '../../src/generation/validData.js';
import { generateNegativeCases } from '../../src/generation/invalidData.js';
import { generateBoundaryCases } from '../../src/generation/boundaryData.js';
import { generatePropertyVariations } from '../../src/generation/propertyGenerator.js';

function makeOp(overrides: Partial<ApiOperation> = {}): ApiOperation {
  return {
    id: 'createUser',
    operationId: 'createUser',
    method: 'POST',
    path: '/users',
    tags: [],
    deprecated: false,
    parameters: [],
    responses: {},
    security: [],
    invariants: [],
    provenance: 'SPECIFIED',
    ...overrides
  };
}

describe('valid value generation', () => {
  it('honors enums, bounds and determinism', () => {
    const schema: JsonSchema = {
      type: 'object',
      required: ['role', 'count'],
      properties: {
        role: { type: 'string', enum: ['admin', 'user', 'guest'] },
        count: { type: 'integer', minimum: 1, maximum: 10, multipleOf: 1 },
        note: { type: 'string', minLength: 2, maxLength: 8 }
      }
    };
    const a = generateValidValue(schema, createRng(7));
    const b = generateValidValue(schema, createRng(7));
    expect(a).toEqual(b);

    const value = a as Record<string, unknown>;
    expect(['admin', 'user', 'guest']).toContain(value['role']);
    const count = value['count'] as number;
    expect(count).toBeGreaterThanOrEqual(1);
    expect(count).toBeLessThanOrEqual(10);
    expect(Number.isInteger(count)).toBe(true);
    const note = value['note'] as string | undefined;
    if (note !== undefined) {
      expect(note.length).toBeGreaterThanOrEqual(2);
      expect(note.length).toBeLessThanOrEqual(8);
    }
  });

  it('generates format-correct values', () => {
    const email = generateValidValue({ type: 'string', format: 'email' }, createRng(1));
    expect(String(email)).toMatch(/^[^@\s]+@[^@\s]+\.[^@\s]+$/);
    const uuid = generateValidValue({ type: 'string', format: 'uuid' }, createRng(2));
    expect(String(uuid)).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-a[0-9a-f]{3}-[0-9a-f]{12}$/);
    const date = generateValidValue({ type: 'string', format: 'date' }, createRng(3));
    expect(String(date)).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    const dateTime = generateValidValue({ type: 'string', format: 'date-time' }, createRng(4));
    expect(String(dateTime)).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
    const uri = generateValidValue({ type: 'string', format: 'uri' }, createRng(5));
    expect(String(uri)).toMatch(/^https?:\/\//);
  });

  it('never generates null for nullable fields in valid mode', () => {
    for (let seed = 0; seed < 20; seed++) {
      const value = generateValidValue({ type: ['string', 'null'], minLength: 1 }, createRng(seed));
      expect(value).not.toBeNull();
    }
  });

  it('merges allOf constraints', () => {
    const schema: JsonSchema = {
      allOf: [
        { type: 'object', required: ['name'], properties: { name: { type: 'string', minLength: 1 } } },
        { required: ['email'], properties: { email: { type: 'string', format: 'email' } } }
      ]
    };
    const value = generateValidValue(schema, createRng(9)) as Record<string, unknown>;
    expect(typeof value['name']).toBe('string');
    expect(typeof value['email']).toBe('string');
  });

  it('picks a branch from anyOf', () => {
    const schema: JsonSchema = {
      anyOf: [{ type: 'integer', minimum: 10, maximum: 20 }, { type: 'string', minLength: 3 }]
    };
    const value = generateValidValue(schema, createRng(11));
    expect(typeof value === 'number' || typeof value === 'string').toBe(true);
  });

  it('handles nested objects and bounded arrays', () => {
    const schema: JsonSchema = {
      type: 'object',
      required: ['tags', 'address'],
      properties: {
        tags: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 3 },
        address: {
          type: 'object',
          required: ['city'],
          properties: { city: { type: 'string' } }
        }
      }
    };
    const value = generateValidValue(schema, createRng(21)) as Record<string, unknown>;
    const tags = value['tags'] as unknown[];
    expect(tags.length).toBeGreaterThanOrEqual(1);
    expect(tags.length).toBeLessThanOrEqual(3);
    const address = value['address'] as Record<string, unknown>;
    expect(typeof address['city']).toBe('string');
  });

  it('circular markers produce bounded placeholders', () => {
    const value = generateValidValue(
      { description: 'circular', 'x-circular': true } as unknown as JsonSchema,
      createRng(3)
    );
    expect(value).toEqual({});
  });
});

describe('valid request generation', () => {
  const op = makeOp({
    method: 'GET',
    path: '/users/{id}',
    parameters: [
      { name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
      { name: 'verbose', in: 'query', required: false, schema: { type: 'boolean' } }
    ]
  });

  it('fills path params per schema and honors determinism', () => {
    const a = generateValidRequest(op, createRng(50));
    const b = generateValidRequest(op, createRng(50));
    expect(a).toEqual(b);
    expect(a.pathParams['id']).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('prefers documented examples for bodies', () => {
    const opWithExample = makeOp({
      requestBody: {
        required: true,
        content: {
          'application/json': {
            schema: { type: 'object', properties: { name: { type: 'string' } } },
            example: { name: 'from-example' }
          }
        }
      }
    });
    const request = generateValidRequest(opWithExample, createRng(1));
    expect(request.body).toEqual({ name: 'from-example' });
    expect(request.usedExample).toBe(true);
    expect(request.contentType).toBe('application/json');
  });
});

describe('negative generation', () => {
  const userSchema: JsonSchema = {
    type: 'object',
    required: ['name', 'email'],
    properties: {
      name: { type: 'string', minLength: 1 },
      email: { type: 'string', format: 'email' },
      role: { type: 'string', enum: ['admin', 'user'] }
    }
  };
  const op = makeOp({
    requestBody: { required: true, content: { 'application/json': { schema: userSchema } } }
  });
  const base = generateValidRequest(op, createRng(1));

  it('generates documented violations with rank order', () => {
    const cases = generateNegativeCases(op, base, createRng(1), { maxCases: 100 });
    const kinds = cases.map((c) => c.violation.kind);
    expect(kinds).toContain('missing-required');
    expect(kinds).toContain('format');
    expect(kinds).toContain('enum');
    expect(kinds).toContain('minLength');
    expect(kinds).toContain('type');
    expect(kinds).toContain('null');
    expect(cases.every((c) => c.violation.documented || c.violation.kind === 'malformed' || c.violation.kind === 'content-type')).toBe(true);

    const missing = cases.find((c) => c.violation.kind === 'missing-required' && c.violation.field === 'body.name');
    expect(missing?.violation.field).toBe('body.name');
    expect((missing?.request.body as Record<string, unknown>)['name']).toBeUndefined();

    const format = cases.find((c) => c.violation.kind === 'format');
    expect(format?.violation.field).toBe('body.email');
    expect((format?.request.body as Record<string, unknown>)['email']).toBe('not-an-email');

    const enumCase = cases.find((c) => c.violation.kind === 'enum');
    expect((enumCase?.request.body as Record<string, unknown>)['role']).toBe('zz-not-an-enum-value');
  });

  it('bounds the number of cases and stays deterministic', () => {
    const a = generateNegativeCases(op, base, createRng(1), { maxCases: 5 });
    const b = generateNegativeCases(op, base, createRng(1), { maxCases: 5 });
    expect(a).toHaveLength(5);
    expect(a.map((c) => c.violation.field + c.violation.kind)).toEqual(
      b.map((c) => c.violation.field + c.violation.kind)
    );
    expect(a[0]?.rank).toBeLessThanOrEqual(a[4]?.rank as number);
  });

  it('mutates query parameters and drops required ones', () => {
    const opWithQuery = makeOp({
      method: 'GET',
      path: '/items',
      parameters: [
        { name: 'limit', in: 'query', required: true, schema: { type: 'integer', minimum: 1, maximum: 100 } }
      ]
    });
    const queryBase = generateValidRequest(opWithQuery, createRng(3));
    const cases = generateNegativeCases(opWithQuery, queryBase, createRng(3), { maxCases: 50 });
    const missing = cases.find((c) => c.violation.kind === 'missing-parameter');
    expect(missing?.request.query['limit']).toBeUndefined();
    const belowMin = cases.find((c) => c.violation.kind === 'minimum');
    expect(belowMin?.request.query['limit']).toBe(0);
    expect(belowMin?.violation.field).toBe('query.limit');
  });

  it('includes malformed and content-type transport mutations (undocumented)', () => {
    const cases = generateNegativeCases(op, base, createRng(1), { maxCases: 100 });
    const malformed = cases.find((c) => c.violation.kind === 'malformed');
    expect(malformed?.request.body).toBe('{this is not valid json');
    expect(malformed?.violation.documented).toBe(false);
    const contentType = cases.find((c) => c.violation.kind === 'content-type');
    expect(contentType?.request.contentType).toBe('text/plain');
  });

  it('skips path parameter mutations', () => {
    const opWithPath = makeOp({
      method: 'GET',
      path: '/users/{id}',
      parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }]
    });
    const pathBase = generateValidRequest(opWithPath, createRng(2));
    const cases = generateNegativeCases(opWithPath, pathBase, createRng(2), { maxCases: 50 });
    expect(cases.filter((c) => c.violation.field.startsWith('path.'))).toHaveLength(0);
  });
});

describe('boundary generation', () => {
  const schema: JsonSchema = {
    type: 'object',
    required: ['amount', 'label'],
    properties: {
      amount: { type: 'number', minimum: 0, maximum: 1000 },
      label: { type: 'string', minLength: 2, maxLength: 5 }
    }
  };
  const op = makeOp({
    requestBody: { required: true, content: { 'application/json': { schema } } }
  });
  const base = generateValidRequest(op, createRng(4));

  it('generates accept and reject boundary cases', () => {
    const cases = generateBoundaryCases(op, base, { maxCases: 50 });
    const amountCases = cases.filter((c) => c.field === 'body.amount');
    expect(amountCases.map((c) => c.expectation)).toContain('accept');
    expect(amountCases.map((c) => c.expectation)).toContain('reject');
    const atMin = amountCases.find((c) => c.valueDescription.startsWith('at minimum'));
    expect(atMin?.request.body).toMatchObject({ amount: 0 });
    const belowMin = amountCases.find((c) => c.valueDescription === 'minimum minus one');
    expect(belowMin?.request.body).toMatchObject({ amount: -0.5 });
    expect(belowMin?.violation?.documented).toBe(true);

    const labelCases = cases.filter((c) => c.field === 'body.label');
    expect(labelCases.find((c) => c.valueDescription === 'below minLength')?.request.body).toMatchObject({ label: 'x' });
  });

  it('produces probes for undocumented bounds', () => {
    const opNoBounds = makeOp({
      requestBody: {
        required: true,
        content: { 'application/json': { schema: { type: 'object', properties: { qty: { type: 'integer' } } } } }
      }
    });
    const b = generateValidRequest(opNoBounds, createRng(4));
    const cases = generateBoundaryCases(opNoBounds, b, { maxCases: 50 });
    const probes = cases.filter((c) => c.expectation === 'probe');
    expect(probes.map((c) => c.valueDescription)).toContain('zero (undocumented lower bound)');
    expect(probes.every((c) => c.violation === undefined)).toBe(true);
  });

  it('respects maxCases', () => {
    const cases = generateBoundaryCases(op, base, { maxCases: 2 });
    expect(cases).toHaveLength(2);
  });

  it('keeps the above-maxLength value actually above large bounds', () => {
    const bigOp = makeOp({
      requestBody: {
        required: true,
        content: {
          'application/json': {
            schema: { type: 'object', required: ['token'], properties: { token: { type: 'string', maxLength: 4096 } } }
          }
        }
      }
    });
    const bigBase = generateValidRequest(bigOp, createRng(4));
    const above = generateBoundaryCases(bigOp, bigBase, { maxCases: 50 })
      .find((c) => c.field === 'body.token' && c.valueDescription.startsWith('above maxLength'));
    expect(above?.violation?.documented).toBe(true);
    expect(String((above?.request.body as Record<string, unknown>)['token']).length).toBe(4097);
  });
});

describe('required header parameters', () => {
  it('are filled into request headers', () => {
    const headerOp = makeOp({
      parameters: [{ name: 'X-Device-Token', in: 'header', required: true, schema: { type: 'string' } }]
    });
    const request = generateValidRequest(headerOp, createRng(5));
    expect(typeof request.headers['X-Device-Token']).toBe('string');
    expect(request.headers['X-Device-Token']!.length).toBeGreaterThan(0);
  });
});

describe('property-based variations', () => {
  const op = makeOp({
    requestBody: {
      required: true,
      content: {
        'application/json': {
          schema: { type: 'object', required: ['name'], properties: { name: { type: 'string' }, age: { type: 'integer' } } }
        }
      }
    }
  });

  it('is deterministic and produces distinct variations', () => {
    const a = generatePropertyVariations(op, 42, 6);
    const b = generatePropertyVariations(op, 42, 6);
    expect(a).toEqual(b);
    const bodies = a.map((r) => JSON.stringify(r.body));
    expect(new Set(bodies).size).toBeGreaterThan(1);
    expect(a.every((r) => (r.body as Record<string, unknown>)['name'] !== undefined)).toBe(true);
  });
});
