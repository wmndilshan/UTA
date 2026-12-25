/**
 * OpenAPI / Swagger parser and normalizer.
 *
 * Supported inputs:
 *  - OpenAPI 3.0.x, 3.1.x, 3.2.x (JSON or YAML, file or authorized URL)
 *  - Swagger 2.0 (converted internally to the 3.x-shaped model)
 *
 * Produces the internal ApiSpecDocument: operations with fully expanded
 * schemas, security schemes, servers, contract extensions (x-invariants,
 * x-pagination, x-idempotency) and explicit warnings for unsupported or
 * ambiguous constructs. Structural problems raise SpecInvalidError with the
 * full error list.
 */

import type {
  ApiOperation,
  ApiSpecDocument,
  HttpMethod,
  InvariantSpec,
  JsonSchema,
  MediaTypeObject,
  OpenApiLink,
  PaginationSpec,
  ParameterLocation,
  ParameterSpec,
  RequestBodySpec,
  ResponseSpec,
  SecurityRequirement,
  SecurityScheme,
  SecuritySchemeKind,
  ServerSpec,
  SpecInfo,
  SpecWarning
} from '../domain/models.js';
import { SpecInvalidError } from '../domain/errors.js';
import { DocumentStore, loadSpecSource, type LoadedSource } from './loader.js';
import { expandSchema, resolvePointer, type RefContext } from './refResolver.js';

const OPERATION_KEYS = ['get', 'post', 'put', 'patch', 'delete', 'head', 'options'] as const;
const UNSUPPORTED_METHOD_KEYS = ['query', 'trace'] as const;
const VALID_STATUS_KEYS = /^(\d{3}|default|[1-5]XX)$/;

// ---------------------------------------------------------------------------
// Small narrowing helpers (strict-mode friendly)
// ---------------------------------------------------------------------------

function asRecord(value: unknown): Record<string, unknown> | undefined {
  if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return undefined;
}

function asString(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

function asArray(value: unknown): unknown[] | undefined {
  return Array.isArray(value) ? value : undefined;
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

export interface SpecificationValidation {
  valid: boolean;
  errors: string[];
  warnings: SpecWarning[];
  specInfo?: SpecInfo;
}

export async function parseSpecification(source: string): Promise<ApiSpecDocument> {
  const loaded = await loadSpecSource(source);
  return parseLoadedSpec(loaded);
}

export async function parseSpecificationInline(doc: unknown): Promise<ApiSpecDocument> {
  return parseLoadedSpec({ doc, kind: 'inline', location: 'inline' });
}

export async function validateSpecification(source: string): Promise<SpecificationValidation> {
  try {
    const spec = await parseSpecification(source);
    return { valid: true, errors: [], warnings: spec.warnings, specInfo: spec.specInfo };
  } catch (err) {
    if (err instanceof SpecInvalidError) {
      const errors = (err.details?.['errors'] as string[] | undefined) ?? [err.message];
      return { valid: false, errors, warnings: [] };
    }
    throw err;
  }
}

// ---------------------------------------------------------------------------
// Core parse
// ---------------------------------------------------------------------------

async function parseLoadedSpec(loaded: LoadedSource): Promise<ApiSpecDocument> {
  const raw = asRecord(loaded.doc);
  if (!raw) {
    throw new SpecInvalidError(`Specification at ${loaded.location} is not an object`);
  }

  const errors: string[] = [];
  const warnings: SpecWarning[] = [];

  const openapiField = asString(raw['openapi']);
  const swaggerField = asString(raw['swagger']);

  let format: 'openapi' | 'swagger';
  let declaredVersion: string;
  let versionForRefs: string;

  if (typeof openapiField === 'string') {
    if (!/^3\.(0|1|2)\.\d+/.test(openapiField)) {
      throw new SpecInvalidError(
        `Unsupported OpenAPI version '${openapiField}'. Supported: 3.0.x, 3.1.x, 3.2.x and Swagger 2.0.`,
        { errors: [`openapi: ${openapiField}`] }
      );
    }
    format = 'openapi';
    declaredVersion = openapiField;
    versionForRefs = openapiField.split('.').slice(0, 2).join('.');
  } else if (swaggerField !== undefined) {
    if (swaggerField !== '2.0') {
      throw new SpecInvalidError(
        `Unsupported Swagger version '${swaggerField}'. Only Swagger 2.0 is supported.`,
        { errors: [`swagger: ${swaggerField}`] }
      );
    }
    format = 'swagger';
    declaredVersion = '2.0';
    versionForRefs = '2.0';
  } else {
    throw new SpecInvalidError(
      'Specification has neither an "openapi" nor a "swagger" version field.',
      { errors: ['root: missing openapi/swagger'] }
    );
  }

  const effectiveRaw = format === 'swagger' ? convertSwagger20(raw, warnings) : raw;
  const store = new DocumentStore(
    format === 'swagger'
      ? { ...loaded, doc: effectiveRaw }
      : loaded
  );
  const ctx: RefContext = {
    store,
    doc: effectiveRaw,
    locationKey: store.rootKey,
    baseDir: loaded.baseDir,
    originUrl: loaded.originUrl,
    version: versionForRefs,
    warnings
  };

  // --- info ---------------------------------------------------------------
  const info = asRecord(effectiveRaw['info']);
  if (!info) errors.push('info: missing required object');
  const title = asString(info?.['title']);
  if (!title) errors.push('info.title: required string is missing');

  // --- servers ------------------------------------------------------------
  const servers = parseServers(effectiveRaw, warnings, errors);

  // --- security schemes ---------------------------------------------------
  const securitySchemes = parseSecuritySchemes(effectiveRaw, warnings);
  const globalSecurity = parseSecurityRequirements(effectiveRaw['security'], securitySchemes, 'security', warnings, errors);

  // --- 3.1+/3.2 constructs reported explicitly ----------------------------
  if (format === 'openapi' && versionForRefs !== '3.0') {
    if (effectiveRaw['webhooks'] !== undefined || effectiveRaw['webhook'] !== undefined) {
      warnings.push({
        code: 'webhooks-not-tested',
        message: 'Document declares webhooks; they are discovered but not tested (HTTP-only agent).',
        severity: 'unsupported'
      });
    }
  }
  if (format === 'openapi' && versionForRefs === '3.2') {
    const tags = asArray(effectiveRaw['tags']);
    if (tags?.some((t) => asRecord(t)?.['kind'] !== undefined || asRecord(t)?.['parent'] !== undefined)) {
      warnings.push({
        code: 'hierarchical-tags-partial',
        message: 'Hierarchical tags (OpenAPI 3.2) are captured as flat tag names; hierarchy is not used for planning.',
        severity: 'warning'
      });
    }
  }

  // --- paths ---------------------------------------------------------------
  const paths = asRecord(effectiveRaw['paths']);
  if (!paths) {
    errors.push('paths: required object is missing');
  }

  const operations: ApiOperation[] = [];
  const seenOperationIds = new Map<string, number>();
  const generatedIdCount = { value: 0 };

  for (const [path, pathItemValue] of Object.entries(paths ?? {})) {
    let pathItem = asRecord(pathItemValue);
    if (pathItem && typeof pathItem['$ref'] === 'string') {
      const ref = pathItem['$ref'] as string;
      try {
        pathItem = asRecord(resolvePointer(ctx.doc, ref.startsWith('#') ? ref.slice(1) : ref, ref));
      } catch (err) {
        errors.push(`paths.${path}: ${(err as Error).message}`);
        continue;
      }
    }
    if (!pathItem) {
      warnings.push({ code: 'invalid-path-item', message: `paths.${path}: ignoring non-object path item`, severity: 'warning' });
      continue;
    }
    if (!path.startsWith('/')) {
      errors.push(`paths.${path}: path must start with '/'`);
      continue;
    }
    validatePathTemplate(path, errors);

    for (const method of OPERATION_KEYS) {
      const opValue = pathItem[method];
      if (opValue === undefined || opValue === null) continue;
      const op = asRecord(opValue);
      if (!op) {
        warnings.push({ code: 'invalid-operation', message: `paths.${path}.${method}: ignoring non-object operation`, severity: 'warning' });
        continue;
      }
      const operation = await parseOperation(
        {
          method: method.toUpperCase() as HttpMethod,
          path,
          op,
          pathLevelParameters: asArray(pathItem['parameters']) ?? [],
          ctx,
          securitySchemes,
          globalSecurity,
          warnings,
          errors,
          seenOperationIds,
          generatedIdCount
        }
      );
      operations.push(operation);
    }
    for (const method of UNSUPPORTED_METHOD_KEYS) {
      if (pathItem[method] !== undefined) {
        warnings.push({
          code: 'unsupported-method',
          message: `paths.${path}.${method}: HTTP ${method.toUpperCase()} operations are discovered but not executed (unsupported in initial release).`,
          severity: 'unsupported'
        });
      }
    }
  }

  if (operations.length === 0 && (paths ? Object.keys(paths).length > 0 : false)) {
    warnings.push({ code: 'no-executable-operations', message: 'No supported HTTP operations found in paths.', severity: 'warning' });
  }

  if (errors.length > 0) {
    const preview = errors.slice(0, 5).join('; ');
    throw new SpecInvalidError(
      `Specification failed validation with ${errors.length} error(s): ${preview}`,
      { errors }
    );
  }

  return {
    specInfo: {
      format,
      version: declaredVersion,
      title: title ?? 'untitled',
      description: asString(info?.['description'])
    },
    servers,
    operations,
    securitySchemes,
    warnings,
    source: { kind: loaded.kind, location: loaded.location }
  };
}

// ---------------------------------------------------------------------------
// Servers
// ---------------------------------------------------------------------------

function parseServers(raw: Record<string, unknown>, warnings: SpecWarning[], errors: string[]): ServerSpec[] {
  const serversValue = asArray(raw['servers']);
  if (!serversValue) {
    warnings.push({ code: 'no-servers', message: 'Document declares no servers; the explicit target baseUrl will be used.', severity: 'warning' });
    return [];
  }
  const servers: ServerSpec[] = [];
  for (const entry of serversValue) {
    const rec = asRecord(entry);
    const url = asString(rec?.['url']);
    if (!rec || url === undefined) {
      errors.push('servers: entry without url');
      continue;
    }
    const variables: Record<string, { default: string; enum?: string[]; description?: string }> = {};
    const variablesRecord = asRecord(rec['variables']);
    for (const [name, v] of Object.entries(variablesRecord ?? {})) {
      const varRec = asRecord(v);
      const defaultValue = asString(varRec?.['default']);
      if (varRec && defaultValue !== undefined) {
        variables[name] = {
          default: defaultValue,
          enum: asArray(varRec['enum'])?.map((e) => String(e)),
          description: asString(varRec['description'])
        };
      }
    }
    servers.push({ url, description: asString(rec['description']), variables: Object.keys(variables).length > 0 ? variables : undefined });
  }
  return servers;
}

// ---------------------------------------------------------------------------
// Security
// ---------------------------------------------------------------------------

const SCHEME_KINDS: readonly SecuritySchemeKind[] = ['http', 'apiKey', 'oauth2', 'openIdConnect', 'openIdConnectDiscovery', 'mutualTLS'];

function parseSecuritySchemes(raw: Record<string, unknown>, warnings: SpecWarning[]): Record<string, SecurityScheme> {
  const components = asRecord(raw['components']);
  const schemesValue = asRecord(components?.['securitySchemes']);
  const out: Record<string, SecurityScheme> = {};
  for (const [name, value] of Object.entries(schemesValue ?? {})) {
    const rec = asRecord(value);
    if (!rec) {
      warnings.push({ code: 'invalid-security-scheme', message: `components.securitySchemes.${name}: ignoring non-object scheme`, severity: 'warning' });
      continue;
    }
    const type = asString(rec['type']);
    if (!type || !SCHEME_KINDS.includes(type as SecuritySchemeKind)) {
      warnings.push({
        code: 'unsupported-security-scheme',
        message: `components.securitySchemes.${name}: unsupported type '${type ?? 'missing'}'; operations requiring it will be reported, not executed.`,
        severity: 'unsupported'
      });
      continue;
    }
    const kind = type as SecuritySchemeKind;
    const scheme: SecurityScheme = {
      name,
      kind,
      scheme: asString(rec['scheme']),
      bearerFormat: asString(rec['bearerFormat']),
      in: asString(rec['in']) as ParameterLocation | undefined,
      paramName: asString(rec['name']),
      flows: undefined,
      description: asString(rec['description'])
    };
    const flows = asRecord(rec['flows']);
    if (flows) {
      const converted: NonNullable<SecurityScheme['flows']> = {};
      for (const [flowName, flowValue] of Object.entries(flows)) {
        const flowRec = asRecord(flowValue);
        if (flowRec) {
          converted[flowName] = {
            tokenUrl: asString(flowRec['tokenUrl']),
            authorizationUrl: asString(flowRec['authorizationUrl']),
            refreshUrl: asString(flowRec['refreshUrl']),
            scopes: asRecord(flowRec['scopes']) as Record<string, string> | undefined
          };
        }
      }
      scheme.flows = converted;
    }
    if (kind === 'http' && scheme.scheme !== 'basic' && scheme.scheme !== 'bearer') {
      warnings.push({
        code: 'unsupported-http-auth-scheme',
        message: `securitySchemes.${name}: http scheme '${String(scheme.scheme)}' is not executed automatically (supported: basic, bearer).`,
        severity: 'unsupported'
      });
    }
    out[name] = scheme;
  }
  return out;
}

function parseSecurityRequirements(
  value: unknown,
  schemes: Record<string, SecurityScheme>,
  pointer: string,
  warnings: SpecWarning[],
  errors: string[]
): SecurityRequirement[] {
  const arr = asArray(value);
  if (!arr) return [];
  const out: SecurityRequirement[] = [];
  for (const entry of arr) {
    const rec = asRecord(entry);
    if (!rec) {
      errors.push(`${pointer}: security entries must be objects`);
      continue;
    }
    for (const [schemeName, scopesValue] of Object.entries(rec)) {
      if (!(schemeName in schemes)) {
        warnings.push({
          code: 'unknown-security-scheme',
          message: `${pointer} references undefined security scheme '${schemeName}'`,
          severity: 'warning'
        });
      }
      const scopes = asArray(scopesValue)?.map((s) => String(s)) ?? [];
      out.push({ scheme: schemeName, scopes });
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Operations
// ---------------------------------------------------------------------------

interface OperationParseArgs {
  method: HttpMethod;
  path: string;
  op: Record<string, unknown>;
  pathLevelParameters: unknown[];
  ctx: RefContext;
  securitySchemes: Record<string, SecurityScheme>;
  globalSecurity: SecurityRequirement[];
  warnings: SpecWarning[];
  errors: string[];
  seenOperationIds: Map<string, number>;
  generatedIdCount: { value: number };
}

async function parseOperation(args: OperationParseArgs): Promise<ApiOperation> {
  const { method, path, op, ctx, securitySchemes, globalSecurity, warnings, errors } = args;
  const pointer = `paths.${path}.${method.toLowerCase()}`;

  // responses is required by the OpenAPI specification.
  const responsesValue = asRecord(op['responses']);
  if (!responsesValue || Object.keys(responsesValue).length === 0) {
    errors.push(`${pointer}.responses: required, non-empty responses object is missing`);
  }

  // operationId
  let operationId = asString(op['operationId']);
  let id: string;
  if (operationId !== undefined) {
    const count = (args.seenOperationIds.get(operationId) ?? 0) + 1;
    args.seenOperationIds.set(operationId, count);
    id = count === 1 ? operationId : `${operationId}#${count}`;
    if (count > 1) {
      warnings.push({
        code: 'duplicate-operation-id',
        message: `${pointer}: duplicate operationId '${operationId}' (renamed '${id}')`,
        severity: 'warning'
      });
    }
  } else {
    operationId = undefined;
    args.generatedIdCount.value += 1;
    id = `${method} ${path}`;
    warnings.push({
      code: 'missing-operation-id',
      message: `${pointer}: no operationId; generated stable id '${id}'`,
      severity: 'warning'
    });
  }

  // parameters: merge path-level with operation-level (operation wins on name+in)
  const rawParams = asArray(op['parameters']) ?? [];
  const paramKey = (p: Record<string, unknown>): string => `${p['in']}::${p['name']}`;
  const opParamKeys = new Set(
    rawParams
      .map((p) => asRecord(p))
      .filter((p): p is Record<string, unknown> => p !== undefined)
      .map(paramKey)
  );
  const mergedParams: unknown[] = [];
  for (const entry of args.pathLevelParameters) {
    const rec = asRecord(entry);
    if (rec && !opParamKeys.has(paramKey(rec))) mergedParams.push(rec);
  }
  mergedParams.push(...rawParams);
  const pathTemplateParams = extractPathTemplateParams(path);
  const parameters: ParameterSpec[] = [];
  for (const entry of mergedParams) {
    const p = asRecord(entry);
    const name = asString(p?.['name']);
    const inValue = asString(p?.['in']);
    if (!p || !name || !inValue) {
      errors.push(`${pointer}.parameters: entry requires name and in`);
      continue;
    }
    if (!['path', 'query', 'header', 'cookie'].includes(inValue)) {
      errors.push(`${pointer}.parameters.${name}: invalid 'in' value '${inValue}'`);
      continue;
    }
    const schema = await expandSchema(p['schema'], ctx);
    const contentRecord = asRecord(p['content']);
    let content: ParameterSpec['content'];
    if (contentRecord) {
      content = {};
      for (const [mediaType, mediaValue] of Object.entries(contentRecord)) {
        const mediaRec = asRecord(mediaValue);
        if (mediaRec) {
          content[mediaType] = { schema: await expandSchema(mediaRec['schema'], ctx) };
        }
      }
    }
    const required = inValue === 'path' ? true : p['required'] === true;
    if (inValue === 'path' && p['required'] !== true) {
      warnings.push({
        code: 'path-param-not-required',
        message: `${pointer}.parameters.${name}: path parameter must be required=true; normalized.`,
        severity: 'warning'
      });
    }
    parameters.push({
      name,
      in: inValue as ParameterLocation,
      required,
      schema,
      description: asString(p['description']),
      deprecated: p['deprecated'] === true,
      style: asString(p['style']),
      explode: p['explode'] === true,
      example: p['example'],
      content
    });
  }
  // Path template params without a definition get an unknown schema.
  for (const templateParam of pathTemplateParams) {
    if (!parameters.some((p) => p.in === 'path' && p.name === templateParam)) {
      warnings.push({
        code: 'undefined-path-param',
        message: `${pointer}: path template parameter {${templateParam}} has no parameter definition; treated as unknown string.`,
        severity: 'warning'
      });
      parameters.push({ name: templateParam, in: 'path', required: true, schema: { type: 'string' } });
    }
  }

  // request body
  let requestBody: RequestBodySpec | undefined;
  const bodyValue = asRecord(op['requestBody']);
  if (bodyValue) {
    const content = await parseContent(bodyValue['content'], ctx, `${pointer}.requestBody`, errors);
    if (Object.keys(content).length === 0) {
      errors.push(`${pointer}.requestBody.content: at least one media type is required`);
    } else {
      requestBody = {
        required: bodyValue['required'] === true,
        content,
        description: asString(bodyValue['description'])
      };
    }
  }

  // responses
  const responses: Record<string, ResponseSpec> = {};
  for (const [code, responseValue] of Object.entries(responsesValue ?? {})) {
    if (!VALID_STATUS_KEYS.test(code)) {
      errors.push(`${pointer}.responses.${code}: invalid status code key`);
      continue;
    }
    const resp = asRecord(responseValue);
    if (!resp) {
      errors.push(`${pointer}.responses.${code}: must be an object`);
      continue;
    }
    const content = await parseContent(resp['content'], ctx, `${pointer}.responses.${code}`, errors);
    const headers: Record<string, { schema?: JsonSchema; required?: boolean; description?: string }> = {};
    const headersRecord = asRecord(resp['headers']);
    for (const [headerName, headerValue] of Object.entries(headersRecord ?? {})) {
      const headerRec = asRecord(headerValue);
      if (headerRec) {
        headers[headerName] = {
          schema: await expandSchema(headerRec['schema'], ctx),
          required: headerRec['required'] === true,
          description: asString(headerRec['description'])
        };
      }
    }
    responses[code] = {
      statusCode: code,
      description: asString(resp['description']),
      content: Object.keys(content).length > 0 ? content : undefined,
      headers: Object.keys(headers).length > 0 ? headers : undefined
    };
  }

  // security (operation-level override or document-level default)
  const security =
    op['security'] !== undefined
      ? parseSecurityRequirements(op['security'], securitySchemes, `${pointer}.security`, warnings, errors)
      : globalSecurity;

  // tags
  const tags = (asArray(op['tags']) ?? []).filter((t): t is string => typeof t === 'string');
  if (asArray(op['tags']) && tags.length !== asArray(op['tags'])?.length) {
    warnings.push({ code: 'invalid-tag', message: `${pointer}.tags: non-string tags ignored`, severity: 'warning' });
  }

  // links
  const links: Record<string, OpenApiLink> = {};
  for (const [code, resp] of Object.entries(responsesValue ?? {})) {
    const linksRecord = asRecord(asRecord(resp)?.['links']);
    for (const [linkName, linkValue] of Object.entries(linksRecord ?? {})) {
      const linkRec = asRecord(linkValue);
      if (linkRec) {
        links[linkName] = {
          operationId: asString(linkRec['operationId']),
          operationRef: asString(linkRec['operationRef']),
          description: asString(linkRec['description']),
          parameters: asRecord(linkRec['parameters']) as Record<string, string> | undefined
        };
      }
    }
  }

  return {
    id,
    operationId,
    method,
    path,
    tags,
    summary: asString(op['summary']),
    description: asString(op['description']),
    deprecated: op['deprecated'] === true,
    parameters,
    requestBody,
    responses,
    security,
    links: Object.keys(links).length > 0 ? links : undefined,
    invariants: parseInvariants(op['x-invariants'], `${pointer}.x-invariants`, warnings),
    pagination: parsePagination(op['x-pagination'], `${pointer}.x-pagination`, warnings),
    idempotency: parseIdempotency(op['x-idempotency'], `${pointer}.x-idempotency`, warnings),
    provenance: 'SPECIFIED'
  };
}

async function parseContent(
  value: unknown,
  ctx: RefContext,
  pointer: string,
  errors: string[]
): Promise<Record<string, MediaTypeObject>> {
  const contentRecord = asRecord(value);
  const out: Record<string, MediaTypeObject> = {};
  for (const [mediaType, mediaValue] of Object.entries(contentRecord ?? {})) {
    const media = asRecord(mediaValue);
    if (!media) {
      errors.push(`${pointer}.${mediaType}: media type object required`);
      continue;
    }
    const example = media['example'];
    const examplesRecord = asRecord(media['examples']);
    let examples: Record<string, { value?: unknown; summary?: string }> | undefined;
    if (examplesRecord) {
      examples = {};
      for (const [exampleName, exampleValue] of Object.entries(examplesRecord)) {
        const exampleRec = asRecord(exampleValue);
        examples[exampleName] = {
          value: exampleRec ? exampleRec['value'] : exampleValue,
          summary: asString(exampleRec?.['summary'])
        };
      }
    }
    out[mediaType] = {
      schema: await expandSchema(media['schema'], ctx),
      example: example === undefined ? undefined : example,
      examples
    };
  }
  return out;
}

// ---------------------------------------------------------------------------
// Contract extensions
// ---------------------------------------------------------------------------

function parseInvariants(value: unknown, pointer: string, warnings: SpecWarning[]): InvariantSpec[] {
  const arr = asArray(value);
  if (!arr) return [];
  const out: InvariantSpec[] = [];
  for (const entry of arr) {
    const rec = asRecord(entry);
    const expression = asString(rec?.['expression']);
    if (!rec || expression === undefined || expression.trim().length === 0) {
      warnings.push({ code: 'invalid-invariant', message: `${pointer}: invariant without expression ignored`, severity: 'warning' });
      continue;
    }
    const scope = rec['scope'] === 'state-delta' ? 'state-delta' : 'response';
    if (scope === 'state-delta' && asString(rec['readOperationId']) === undefined) {
      warnings.push({
        code: 'invalid-invariant',
        message: `${pointer}: state-delta invariant requires readOperationId; ignored`,
        severity: 'warning'
      });
      continue;
    }
    out.push({
      name: asString(rec['name']),
      scope,
      expression,
      description: asString(rec['description']),
      readOperationId: asString(rec['readOperationId']),
      severity: rec['severity'] === 'warning' ? 'warning' : 'error'
    });
  }
  return out;
}

function parsePagination(value: unknown, pointer: string, warnings: SpecWarning[]): PaginationSpec | undefined {
  const rec = asRecord(value);
  if (!rec) return undefined;
  const style = asString(rec['style']);
  if (style !== 'offset' && style !== 'cursor' && style !== 'page') {
    warnings.push({ code: 'invalid-pagination', message: `${pointer}: style must be offset|cursor|page; ignored`, severity: 'warning' });
    return undefined;
  }
  const maxPagesRaw = rec['maxPages'];
  return {
    style,
    limitParam: asString(rec['limitParam']),
    offsetParam: asString(rec['offsetParam']),
    pageParam: asString(rec['pageParam']),
    pageSizeParam: asString(rec['pageSizeParam']),
    cursorParam: asString(rec['cursorParam']),
    nextCursorField: asString(rec['nextCursorField']),
    itemsField: asString(rec['itemsField']),
    maxPages: typeof maxPagesRaw === 'number' ? maxPagesRaw : undefined
  };
}

function parseIdempotency(value: unknown, pointer: string, warnings: SpecWarning[]): ApiOperation['idempotency'] {
  const rec = asRecord(value);
  if (!rec) return undefined;
  const header = asString(rec['header']);
  const behavior = asString(rec['behavior']);
  if (!header || (behavior !== 'same-key-returns-original' && behavior !== 'same-key-rejected')) {
    warnings.push({ code: 'invalid-idempotency', message: `${pointer}: requires header and behavior; ignored`, severity: 'warning' });
    return undefined;
  }
  return { header, behavior };
}

// ---------------------------------------------------------------------------
// Path helpers
// ---------------------------------------------------------------------------

function validatePathTemplate(path: string, errors: string[]): void {
  const matches = path.match(/\{[^{}]*\}/g) ?? [];
  const openCount = (path.match(/\{/g) ?? []).length;
  const closeCount = (path.match(/\}/g) ?? []).length;
  if (openCount !== closeCount || matches.length !== openCount) {
    errors.push(`paths.${path}: unbalanced path template braces`);
    return;
  }
  const names = matches.map((m) => m.slice(1, -1));
  if (names.some((n) => n.length === 0)) {
    errors.push(`paths.${path}: empty path parameter name`);
  }
  if (new Set(names).size !== names.length) {
    errors.push(`paths.${path}: duplicate path parameter name`);
  }
}

function extractPathTemplateParams(path: string): string[] {
  return (path.match(/\{[^{}]*\}/g) ?? []).map((m) => m.slice(1, -1));
}

// ---------------------------------------------------------------------------
// Swagger 2.0 -> 3.x-shaped conversion
// ---------------------------------------------------------------------------

function convertSwagger20(doc: Record<string, unknown>, warnings: SpecWarning[]): Record<string, unknown> {
  const out: Record<string, unknown> = { ...doc };

  const components: Record<string, unknown> = { ...(asRecord(out['components']) ?? {}) };
  components['schemas'] = out['definitions'] ?? {};
  components['securitySchemes'] = convertSecurityDefinitions(out['securityDefinitions']);
  out['components'] = components;
  delete out['definitions'];
  delete out['securityDefinitions'];
  // Swagger $refs point at #/definitions/...; rewrite them to the 3.x location.
  rewriteDefinitionRefs(out);

  if (!Array.isArray(out['servers'])) {
    const host = asString(out['host']);
    const basePath = asString(out['basePath']) ?? '/';
    const schemes = asArray(out['schemes'])?.map((s) => String(s));
    if (host) {
      const scheme = schemes?.includes('https') ? 'https' : (schemes?.[0] ?? 'https');
      out['servers'] = [{ url: `${scheme}://${host}${basePath}` }];
    } else {
      warnings.push({
        code: 'swagger-no-host',
        message: 'Swagger 2.0 document has no host; the explicit target baseUrl will be used.',
        severity: 'warning'
      });
      out['servers'] = [{ url: basePath }];
    }
  }

  const paths = asRecord(out['paths']) ?? {};
  const convertedPaths: Record<string, unknown> = {};
  for (const [path, itemValue] of Object.entries(paths)) {
    const item = asRecord(itemValue);
    if (!item) {
      convertedPaths[path] = itemValue;
      continue;
    }
    const convertedItem: Record<string, unknown> = { ...item };
    const pathParams = asArray(item['parameters']);
    if (pathParams) {
      convertedItem['parameters'] = pathParams.map((p) => convertSwagger20Parameter(asRecord(p))).filter(Boolean);
    }
    for (const method of [...OPERATION_KEYS, ...UNSUPPORTED_METHOD_KEYS]) {
      const opValue = item[method];
      const op = asRecord(opValue);
      if (!op) continue;
      convertedItem[method] = convertSwagger20Operation(op);
    }
    convertedPaths[path] = convertedItem;
  }
  out['paths'] = convertedPaths;
  return out;
}

function convertSwagger20Operation(op: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...op };
  const params = asArray(op['parameters']) ?? [];
  const convertedParams: Array<Record<string, unknown>> = [];
  let bodyParam: Record<string, unknown> | undefined;
  const formParams: Array<Record<string, unknown>> = [];

  for (const entry of params) {
    const p = asRecord(entry);
    if (!p) continue;
    const inValue = asString(p['in']);
    if (inValue === 'body') {
      bodyParam = p;
    } else if (inValue === 'formData') {
      formParams.push(p);
    } else {
      const converted = convertSwagger20Parameter(p);
      if (converted) convertedParams.push(converted);
    }
  }

  if (bodyParam) {
    out['requestBody'] = {
      required: bodyParam['required'] === true,
      description: asString(bodyParam['description']),
      content: { 'application/json': { schema: bodyParam['schema'] ?? {} } }
    };
  }
  if (formParams.length > 0) {
    const properties: Record<string, unknown> = {};
    const required: string[] = [];
    let hasFile = false;
    for (const p of formParams) {
      const name = asString(p['name']) ?? 'field';
      const schema = swaggerTypeToSchema(p);
      if (schema['type'] === 'string' && schema['format'] === 'binary') hasFile = true;
      properties[name] = schema;
      if (p['required'] === true) required.push(name);
    }
    const contentType = hasFile ? 'multipart/form-data' : 'application/x-www-form-urlencoded';
    out['requestBody'] = {
      required: required.length > 0,
      content: { [contentType]: { schema: { type: 'object', properties, required: required.length > 0 ? required : undefined } } }
    };
  }
  out['parameters'] = convertedParams;

  const responses = asRecord(op['responses']) ?? {};
  const convertedResponses: Record<string, unknown> = {};
  for (const [code, responseValue] of Object.entries(responses)) {
    const resp = asRecord(responseValue);
    if (!resp) {
      convertedResponses[code] = responseValue;
      continue;
    }
    const converted: Record<string, unknown> = { ...resp };
    if (resp['schema'] !== undefined) {
      converted['content'] = { 'application/json': { schema: resp['schema'] } };
      delete converted['schema'];
    }
    const headersRecord = asRecord(resp['headers']);
    if (headersRecord) {
      const convertedHeaders: Record<string, unknown> = {};
      for (const [headerName, headerValue] of Object.entries(headersRecord)) {
        const headerRec = asRecord(headerValue);
        convertedHeaders[headerName] = headerRec
          ? { description: asString(headerRec['description']), schema: swaggerTypeToSchema(headerRec) }
          : headerValue;
      }
      converted['headers'] = convertedHeaders;
    }
    convertedResponses[code] = converted;
  }
  out['responses'] = convertedResponses;
  return out;
}

function convertSwagger20Parameter(p: Record<string, unknown> | undefined): Record<string, unknown> | undefined {
  if (!p) return undefined;
  const inValue = asString(p['in']);
  if (inValue === 'body' || inValue === 'formData') return undefined;
  const schema = swaggerTypeToSchema(p);
  const converted: Record<string, unknown> = {
    name: asString(p['name']) ?? 'param',
    in: inValue ?? 'query',
    required: inValue === 'path' ? true : p['required'] === true,
    description: asString(p['description'])
  };
  if (Object.keys(schema).length > 0) converted['schema'] = schema;
  return converted;
}

function swaggerTypeToSchema(p: Record<string, unknown>): Record<string, unknown> {
  const schema: Record<string, unknown> = {};
  const type = asString(p['type']);
  if (type) schema['type'] = type === 'file' ? 'string' : type;
  if (type === 'file') schema['format'] = 'binary';
  const format = asString(p['format']);
  if (format) schema['format'] = format;
  for (const key of ['enum', 'minimum', 'maximum', 'minLength', 'maxLength', 'pattern', 'default', 'multipleOf', 'uniqueItems', 'minItems', 'maxItems', 'exclusiveMinimum', 'exclusiveMaximum']) {
    if (p[key] !== undefined) schema[key] = p[key];
  }
  const items = asRecord(p['items']);
  if (items) schema['items'] = swaggerTypeToSchema(items);
  if (p['collectionFormat'] !== undefined) schema['x-collection-format'] = p['collectionFormat'];
  return schema;
}

function rewriteDefinitionRefs(value: unknown): void {
  if (Array.isArray(value)) {
    for (const entry of value) rewriteDefinitionRefs(entry);
    return;
  }
  if (typeof value !== 'object' || value === null) return;
  const record = value as Record<string, unknown>;
  if (typeof record['$ref'] === 'string' && record['$ref'].startsWith('#/definitions/')) {
    record['$ref'] = record['$ref'].replace('#/definitions/', '#/components/schemas/');
  }
  for (const child of Object.values(record)) {
    rewriteDefinitionRefs(child);
  }
}

function convertSecurityDefinitions(defs: unknown): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [name, value] of Object.entries(asRecord(defs) ?? {})) {
    const rec = asRecord(value);
    if (!rec) continue;
    const type = asString(rec['type']);
    if (type === 'basic') {
      out[name] = { type: 'http', scheme: 'basic', description: asString(rec['description']) };
    } else if (type === 'apiKey') {
      out[name] = { type: 'apiKey', name: asString(rec['name']), in: asString(rec['in']), description: asString(rec['description']) };
    } else if (type === 'oauth2') {
      const flow = asString(rec['flow']) ?? 'implicit';
      out[name] = {
        type: 'oauth2',
        description: asString(rec['description']),
        flows: {
          [flow]: {
            tokenUrl: asString(rec['tokenUrl']),
            authorizationUrl: asString(rec['authorizationUrl']),
            scopes: asRecord(rec['scopes'])
          }
        }
      };
    }
  }
  return out;
}
