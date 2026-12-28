import { describe, expect, it } from 'vitest';
import type { JsonSchema, ApiOperation, CapturedResponse } from '../../src/domain/models.js';
import { validateJsonSchema } from '../../src/oracles/schemaValidator.js';
import { evaluateInvariant, compileExpression } from '../../src/oracles/businessOracle.js';
import { checkStatusAssertion, documentedSuccessStatuses } from '../../src/oracles/statusOracle.js';
import { negativeAssertions } from '../../src/oracles/evaluate.js';
import { checkContentType, isStatusDocumented, recognizeProblemDetails, responseSchemaForStatus } from '../../src/oracles/contractOracle.js';

const userSchema: JsonSchema = {
  type: 'object',
  required: ['id', 'name', 'email'],
  properties: {
    id: { type: 'string', format: 'uuid' },
    name: { type: 'string', minLength: 1, maxLength: 32 },
    email: { type: 'string', format: 'email' },
    role: { type: 'string', enum: ['admin', 'user'] },
    age: { type: 'integer', minimum: 0, maximum: 150 },
    tags: { type: 'array', items: { type: 'string' }, minItems: 1, uniqueItems: true }
  }
};

describe('schema oracle', () => {
  it('accepts a conforming payload', () => {
    const result = validateJsonSchema(
      { id: '123e4567-e89b-12d3-a456-426614174000', name: 'ada', email: 'ada@example.test', role: 'user', age: 30, tags: ['x'] },
      userSchema
    );
    expect(result.valid).toBe(true);
    expect(result.issues).toHaveLength(0);
    expect(result.checkedFormats).toContain('uuid');
  });

  it('reports missing required fields with pointers', () => {
    const result = validateJsonSchema({ id: '123e4567-e89b-12d3-a456-426614174000' }, userSchema);
    expect(result.valid).toBe(false);
    expect(result.issues.map((i) => i.instancePath)).toEqual(['/name', '/email']);
  });

  it('reports type mismatches, enum and format violations', () => {
    const result = validateJsonSchema(
      { id: 'not-a-uuid', name: '', email: 'not-an-email', role: 'superadmin', age: -1, tags: [] },
      userSchema
    );
    const keywords = result.issues.map((i) => i.keyword);
    expect(keywords).toContain('format');
    expect(keywords).toContain('minLength');
    expect(keywords).toContain('enum');
    expect(keywords).toContain('minimum');
    expect(keywords).toContain('minItems');
  });

  it('validates nested structures with full instance paths', () => {
    const schema: JsonSchema = {
      type: 'object',
      properties: {
        users: {
          type: 'array',
          items: {
            type: 'object',
            properties: { email: { type: 'string', format: 'email' } }
          }
        }
      }
    };
    const result = validateJsonSchema({ users: [{ email: 'ok@example.test' }, { email: 'broken' }] }, schema);
    expect(result.valid).toBe(false);
    expect(result.issues[0]?.instancePath).toBe('/users/1/email');
    expect(result.issues[0]?.keyword).toBe('format');
  });

  it('rejects extra properties when additionalProperties is false', () => {
    const schema: JsonSchema = { type: 'object', properties: { a: { type: 'string' } }, additionalProperties: false };
    const result = validateJsonSchema({ a: 'x', b: 'extra' }, schema);
    expect(result.valid).toBe(false);
    expect(result.issues[0]?.keyword).toBe('additionalProperties');
  });

  it('accepts null only when the type includes null', () => {
    const nullable: JsonSchema = { type: ['string', 'null'] };
    expect(validateJsonSchema(null, nullable).valid).toBe(true);
    const notNullable: JsonSchema = { type: 'string' };
    const result = validateJsonSchema(null, notNullable);
    expect(result.valid).toBe(false);
    expect(result.issues[0]?.keyword).toBe('type');
  });

  it('supports oneOf (exactly one) and not', () => {
    const oneOf: JsonSchema = {
      oneOf: [{ type: 'string' }, { type: 'string', maxLength: 3 }]
    };
    // 'abcd' matches only the first (second caps at 3 chars) -> exactly one.
    expect(validateJsonSchema('abcd', oneOf).valid).toBe(true);
    expect(validateJsonSchema(123, oneOf).valid).toBe(false);
    const notSchema: JsonSchema = { not: { type: 'string' } };
    expect(validateJsonSchema('x', notSchema).valid).toBe(false);
    expect(validateJsonSchema(1, notSchema).valid).toBe(true);
  });

  it('supports prefixItems tuples and items false', () => {
    const schema: JsonSchema = { type: 'array', prefixItems: [{ type: 'string' }, { type: 'integer' }], items: false };
    expect(validateJsonSchema(['a', 1], schema).valid).toBe(true);
    expect(validateJsonSchema(['a', 1, 'extra'], schema).valid).toBe(false);
    expect(validateJsonSchema([1, 'a'], schema).valid).toBe(false);
  });
});

describe('business oracle expression engine', () => {
  it('evaluates arithmetic invariants', () => {
    const result = evaluateInvariant('total == subtotal + tax - discount', {
      total: 106, subtotal: 100, tax: 12, discount: 6
    });
    expect(result.satisfied).toBe(true);

    const failing = evaluateInvariant('total == subtotal + tax - discount', {
      total: 118, subtotal: 100, tax: 12, discount: 6
    });
    expect(failing.satisfied).toBe(false);
  });

  it('evaluates state-delta invariants with before/after and ternaries', () => {
    const result = evaluateInvariant(
      'after.balance == before.balance + (request.type == "credit" ? request.amount : -request.amount)',
      { before: { balance: 100 }, after: { balance: 175 }, request: { type: 'credit', amount: 75 } }
    );
    expect(result.satisfied).toBe(true);
  });

  it('supports safe built-in functions', () => {
    expect(evaluateInvariant('abs(total - 10) < 0.001', { total: 10 }).satisfied).toBe(true);
    expect(evaluateInvariant('min(a, b) == 2', { a: 5, b: 2 }).satisfied).toBe(true);
    expect(evaluateInvariant('sum(items) == 6', { items: [1, 2, 3] }).satisfied).toBe(true);
    expect(evaluateInvariant('len(items) == 3', { items: [1, 2, 3] }).satisfied).toBe(true);
    expect(evaluateInvariant('round(x) == 4', { x: 3.6 }).satisfied).toBe(true);
  });

  it('treats evaluation errors as inconclusive rather than defects', () => {
    const division = evaluateInvariant('a / b > 1', { a: 1, b: 0 });
    expect(division.satisfied).toBe(false);
    expect(division.error).toContain('division by zero');

    const unknown = evaluateInvariant('total == 1', {});
    expect(unknown.satisfied).toBe(false);
    expect(unknown.error).toBeUndefined(); // null == 1 is false, not an error

    const typeError = evaluateInvariant('a < b', { a: 'x', b: 2 });
    expect(typeError.error).toBeDefined();
  });

  it('rejects invalid expressions at compile time and unknown functions at evaluation time', () => {
    expect(() => compileExpression('1 +')).toThrow();
    expect(() => compileExpression('"unterminated')).toThrow();
    // No eval: function calls are whitelisted; unknown functions fail at
    // evaluation time with a structured error, never via JavaScript execution.
    const unknownFn = compileExpression('eval("evil")');
    const outcome = unknownFn.evaluate({});
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) expect(outcome.error).toContain('unknown function');
  });

  it('compiles once and caches', () => {
    const a = compileExpression('x == 1');
    const b = compileExpression('x == 1');
    expect(a).toBe(b);
    expect(a.evaluate({ x: 1 })).toEqual({ ok: true, value: true });
  });
});

describe('status oracle', () => {
  const response = (status: number): CapturedResponse => ({
    status,
    statusText: '',
    headers: {},
    bytes: 0,
    elapsedMs: 0,
    request: { method: 'GET', url: 'http://x', headers: {} },
    redirects: [],
    redacted: false
  });

  it('checks status-in and not-status assertions', () => {
    const pass = checkStatusAssertion({ type: 'status-in', statuses: [200, 201], description: '', severity: 'defect' }, response(201));
    expect(pass.passed).toBe(true);
    const fail = checkStatusAssertion({ type: 'status-in', statuses: [200], description: '', severity: 'defect' }, response(500));
    expect(fail.passed).toBe(false);
    expect(fail.expected).toBe('200');
    const not = checkStatusAssertion({ type: 'not-status', statuses: [200, 201], description: '', severity: 'defect' }, response(400));
    expect(not.passed).toBe(true);
    const notFail = checkStatusAssertion({ type: 'not-status', statuses: [200, 201], description: '', severity: 'defect' }, response(200));
    expect(notFail.passed).toBe(false);
  });

  it('derives documented success statuses including ranges', () => {
    expect(documentedSuccessStatuses(['200', '404'])).toEqual([200]);
    expect(documentedSuccessStatuses(['2XX', '4XX']).length).toBe(100);
    expect(documentedSuccessStatuses(['default'])).toEqual([]);
  });

  it('documented negative assertions require a 4xx rejection and fail on 5xx server errors', () => {
    const [documented] = negativeAssertions(true);
    expect(documented?.type).toBe('status-in');
    expect(documented?.statuses?.[0]).toBe(400);
    expect(documented?.statuses?.at(-1)).toBe(499);
    expect(checkStatusAssertion(documented!, response(400)).passed).toBe(true);
    expect(checkStatusAssertion(documented!, response(200)).passed).toBe(false);
    expect(checkStatusAssertion(documented!, response(500)).passed).toBe(false);

    const [advisory] = negativeAssertions(false);
    expect(advisory?.type).toBe('not-status');
    expect(advisory?.severity).toBe('warning');
  });
});

describe('contract oracle', () => {
  const op = (responses: ApiOperation['responses']): ApiOperation => ({
    id: 'op',
    method: 'GET',
    path: '/x',
    tags: [],
    deprecated: false,
    parameters: [],
    responses,
    security: [],
    invariants: [],
    provenance: 'SPECIFIED'
  });

  const response = (status: number, contentType?: string, bodyText?: string): CapturedResponse => ({
    status,
    statusText: '',
    headers: contentType ? { 'content-type': contentType } : {},
    contentType,
    bodyText,
    bytes: bodyText?.length ?? 0,
    elapsedMs: 0,
    request: { method: 'GET', url: 'http://x', headers: {} },
    redirects: [],
    redacted: false
  });

  it('recognizes documented statuses exactly, by range and via default', () => {
    const operation = op({ '200': { statusCode: '200' }, '4XX': { statusCode: '4XX' } });
    expect(isStatusDocumented(operation, 200).documented).toBe(true);
    expect(isStatusDocumented(operation, 418).documented).toBe(true);
    expect(isStatusDocumented(operation, 500).documented).toBe(false);
    const withDefault = op({ default: { statusCode: 'default' } });
    expect(isStatusDocumented(withDefault, 500).documented).toBe(true);
  });

  it('checks content types with parameter stripping', () => {
    const operation = op({ '200': { statusCode: '200', content: { 'application/json': { schema: { type: 'object' } } } } });
    expect(checkContentType(operation, response(200, 'application/json; charset=utf-8')).ok).toBe(true);
    expect(checkContentType(operation, response(200, 'text/plain')).ok).toBe(false);
    expect(checkContentType(operation, response(200)).ok).toBe(false);
  });

  it('accepts RFC 9457 problem+json for error statuses', () => {
    const operation = op({ '422': { statusCode: '422', content: { 'application/json': { schema: { type: 'object' } } } } });
    const check = checkContentType(operation, response(422, 'application/problem+json', '{"type":"x","title":"t"}'));
    expect(check.ok).toBe(true);
    expect(check.problemDetailsRecognized).toBe(true);
  });

  it('recognizes problem details fields without requiring the format', () => {
    const problem = recognizeProblemDetails(response(422, 'application/problem+json', '{"type":"https://x/y","title":"Validation","status":422,"detail":"bad"}'));
    expect(problem.recognized).toBe(true);
    expect(problem.fields).toMatchObject({ title: 'Validation', status: 422 });
    const notProblem = recognizeProblemDetails(response(422, 'application/json', '{"error":"x"}'));
    expect(notProblem.recognized).toBe(false);
  });

  it('resolves the response schema for a status', () => {
    const operation = op({
      '200': { statusCode: '200', content: { 'application/json': { schema: { type: 'object' } } } },
      '4XX': { statusCode: '4XX', content: { 'application/json': { schema: { type: 'object', properties: { error: { type: 'string' } } } } } }
    });
    expect(responseSchemaForStatus(operation, 200)?.schema).toMatchObject({ type: 'object' });
    expect(responseSchemaForStatus(operation, 400)?.schema).toBeDefined();
    expect(responseSchemaForStatus(operation, 500)).toBeUndefined();
  });
});
