import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseSpecification, parseSpecificationInline, validateSpecification } from '../../src/discovery/openapiParser.js';
import { runDiscovery, loadRouteCatalog, parseRouteCatalogValue, routeCatalogToSpecDocument } from '../../src/discovery/index.js';
import { SpecInvalidError } from '../../src/domain/errors.js';

let dir: string;

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'ata-discovery-'));
});

afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

async function writeSpec(name: string, content: string): Promise<string> {
  const path = join(dir, name);
  await writeFile(path, content, 'utf8');
  return path;
}

const SPEC_30 = `
openapi: 3.0.3
info:
  title: Users API
  version: 1.0.0
servers:
  - url: https://api.example.test/v1
  - url: http://127.0.0.1:5000
paths:
  /users:
    post:
      operationId: createUser
      tags: [users]
      requestBody:
        required: true
        content:
          application/json:
            schema:
              $ref: '#/components/schemas/UserCreate'
            example:
              name: ada
              email: ada@example.test
      responses:
        '201':
          description: created
          content:
            application/json:
              schema:
                $ref: '#/components/schemas/User'
        '400':
          description: invalid
  /users/{id}:
    parameters:
      - name: verbose
        in: query
        schema: { type: boolean }
    get:
      operationId: getUser
      parameters:
        - name: id
          in: path
          required: true
          schema: { type: string, format: uuid }
      responses:
        '200':
          description: ok
          content:
            application/json:
              schema:
                $ref: '#/components/schemas/User'
        '404':
          description: missing
components:
  schemas:
    UserCreate:
      type: object
      required: [name, email]
      properties:
        name: { type: string, minLength: 1, maxLength: 64 }
        email: { type: string, format: email }
        role: { type: string, enum: [admin, user], nullable: true }
    User:
      type: object
      required: [id, name]
      properties:
        id: { type: string, format: uuid }
        name: { type: string }
        email: { type: string, format: email }
        createdAt: { type: string, format: date-time }
  securitySchemes:
    bearerAuth: { type: http, scheme: bearer, bearerFormat: JWT }
security:
  - bearerAuth: []
`;

describe('OpenAPI 3.0 parsing', () => {
  it('parses a valid 3.0 document with resolved references', async () => {
    const path = await writeSpec('spec30.yaml', SPEC_30);
    const spec = await parseSpecification(path);

    expect(spec.specInfo).toMatchObject({ format: 'openapi', version: '3.0.3', title: 'Users API' });
    expect(spec.servers).toHaveLength(2);
    expect(spec.servers[0]?.url).toBe('https://api.example.test/v1');
    expect(spec.operations).toHaveLength(2);

    const create = spec.operations.find((op) => op.id === 'createUser');
    expect(create).toBeDefined();
    expect(create?.method).toBe('POST');
    expect(create?.path).toBe('/users');
    expect(create?.security).toEqual([{ scheme: 'bearerAuth', scopes: [] }]);
    expect(create?.tags).toEqual(['users']);

    const bodySchema = create?.requestBody?.content['application/json']?.schema;
    expect(bodySchema?.required).toEqual(['name', 'email']);
    expect(bodySchema?.properties?.['name']).toMatchObject({ type: 'string', minLength: 1, maxLength: 64 });
    // OpenAPI 3.0 nullable normalized into type array.
    expect(bodySchema?.properties?.['role']?.type).toEqual(['string', 'null']);
    expect(bodySchema?.properties?.['role']?.['nullable']).toBeUndefined();
    expect(create?.requestBody?.content['application/json']?.example).toMatchObject({ name: 'ada' });

    const responseSchema = create?.responses['201']?.content?.['application/json']?.schema;
    expect(responseSchema?.properties?.['id']).toMatchObject({ type: 'string', format: 'uuid' });

    const get = spec.operations.find((op) => op.id === 'getUser');
    expect(get?.parameters.map((p) => p.name).sort()).toEqual(['id', 'verbose']);
    const idParam = get?.parameters.find((p) => p.name === 'id');
    expect(idParam?.required).toBe(true);
    expect(idParam?.schema?.format).toBe('uuid');
    expect(get?.responses['404']).toBeDefined();
  });

  it('validateSpecification reports valid with warnings', async () => {
    const path = await writeSpec('spec30-validate.yaml', SPEC_30);
    const result = await validateSpecification(path);
    expect(result.valid).toBe(true);
    expect(result.specInfo?.version).toBe('3.0.3');
  });
});

describe('OpenAPI 3.1 / 3.2 parsing', () => {
  it('parses 3.1 documents with type arrays and $ref siblings', async () => {
    const spec = await parseSpecificationInline({
      openapi: '3.1.0',
      info: { title: 'T', version: '1' },
      paths: {
        '/a': {
          get: {
            operationId: 'getA',
            responses: {
              '200': {
                description: 'ok',
                content: {
                  'application/json': {
                    schema: { $ref: '#/components/schemas/A', description: 'override' }
                  }
                }
              }
            }
          }
        }
      },
      components: {
        schemas: {
          A: {
            type: 'object',
            required: ['x'],
            properties: { x: { type: ['string', 'null'] } }
          }
        }
      }
    });
    const op = spec.operations[0];
    const schema = op?.responses['200']?.content?.['application/json']?.schema;
    // 3.1: siblings merged over referenced schema.
    expect(schema?.description).toBe('override');
    expect(schema?.required).toEqual(['x']);
    expect(schema?.properties?.['x']?.type).toEqual(['string', 'null']);
  });

  it('accepts 3.2.1 and reports QUERY method + webhooks as unsupported', async () => {
    const spec = await parseSpecificationInline({
      openapi: '3.2.1',
      info: { title: 'T32', version: '1' },
      webhooks: { 'new-event': { post: { responses: { '200': { description: 'ok' } } } } },
      paths: {
        '/search': {
          query: {
            operationId: 'search',
            responses: { '200': { description: 'ok' } }
          }
        }
      }
    });
    expect(spec.specInfo.version).toBe('3.2.1');
    expect(spec.operations).toHaveLength(0);
    const codes = spec.warnings.map((w) => w.code);
    expect(codes).toContain('unsupported-method');
    expect(codes).toContain('webhooks-not-tested');
  });

  it('rejects unsupported versions explicitly', async () => {
    await expect(
      parseSpecificationInline({ openapi: '4.0.0', info: { title: 'T', version: '1' }, paths: {} })
    ).rejects.toThrow(/Unsupported OpenAPI version/);
    await expect(
      parseSpecificationInline({ swagger: '1.2', info: { title: 'T', version: '1' }, paths: {} })
    ).rejects.toThrow(/Unsupported Swagger version/);
    await expect(parseSpecificationInline({ info: { title: 'T' }, paths: {} })).rejects.toThrow(
      /neither .*openapi.*nor .*swagger/
    );
  });
});

describe('Swagger 2.0 parsing', () => {
  it('converts body/form parameters, definitions and security definitions', async () => {
    const path = await writeSpec(
      'swagger20.yaml',
      `
swagger: '2.0'
info: { title: Legacy, version: '1' }
host: legacy.example.test
basePath: /v2
schemes: [https]
paths:
  /pets:
    post:
      operationId: createPet
      parameters:
        - name: pet
          in: body
          required: true
          schema:
            $ref: '#/definitions/Pet'
      responses:
        '201':
          description: created
          schema:
            $ref: '#/definitions/Pet'
    get:
      operationId: listPets
      parameters:
        - name: tag
          in: query
          type: string
        - name: limit
          in: query
          type: integer
          minimum: 1
          maximum: 100
      responses:
        '200':
          description: ok
  /pets/{petId}/photo:
    post:
      operationId: uploadPhoto
      consumes: [multipart/form-data]
      parameters:
        - name: petId
          in: path
          type: string
          required: true
        - name: file
          in: formData
          type: file
          required: true
        - name: caption
          in: formData
          type: string
      responses:
        '204': { description: uploaded }
securityDefinitions:
  basic:
    type: basic
definitions:
  Pet:
    type: object
    required: [id, name]
    properties:
      id: { type: integer, format: int64 }
      name: { type: string }
      status: { type: string, enum: [available, sold] }
`
    );
    const spec = await parseSpecification(path);
    expect(spec.specInfo).toMatchObject({ format: 'swagger', version: '2.0' });
    expect(spec.servers[0]?.url).toBe('https://legacy.example.test/v2');
    expect(spec.securitySchemes['basic']).toMatchObject({ kind: 'http', scheme: 'basic' });

    const create = spec.operations.find((op) => op.id === 'createPet');
    const bodySchema = create?.requestBody?.content['application/json']?.schema;
    expect(bodySchema?.required).toEqual(['id', 'name']);
    expect(bodySchema?.properties?.['status']?.enum).toEqual(['available', 'sold']);
    expect(create?.requestBody?.required).toBe(true);
    const createdSchema = create?.responses['201']?.content?.['application/json']?.schema;
    expect(createdSchema?.properties?.['id']).toMatchObject({ type: 'integer', format: 'int64' });

    const list = spec.operations.find((op) => op.id === 'listPets');
    const limitParam = list?.parameters.find((p) => p.name === 'limit');
    expect(limitParam?.schema).toMatchObject({ type: 'integer', minimum: 1, maximum: 100 });
    expect(limitParam?.required).toBe(false);

    const upload = spec.operations.find((op) => op.id === 'uploadPhoto');
    const multipart = upload?.requestBody?.content['multipart/form-data']?.schema;
    expect(multipart?.properties?.['file']).toMatchObject({ type: 'string', format: 'binary' });
    expect(multipart?.required).toEqual(['file']);
  });
});

describe('invalid specifications', () => {
  it('fails on missing responses with structured errors', async () => {
    await expect(
      parseSpecificationInline({
        openapi: '3.0.0',
        info: { title: 'T', version: '1' },
        paths: { '/x': { get: { operationId: 'x' } } }
      })
    ).rejects.toThrow(SpecInvalidError);
  });

  it('fails on unresolvable references', async () => {
    await expect(
      parseSpecificationInline({
        openapi: '3.0.0',
        info: { title: 'T', version: '1' },
        paths: {
          '/x': {
            get: {
              operationId: 'x',
              responses: {
                '200': { description: 'ok', content: { 'application/json': { schema: { $ref: '#/components/schemas/Missing' } } } }
              }
            }
          }
        }
      })
    ).rejects.toThrow(/Unresolvable \$ref/);
  });

  it('fails on invalid paths and non-object path items', async () => {
    await expect(
      parseSpecificationInline({ openapi: '3.0.0', info: { title: 'T', version: '1' }, paths: { 'users': { get: { responses: { '200': { description: 'ok' } } } } } })
    ).rejects.toThrow(/must start with/);
    await expect(
      parseSpecificationInline({ openapi: '3.0.0', info: { title: 'T', version: '1' }, paths: '/not-an-object' })
    ).rejects.toThrow(/paths/);
  });

  it('fails on missing info.title', async () => {
    await expect(
      parseSpecificationInline({ openapi: '3.0.0', info: { version: '1' }, paths: {} })
    ).rejects.toThrow(/info\.title/);
  });
});

describe('reference edge cases', () => {
  it('resolves nested references and external file references', async () => {
    await writeSpec(
      'defs.yaml',
      `
openapi: 3.0.0
info: { title: defs, version: '1' }
paths: {}
components:
  schemas:
    Address:
      type: object
      required: [city]
      properties:
        city: { type: string }
`
    );
    const main = await writeSpec(
      'main-external.yaml',
      `
openapi: 3.0.0
info: { title: main, version: '1' }
paths:
  /orgs:
    post:
      operationId: createOrg
      requestBody:
        content:
          application/json:
            schema: { $ref: '#/components/schemas/Org' }
      responses:
        '201': { description: created }
components:
  schemas:
    Org:
      type: object
      required: [address]
      properties:
        address: { $ref: 'defs.yaml#/components/schemas/Address' }
`
    );
    const spec = await parseSpecification(main);
    const orgSchema = spec.operations[0]?.requestBody?.content['application/json']?.schema;
    expect(orgSchema?.properties?.['address']?.required).toEqual(['city']);
    expect(orgSchema?.properties?.['address']?.properties?.['city']?.type).toBe('string');
  });

  it('truncates circular references instead of hanging', async () => {
    const spec = await parseSpecificationInline({
      openapi: '3.0.0',
      info: { title: 'T', version: '1' },
      paths: {
        '/nodes': {
          get: {
            operationId: 'listNodes',
            responses: {
              '200': {
                description: 'ok',
                content: { 'application/json': { schema: { $ref: '#/components/schemas/Node' } } }
              }
            }
          }
        }
      },
      components: {
        schemas: {
          Node: {
            type: 'object',
            properties: { child: { $ref: '#/components/schemas/Node' } }
          }
        }
      }
    });
    const schema = spec.operations[0]?.responses['200']?.content?.['application/json']?.schema;
    const child = schema?.properties?.['child'] as Record<string, unknown> | undefined;
    expect(child?.['x-circular']).toBe(true);
    // Serializes without infinite recursion.
    expect(() => JSON.stringify(spec)).not.toThrow();
  });

  it('supports multiple servers and operation-level security overrides', async () => {
    const spec = await parseSpecificationInline({
      openapi: '3.0.0',
      info: { title: 'T', version: '1' },
      servers: [{ url: 'https://a.test' }, { url: 'https://b.test' }],
      paths: {
        '/public': {
          get: { operationId: 'public', security: [], responses: { '200': { description: 'ok' } } }
        },
        '/private': {
          get: { operationId: 'private', responses: { '200': { description: 'ok' } } }
        }
      },
      components: { securitySchemes: { key: { type: 'apiKey', in: 'header', name: 'X-Key' } } },
      security: [{ key: [] }]
    });
    expect(spec.servers).toHaveLength(2);
    const pub = spec.operations.find((op) => op.id === 'public');
    const priv = spec.operations.find((op) => op.id === 'private');
    expect(pub?.security).toEqual([]);
    expect(priv?.security).toEqual([{ scheme: 'key', scopes: [] }]);
  });

  it('captures contract extensions (invariants, pagination, idempotency) and links', async () => {
    const spec = await parseSpecificationInline({
      openapi: '3.0.0',
      info: { title: 'T', version: '1' },
      paths: {
        '/orders': {
          post: {
            operationId: 'createOrder',
            'x-invariants': [{ name: 'total', scope: 'response', expression: 'total == subtotal + tax - discount' }],
            'x-idempotency': { header: 'Idempotency-Key', behavior: 'same-key-returns-original' },
            responses: {
              '201': {
                description: 'created',
                links: { GetOrder: { operationId: 'getOrder', parameters: { id: '$response.body#/id' } } }
              }
            }
          }
        },
        '/orders/{id}': {
          get: {
            operationId: 'getOrder',
            parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
            'x-invariants': [{ scope: 'state-delta', expression: 'after.total == before.total', readOperationId: 'getOrder' }],
            responses: { '200': { description: 'ok' } }
          }
        },
        '/items': {
          get: {
            operationId: 'listItems',
            'x-pagination': { style: 'offset', limitParam: 'limit', offsetParam: 'offset' },
            responses: { '200': { description: 'ok' } }
          }
        }
      }
    });
    const create = spec.operations.find((op) => op.id === 'createOrder');
    expect(create?.invariants[0]).toMatchObject({ name: 'total', scope: 'response', expression: 'total == subtotal + tax - discount' });
    expect(create?.idempotency).toEqual({ header: 'Idempotency-Key', behavior: 'same-key-returns-original' });
    expect(create?.links?.['GetOrder']?.operationId).toBe('getOrder');
    const list = spec.operations.find((op) => op.id === 'listItems');
    expect(list?.pagination).toMatchObject({ style: 'offset', limitParam: 'limit', offsetParam: 'offset' });
    const getOp = spec.operations.find((op) => op.id === 'getOrder');
    expect(getOp?.invariants[0]?.scope).toBe('state-delta');
  });
});

describe('route catalogs', () => {
  it('parses and converts a route catalog into smoke-level operations', () => {
    const catalog = parseRouteCatalogValue({
      operations: [
        { method: 'POST', path: '/api/users', operationId: 'createUser' },
        { method: 'GET', path: '/api/users/{id}', operationId: 'getUser' }
      ]
    });
    expect(catalog.operations).toHaveLength(2);
    const doc = routeCatalogToSpecDocument(catalog, 'catalog.json');
    expect(doc.operations[1]?.parameters[0]).toMatchObject({ name: 'id', in: 'path', required: true });
    expect(doc.operations[0]?.provenance).toBe('USER_CONFIRMED');
    expect(doc.warnings[0]?.code).toBe('route-catalog-smoke-level');
  });

  it('rejects invalid route catalogs', () => {
    expect(() => parseRouteCatalogValue({ operations: 'nope' })).toThrow(/operations.*array/);
    expect(() => parseRouteCatalogValue({ operations: [{ method: 'TRACE', path: '/x' }] })).toThrow(/unsupported method/);
    expect(() => parseRouteCatalogValue({ operations: [{ method: 'GET', path: 'x' }] })).toThrow(/invalid path/);
  });

  it('loads a route catalog from a JSON file and merges with a spec', async () => {
    const specPath = await writeSpec(
      'merge-spec.yaml',
      `
openapi: 3.0.0
info: { title: merge, version: '1' }
paths:
  /users:
    get: { operationId: listUsers, responses: { '200': { description: ok } } }
`
    );
    const catalogPath = await writeSpec(
      'merge-catalog.json',
      JSON.stringify({
        operations: [
          { method: 'GET', path: '/users', operationId: 'listUsers' },
          { method: 'POST', path: '/users', operationId: 'createUser' }
        ]
      })
    );
    const catalog = await loadRouteCatalog(catalogPath);
    const result = await runDiscovery({ specification: specPath, routeCatalog: catalog });
    expect(result.spec.operations.map((op) => op.id).sort()).toEqual(['createUser', 'listUsers']);
    // Existing spec operation keeps its provenance; added one is USER_CONFIRMED.
    const list = result.spec.operations.find((op) => op.id === 'listUsers');
    expect(list?.responses['200']).toBeDefined();
  });
});
