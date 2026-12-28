/**
 * Boundary value generation.
 *
 * At-bound values should be accepted; out-of-bound values violate documented
 * constraints and should be rejected. Fields without documented bounds get
 * 'probe' cases (zero / empty / negative) that are observed but never produce
 * defect findings on their own.
 */

import type { ApiOperation, JsonSchema, ViolationDescriptor } from '../domain/models.js';
import type { GeneratedRequest } from './validData.js';
import { schemaTypes } from './validData.js';
import { cloneRequest, fieldPathToSegments, setDeep } from './requestMutation.js';

export interface BoundaryCase {
  request: GeneratedRequest;
  field: string;
  valueDescription: string;
  /** 'reject' when a documented bound is violated, 'accept' when in bounds, 'probe' when undocumented. */
  expectation: 'accept' | 'reject' | 'probe';
  violation?: ViolationDescriptor;
}

interface BoundaryDescriptor {
  field: string;
  value: unknown;
  valueDescription: string;
  expectation: 'accept' | 'reject' | 'probe';
  violation?: ViolationDescriptor;
}

function collectFieldBoundaries(schema: JsonSchema | undefined, field: string, out: BoundaryDescriptor[]): void {
  if (!schema) return;
  const types = schemaTypes(schema);

  if (types.includes('integer') || types.includes('number')) {
    const integer = types.includes('integer');
    const minimum = schema['minimum'] !== undefined ? Number(schema['minimum']) : undefined;
    const maximum = schema['maximum'] !== undefined ? Number(schema['maximum']) : undefined;
    const exMin = schema['exclusiveMinimum'] !== undefined ? Number(schema['exclusiveMinimum']) : undefined;
    const exMax = schema['exclusiveMaximum'] !== undefined ? Number(schema['exclusiveMaximum']) : undefined;

    if (minimum !== undefined) {
      out.push({ field, value: minimum, valueDescription: `at minimum (${minimum})`, expectation: 'accept' });
      const below = integer ? minimum - 1 : minimum - 0.5;
      out.push({
        field,
        value: below,
        valueDescription: 'minimum minus one',
        expectation: 'reject',
        violation: {
          kind: 'minimum',
          field,
          documented: true,
          expected: `${field} must be >= ${minimum}`,
          actual: String(below)
        }
      });
    }
    if (maximum !== undefined) {
      out.push({ field, value: maximum, valueDescription: `at maximum (${maximum})`, expectation: 'accept' });
      const above = integer ? maximum + 1 : maximum + 0.5;
      out.push({
        field,
        value: above,
        valueDescription: 'maximum plus one',
        expectation: 'reject',
        violation: {
          kind: 'maximum',
          field,
          documented: true,
          expected: `${field} must be <= ${maximum}`,
          actual: String(above)
        }
      });
    }
    if (exMin !== undefined) {
      out.push({
        field,
        value: exMin,
        valueDescription: 'at exclusive minimum',
        expectation: 'reject',
        violation: {
          kind: 'exclusive-minimum',
          field,
          documented: true,
          expected: `${field} must be > ${exMin}`,
          actual: String(exMin)
        }
      });
      out.push({ field, value: exMin + 1, valueDescription: 'just above exclusive minimum', expectation: 'accept' });
    }
    if (exMax !== undefined) {
      out.push({
        field,
        value: exMax,
        valueDescription: 'at exclusive maximum',
        expectation: 'reject',
        violation: {
          kind: 'exclusive-maximum',
          field,
          documented: true,
          expected: `${field} must be < ${exMax}`,
          actual: String(exMax)
        }
      });
    }
    if (minimum === undefined && exMin === undefined) {
      out.push({ field, value: 0, valueDescription: 'zero (undocumented lower bound)', expectation: 'probe' });
      out.push({ field, value: -1, valueDescription: 'negative (undocumented lower bound)', expectation: 'probe' });
    }
  }

  if (types.includes('string')) {
    const minLength = schema['minLength'] !== undefined ? Number(schema['minLength']) : undefined;
    const maxLength = schema['maxLength'] !== undefined ? Number(schema['maxLength']) : undefined;
    if (minLength !== undefined && minLength > 0) {
      out.push({ field, value: 'x'.repeat(minLength), valueDescription: `at minLength (${minLength})`, expectation: 'accept' });
      out.push({
        field,
        value: 'x'.repeat(minLength - 1),
        valueDescription: 'below minLength',
        expectation: 'reject',
        violation: {
          kind: 'minLength',
          field,
          documented: true,
          expected: `${field} must have at least ${minLength} characters`,
          actual: `${minLength - 1} characters`
        }
      });
    }
    if (maxLength !== undefined) {
      out.push({ field, value: 'x'.repeat(maxLength), valueDescription: `at maxLength (${maxLength})`, expectation: 'accept' });
      // The violating value must really exceed the bound: capping it below maxLength
      // (e.g. at 300 chars for maxLength 4096) makes it valid input and turns an
      // accepted request into a false validation_gap finding.
      if (maxLength < 10_000) {
        out.push({
          field,
          value: 'x'.repeat(maxLength + 1),
          valueDescription: `above maxLength (${maxLength + 1})`,
          expectation: 'reject',
          violation: {
            kind: 'maxLength',
            field,
            documented: true,
            expected: `${field} must have at most ${maxLength} characters`,
            actual: `${maxLength + 1} characters`
          }
        });
      }
    }
    if (minLength === undefined && maxLength === undefined) {
      out.push({ field, value: '', valueDescription: 'empty string (undocumented minLength)', expectation: 'probe' });
    }
  }

  if (types.includes('array')) {
    const minItems = schema['minItems'] !== undefined ? Number(schema['minItems']) : undefined;
    const maxItems = schema['maxItems'] !== undefined ? Number(schema['maxItems']) : undefined;
    const arrayOf = (count: number) => Array.from({ length: count }, (_, i) => `item-${i}`);
    if (minItems !== undefined && minItems > 0) {
      out.push({ field, value: arrayOf(minItems), valueDescription: `at minItems (${minItems})`, expectation: 'accept' });
      out.push({
        field,
        value: arrayOf(minItems - 1),
        valueDescription: 'below minItems',
        expectation: 'reject',
        violation: {
          kind: 'minItems',
          field,
          documented: true,
          expected: `${field} must have at least ${minItems} items`,
          actual: `${minItems - 1} items`
        }
      });
    }
    if (maxItems !== undefined && maxItems < 10) {
      out.push({ field, value: arrayOf(maxItems), valueDescription: `at maxItems (${maxItems})`, expectation: 'accept' });
      out.push({
        field,
        value: arrayOf(maxItems + 1),
        valueDescription: 'above maxItems',
        expectation: 'reject',
        violation: {
          kind: 'maxItems',
          field,
          documented: true,
          expected: `${field} must have at most ${maxItems} items`,
          actual: `${maxItems + 1} items`
        }
      });
    }
    if (minItems === undefined) {
      out.push({ field, value: [], valueDescription: 'empty array (undocumented minItems)', expectation: 'probe' });
    }
  }
}

function materialize(base: GeneratedRequest, descriptor: BoundaryDescriptor): BoundaryCase {
  const request = cloneRequest(base);
  if (descriptor.field.startsWith('query.')) {
    request.query[descriptor.field.slice(6)] = descriptor.value as string | number | boolean | undefined;
  } else if (request.body !== undefined && request.body !== null && typeof request.body === 'object') {
    setDeep(request.body as Record<string, unknown>, fieldPathToSegments(descriptor.field), descriptor.value);
  } else {
    request.body = descriptor.value;
  }
  return {
    request,
    field: descriptor.field,
    valueDescription: descriptor.valueDescription,
    expectation: descriptor.expectation,
    violation: descriptor.violation
  };
}

export function generateBoundaryCases(
  op: ApiOperation,
  base: GeneratedRequest,
  opts: { maxCases: number }
): BoundaryCase[] {
  const descriptors: BoundaryDescriptor[] = [];

  const mediaType = op.requestBody?.content;
  const jsonKey = mediaType ? Object.keys(mediaType).find((mt) => /json/i.test(mt)) : undefined;
  const bodySchema = jsonKey !== undefined ? mediaType?.[jsonKey]?.schema : undefined;
  if (bodySchema && schemaTypes(bodySchema).includes('object')) {
    const properties = (bodySchema['properties'] as Record<string, JsonSchema> | undefined) ?? {};
    for (const [name, propertySchema] of Object.entries(properties)) {
      collectFieldBoundaries(propertySchema, `body.${name}`, descriptors);
    }
  } else if (bodySchema) {
    collectFieldBoundaries(bodySchema, 'body', descriptors);
  }

  for (const param of op.parameters) {
    if (param.in === 'query' || param.in === 'header') {
      collectFieldBoundaries(param.schema, `${param.in}.${param.name}`, descriptors);
    }
  }

  return descriptors.slice(0, Math.max(0, opts.maxCases)).map((d) => materialize(base, d));
}
