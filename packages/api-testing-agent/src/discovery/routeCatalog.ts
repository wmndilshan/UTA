/**
 * Route catalog ingestion.
 *
 * An explicit route catalog lets users or future host integrations (e.g. a
 * UTA code-intelligence adapter discovering Express/Nest/Fastify routes)
 * supply operations when no OpenAPI document exists. Route catalog operations
 * carry no response contract, so checks against them are smoke-level only.
 */

import { readFile } from 'node:fs/promises';
import { isAbsolute, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import type { ApiOperation, ApiSpecDocument, HttpMethod } from '../domain/models.js';
import { DiscoveryError } from '../domain/errors.js';

const SUPPORTED_METHODS: readonly HttpMethod[] = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'];

export interface RouteCatalogOperation {
  method: string;
  path: string;
  operationId?: string;
  tag?: string;
}

export interface RouteCatalog {
  operations: RouteCatalogOperation[];
}

export function parseRouteCatalogValue(value: unknown): RouteCatalog {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new DiscoveryError('Route catalog must be an object with an "operations" array');
  }
  const record = value as Record<string, unknown>;
  const ops = record['operations'];
  if (!Array.isArray(ops)) {
    throw new DiscoveryError('Route catalog requires an "operations" array');
  }
  const operations: RouteCatalogOperation[] = [];
  for (const entry of ops) {
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
      throw new DiscoveryError('Route catalog operation entries must be objects');
    }
    const rec = entry as Record<string, unknown>;
    const method = typeof rec['method'] === 'string' ? rec['method'].toUpperCase() : '';
    const path = typeof rec['path'] === 'string' ? rec['path'] : '';
    if (!SUPPORTED_METHODS.includes(method as HttpMethod)) {
      throw new DiscoveryError(`Route catalog operation has unsupported method '${String(rec['method'])}'`);
    }
    if (!path.startsWith('/') || /\{[^{}]*\}/.test(path) === false && /\{|\}/.test(path)) {
      throw new DiscoveryError(`Route catalog operation has invalid path '${path}'`);
    }
    operations.push({
      method,
      path,
      operationId: typeof rec['operationId'] === 'string' ? rec['operationId'] : undefined,
      tag: typeof rec['tag'] === 'string' ? rec['tag'] : undefined
    });
  }
  return { operations };
}

export async function loadRouteCatalog(source: string): Promise<RouteCatalog> {
  const abs = isAbsolute(source) ? source : resolve(process.cwd(), source);
  let text: string;
  try {
    text = await readFile(abs, 'utf8');
  } catch {
    throw new DiscoveryError(`Route catalog file not found: ${abs}`);
  }
  let value: unknown;
  const trimmed = text.trim();
  if (trimmed.startsWith('{')) {
    try {
      value = JSON.parse(trimmed);
    } catch (err) {
      throw new DiscoveryError(`Invalid JSON route catalog ${abs}: ${(err as Error).message}`);
    }
  } else {
    try {
      value = parseYaml(trimmed);
    } catch (err) {
      throw new DiscoveryError(`Invalid YAML route catalog ${abs}: ${(err as Error).message}`);
    }
  }
  return parseRouteCatalogValue(value);
}

export function routeCatalogToSpecDocument(catalog: RouteCatalog, location: string): ApiSpecDocument {
  const operations: ApiOperation[] = catalog.operations.map((entry) => {
    const pathParams = (entry.path.match(/\{[^{}]*\}/g) ?? []).map((m) => m.slice(1, -1));
    return {
      id: entry.operationId ?? `${entry.method} ${entry.path}`,
      operationId: entry.operationId,
      method: entry.method as HttpMethod,
      path: entry.path,
      tags: entry.tag ? [entry.tag] : [],
      deprecated: false,
      parameters: pathParams.map((name) => ({
        name,
        in: 'path' as const,
        required: true,
        schema: { type: 'string' }
      })),
      responses: {
        default: { statusCode: 'default', description: 'Route catalog: no response contract available' }
      },
      security: [],
      invariants: [],
      provenance: 'USER_CONFIRMED'
    };
  });
  return {
    specInfo: { format: 'openapi', version: 'route-catalog', title: `Route catalog ${location}` },
    servers: [],
    operations,
    securitySchemes: {},
    warnings: [
      {
        code: 'route-catalog-smoke-level',
        message: 'Route catalog has no response contract: checks are smoke-level observations only.',
        severity: 'warning'
      }
    ],
    source: { kind: 'route-catalog', location }
  };
}
