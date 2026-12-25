/**
 * Discovery entry point: combines specification parsing and route catalogs.
 */

import type { ApiSpecDocument } from '../domain/models.js';
import { ConfigError } from '../domain/errors.js';
import {
  parseSpecification,
  parseSpecificationInline,
  validateSpecification,
  type SpecificationValidation
} from './openapiParser.js';
import {
  loadRouteCatalog,
  parseRouteCatalogValue,
  routeCatalogToSpecDocument,
  type RouteCatalog,
  type RouteCatalogOperation
} from './routeCatalog.js';

export interface DiscoveryInput {
  specification?: string;
  specificationInline?: unknown;
  routeCatalog?: string | RouteCatalog;
}

export interface DiscoveryResult {
  spec: ApiSpecDocument;
}

export async function runDiscovery(input: DiscoveryInput): Promise<DiscoveryResult> {
  let spec: ApiSpecDocument | undefined;

  if (input.specification !== undefined) {
    spec = await parseSpecification(input.specification);
  } else if (input.specificationInline !== undefined) {
    spec = await parseSpecificationInline(input.specificationInline);
  }

  if (input.routeCatalog !== undefined) {
    const catalog =
      typeof input.routeCatalog === 'string' ? await loadRouteCatalog(input.routeCatalog) : input.routeCatalog;
    if (spec === undefined) {
      spec = routeCatalogToSpecDocument(catalog, 'route-catalog');
    } else {
      const existing = new Set(spec.operations.map((op) => `${op.method} ${op.path}`));
      const catalogOperations = routeCatalogToSpecDocument(catalog, 'route-catalog').operations;
      for (const op of catalogOperations) {
        if (!existing.has(`${op.method} ${op.path}`)) {
          spec = {
            ...spec,
            operations: [...spec.operations, op],
            warnings: [
              ...spec.warnings,
              {
                code: 'route-catalog-augmentation',
                message: `Operation ${op.method} ${op.path} added from route catalog (no response contract).`,
                severity: 'warning'
              }
            ]
          };
        }
      }
    }
  }

  if (spec === undefined) {
    throw new ConfigError('Discovery requires a specification, specificationInline or routeCatalog');
  }
  return { spec };
}

export { parseSpecification, parseSpecificationInline, validateSpecification, loadRouteCatalog, parseRouteCatalogValue, routeCatalogToSpecDocument };
export type { SpecificationValidation, RouteCatalog, RouteCatalogOperation };
