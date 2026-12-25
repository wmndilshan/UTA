/**
 * JSON Schema validator for the supported 2020-12 subset (the subset that
 * OpenAPI 3.x contracts use in practice). Unknown keywords are ignored;
 * unknown formats are not validated (recorded); circular markers pass.
 */

import type { JsonSchema, SchemaValidationIssue, SchemaValidationResult } from '../domain/models.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const DATETIME_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;
const URI_RE = /^[a-z][a-z0-9+.-]*:\/\/[^\s]+$/i;
const IPV4_RE = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;

const FORMAT_VALIDATORS: Record<string, (value: string) => boolean> = {
  email: (v) => EMAIL_RE.test(v),
  idn_email: (v) => EMAIL_RE.test(v),
  uuid: (v) => UUID_RE.test(v),
  date: (v) => DATE_RE.test(v) && !Number.isNaN(Date.parse(v)),
  'date-time': (v) => DATETIME_RE.test(v) && !Number.isNaN(Date.parse(v)),
  uri: (v) => URI_RE.test(v),
  uriReference: (v) => v.startsWith('/') || URI_RE.test(v),
  ipv4: (v) => {
    const match = IPV4_RE.exec(v);
    return match !== null && match.slice(1).every((part) => Number(part) <= 255);
  },
  hostname: (v) => /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$/i.test(v)
};

const MAX_VALIDATION_DEPTH = 40;

function typesOf(schema: JsonSchema): string[] {
  if (schema['type'] !== undefined) {
    return Array.isArray(schema['type']) ? [...schema['type']] : [String(schema['type'])];
  }
  if (schema['properties'] !== undefined || schema['required'] !== undefined) return ['object'];
  if (schema['items'] !== undefined || schema['prefixItems'] !== undefined) return ['array'];
  return [];
}

function typeMatches(value: unknown, type: string): boolean {
  switch (type) {
    case 'string':
      return typeof value === 'string';
    case 'integer':
      return typeof value === 'number' && Number.isInteger(value);
    case 'number':
      return typeof value === 'number' && !Number.isNaN(value);
    case 'boolean':
      return typeof value === 'boolean';
    case 'null':
      return value === null;
    case 'array':
      return Array.isArray(value);
    case 'object':
      return typeof value === 'object' && value !== null && !Array.isArray(value);
    default:
      return true; // unknown type annotations are not enforceable
  }
}

function deepEqual(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

function joinPath(instancePath: string, segment: string | number): string {
  return `${instancePath}/${String(segment)}`;
}

export function validateJsonSchema(
  value: unknown,
  schema: JsonSchema | undefined,
  instancePath = '',
  depth = 0
): SchemaValidationResult {
  const issues: SchemaValidationIssue[] = [];
  const checkedFormats: string[] = [];
  if (schema === undefined) return { valid: true, issues, checkedFormats };
  validate(value, schema, instancePath, depth, issues, checkedFormats);
  return { valid: issues.length === 0, issues, checkedFormats };
}

function validate(
  value: unknown,
  schema: JsonSchema,
  instancePath: string,
  depth: number,
  issues: SchemaValidationIssue[],
  checkedFormats: string[]
): void {
  if (depth > MAX_VALIDATION_DEPTH) return;
  if (schema['x-circular'] === true || schema['x-truncated'] === true) return;

  const schemaPath = (keyword: string): string => `${instancePath || '/'}:${keyword}`;

  // const / enum
  if (schema['const'] !== undefined) {
    if (!deepEqual(value, schema['const'])) {
      issues.push({ instancePath, schemaPath: schemaPath('const'), keyword: 'const', message: 'value does not equal const', expected: JSON.stringify(schema['const']), actual: JSON.stringify(value) });
      return;
    }
  }
  if (schema['enum'] !== undefined) {
    if (!(schema['enum'] as unknown[]).some((entry) => deepEqual(value, entry))) {
      issues.push({ instancePath, schemaPath: schemaPath('enum'), keyword: 'enum', message: 'value is not one of the enum values', expected: (schema['enum'] as unknown[]).map((e) => JSON.stringify(e)).join('|'), actual: JSON.stringify(value) });
      return;
    }
  }

  const types = typesOf(schema);
  if (types.length > 0 && !types.some((t) => typeMatches(value, t))) {
    issues.push({
      instancePath,
      schemaPath: schemaPath('type'),
      keyword: 'type',
      message: `expected type ${types.join('|')} but received ${value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value}`,
      expected: types.join('|'),
      actual: value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value
    });
    return;
  }

  if (typeof value === 'string') {
    validateString(value, schema, instancePath, issues, checkedFormats);
  } else if (typeof value === 'number') {
    validateNumber(value, schema, instancePath, issues);
  } else if (Array.isArray(value)) {
    validateArray(value, schema, instancePath, depth, issues, checkedFormats);
  } else if (typeof value === 'object' && value !== null) {
    validateObject(value as Record<string, unknown>, schema, instancePath, depth, issues, checkedFormats);
  }

  validateCombinators(value, schema, instancePath, depth, issues, checkedFormats);
}

function validateString(value: string, schema: JsonSchema, instancePath: string, issues: SchemaValidationIssue[], checkedFormats: string[]): void {
  const minLength = schema['minLength'] !== undefined ? Number(schema['minLength']) : undefined;
  const maxLength = schema['maxLength'] !== undefined ? Number(schema['maxLength']) : undefined;
  if (minLength !== undefined && value.length < minLength) {
    issues.push({ instancePath, schemaPath: `${instancePath}:minLength`, keyword: 'minLength', message: `string length ${value.length} is below minLength ${minLength}`, expected: `>= ${minLength}`, actual: String(value.length) });
  }
  if (maxLength !== undefined && value.length > maxLength) {
    issues.push({ instancePath, schemaPath: `${instancePath}:maxLength`, keyword: 'maxLength', message: `string length ${value.length} exceeds maxLength ${maxLength}`, expected: `<= ${maxLength}`, actual: String(value.length) });
  }
  const pattern = schema['pattern'] !== undefined ? String(schema['pattern']) : undefined;
  if (pattern !== undefined) {
    try {
      if (!new RegExp(pattern).test(value)) {
        issues.push({ instancePath, schemaPath: `${instancePath}:pattern`, keyword: 'pattern', message: `string does not match pattern '${pattern}'`, expected: pattern, actual: value.slice(0, 60) });
      }
    } catch {
      // Unparseable pattern in the contract: not enforceable, skipped.
    }
  }
  const format = schema['format'] !== undefined ? String(schema['format']) : undefined;
  if (format !== undefined && FORMAT_VALIDATORS[format] !== undefined) {
    checkedFormats.push(format);
    if (!(FORMAT_VALIDATORS[format] as (v: string) => boolean)(value)) {
      issues.push({ instancePath, schemaPath: `${instancePath}:format`, keyword: 'format', message: `string is not a valid ${format}`, expected: `valid ${format}`, actual: value.slice(0, 60) });
    }
  }
}

function validateNumber(value: number, schema: JsonSchema, instancePath: string, issues: SchemaValidationIssue[]): void {
  if (Number.isNaN(value) || !Number.isFinite(value)) {
    issues.push({ instancePath, schemaPath: `${instancePath}:type`, keyword: 'type', message: 'number is NaN or infinite', expected: 'finite number', actual: String(value) });
    return;
  }
  const minimum = schema['minimum'] !== undefined ? Number(schema['minimum']) : undefined;
  const maximum = schema['maximum'] !== undefined ? Number(schema['maximum']) : undefined;
  const exclusiveMinimum = schema['exclusiveMinimum'] !== undefined ? Number(schema['exclusiveMinimum']) : undefined;
  const exclusiveMaximum = schema['exclusiveMaximum'] !== undefined ? Number(schema['exclusiveMaximum']) : undefined;
  const multipleOf = schema['multipleOf'] !== undefined ? Number(schema['multipleOf']) : undefined;

  if (minimum !== undefined && value < minimum) {
    issues.push({ instancePath, schemaPath: `${instancePath}:minimum`, keyword: 'minimum', message: `value ${value} is below minimum ${minimum}`, expected: `>= ${minimum}`, actual: String(value) });
  }
  if (maximum !== undefined && value > maximum) {
    issues.push({ instancePath, schemaPath: `${instancePath}:maximum`, keyword: 'maximum', message: `value ${value} exceeds maximum ${maximum}`, expected: `<= ${maximum}`, actual: String(value) });
  }
  if (exclusiveMinimum !== undefined && value <= exclusiveMinimum) {
    issues.push({ instancePath, schemaPath: `${instancePath}:exclusiveMinimum`, keyword: 'exclusiveMinimum', message: `value ${value} must be > ${exclusiveMinimum}`, expected: `> ${exclusiveMinimum}`, actual: String(value) });
  }
  if (exclusiveMaximum !== undefined && value >= exclusiveMaximum) {
    issues.push({ instancePath, schemaPath: `${instancePath}:exclusiveMaximum`, keyword: 'exclusiveMaximum', message: `value ${value} must be < ${exclusiveMaximum}`, expected: `< ${exclusiveMaximum}`, actual: String(value) });
  }
  if (multipleOf !== undefined && multipleOf > 0) {
    const quotient = value / multipleOf;
    if (Math.abs(quotient - Math.round(quotient)) > 1e-9) {
      issues.push({ instancePath, schemaPath: `${instancePath}:multipleOf`, keyword: 'multipleOf', message: `value ${value} is not a multiple of ${multipleOf}`, expected: `multiple of ${multipleOf}`, actual: String(value) });
    }
  }
}

function validateArray(value: unknown[], schema: JsonSchema, instancePath: string, depth: number, issues: SchemaValidationIssue[], checkedFormats: string[]): void {
  const minItems = schema['minItems'] !== undefined ? Number(schema['minItems']) : undefined;
  const maxItems = schema['maxItems'] !== undefined ? Number(schema['maxItems']) : undefined;
  if (minItems !== undefined && value.length < minItems) {
    issues.push({ instancePath, schemaPath: `${instancePath}:minItems`, keyword: 'minItems', message: `array has ${value.length} items, minimum is ${minItems}`, expected: `>= ${minItems}`, actual: String(value.length) });
  }
  if (maxItems !== undefined && value.length > maxItems) {
    issues.push({ instancePath, schemaPath: `${instancePath}:maxItems`, keyword: 'maxItems', message: `array has ${value.length} items, maximum is ${maxItems}`, expected: `<= ${maxItems}`, actual: String(value.length) });
  }
  if (schema['uniqueItems'] === true) {
    const seen = new Set<string>();
    for (const item of value) {
      const serialized = JSON.stringify(item);
      if (seen.has(serialized)) {
        issues.push({ instancePath, schemaPath: `${instancePath}:uniqueItems`, keyword: 'uniqueItems', message: 'array contains duplicate items', expected: 'unique items', actual: serialized.slice(0, 60) });
        break;
      }
      seen.add(serialized);
    }
  }
  const prefixItems = (schema['prefixItems'] as JsonSchema[] | undefined) ?? [];
  for (let i = 0; i < Math.min(prefixItems.length, value.length); i++) {
    validate(value[i], prefixItems[i] as JsonSchema, joinPath(instancePath, i), depth + 1, issues, checkedFormats);
  }
  const items = schema['items'];
  if (items === false) {
    if (value.length > prefixItems.length) {
      issues.push({ instancePath, schemaPath: `${instancePath}:items`, keyword: 'items', message: `array has ${value.length - prefixItems.length} items beyond the tuple schema`, expected: `<= ${prefixItems.length} items`, actual: String(value.length) });
    }
  } else if (items !== undefined && items !== true && typeof items === 'object') {
    for (let i = prefixItems.length; i < value.length; i++) {
      validate(value[i], items as JsonSchema, joinPath(instancePath, i), depth + 1, issues, checkedFormats);
    }
  }
}

function validateObject(value: Record<string, unknown>, schema: JsonSchema, instancePath: string, depth: number, issues: SchemaValidationIssue[], checkedFormats: string[]): void {
  const required = (schema['required'] as string[] | undefined) ?? [];
  for (const name of required) {
    if (!(name in value)) {
      issues.push({
        instancePath: joinPath(instancePath, name),
        schemaPath: `${instancePath}:required`,
        keyword: 'required',
        message: `missing required property '${name}'`,
        expected: `property '${name}' present`,
        actual: 'missing'
      });
    }
  }
  const properties = (schema['properties'] as Record<string, JsonSchema> | undefined) ?? {};
  for (const [name, propertySchema] of Object.entries(properties)) {
    if (name in value) {
      validate(value[name], propertySchema, joinPath(instancePath, name), depth + 1, issues, checkedFormats);
    }
  }
  const additional = schema['additionalProperties'];
  if (additional !== undefined) {
    const extraKeys = Object.keys(value).filter((key) => !(key in properties));
    if (additional === false) {
      if (extraKeys.length > 0) {
        issues.push({
          instancePath,
          schemaPath: `${instancePath}:additionalProperties`,
          keyword: 'additionalProperties',
          message: `object contains undocumented properties: ${extraKeys.join(', ')}`,
          expected: `only documented properties (${Object.keys(properties).join(', ') || 'none'})`,
          actual: extraKeys.join(', ')
        });
      }
    } else if (typeof additional === 'object') {
      for (const key of extraKeys) {
        validate(value[key], additional, joinPath(instancePath, key), depth + 1, issues, checkedFormats);
      }
    }
  }
}

function validateCombinators(value: unknown, schema: JsonSchema, instancePath: string, depth: number, issues: SchemaValidationIssue[], checkedFormats: string[]): void {
  const allOf = (schema['allOf'] as JsonSchema[] | undefined) ?? [];
  allOf.forEach((subschema, i) => {
    const subIssues: SchemaValidationIssue[] = [];
    const subFormats: string[] = [];
    validate(value, subschema, instancePath, depth + 1, subIssues, subFormats);
    for (const issue of subIssues) {
      issues.push({ ...issue, schemaPath: `${instancePath}:allOf/${i}:${issue.keyword}` });
    }
    checkedFormats.push(...subFormats);
  });
  const anyOf = (schema['anyOf'] as JsonSchema[] | undefined) ?? [];
  if (anyOf.length > 0) {
    const validBranch = anyOf.some((subschema) => {
      const subIssues: SchemaValidationIssue[] = [];
      validate(value, subschema, instancePath, depth + 1, subIssues, checkedFormats);
      return subIssues.length === 0;
    });
    if (!validBranch) {
      issues.push({ instancePath, schemaPath: `${instancePath}:anyOf`, keyword: 'anyOf', message: 'value does not match any of the anyOf schemas', expected: 'match at least one schema', actual: JSON.stringify(value).slice(0, 80) });
    }
  }
  const oneOf = (schema['oneOf'] as JsonSchema[] | undefined) ?? [];
  if (oneOf.length > 0) {
    const matches = oneOf.filter((subschema) => {
      const subIssues: SchemaValidationIssue[] = [];
      validate(value, subschema, instancePath, depth + 1, subIssues, checkedFormats);
      return subIssues.length === 0;
    }).length;
    if (matches !== 1) {
      issues.push({ instancePath, schemaPath: `${instancePath}:oneOf`, keyword: 'oneOf', message: `value matches ${matches} oneOf schemas (exactly one required)`, expected: 'exactly one schema', actual: `${matches} schemas` });
    }
  }
  if (schema['not'] !== undefined) {
    const subIssues: SchemaValidationIssue[] = [];
    validate(value, schema['not'] as JsonSchema, instancePath, depth + 1, subIssues, checkedFormats);
    if (subIssues.length === 0) {
      issues.push({ instancePath, schemaPath: `${instancePath}:not`, keyword: 'not', message: 'value matches a schema it must not match', expected: 'must not match', actual: JSON.stringify(value).slice(0, 80) });
    }
  }
}
