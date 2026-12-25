/**
 * API knowledge model assembly: combines the parsed specification with the
 * inferred resource graph into the structure every planner and oracle uses.
 * Provenance is preserved for every piece of knowledge.
 */

import type { ApiKnowledge, ApiSpecDocument, PaginationSpec } from '../domain/models.js';
import { inferDependencies, inferResources } from './resourceGraph.js';

export function buildApiKnowledge(spec: ApiSpecDocument): ApiKnowledge {
  const resources = inferResources(spec.operations);
  const dependencies = inferDependencies(spec.operations, resources);
  const invariants = spec.operations.flatMap((op) =>
    op.invariants.map((invariant) => ({ operationId: op.id, invariant }))
  );
  const paginationOps = spec.operations
    .filter((op) => op.pagination !== undefined)
    .map((op) => ({ operationId: op.id, spec: op.pagination as PaginationSpec, provenance: 'SPECIFIED' as const }));
  const authRequirements: ApiKnowledge['authRequirements'] = {};
  for (const op of spec.operations) {
    authRequirements[op.id] = { requirements: op.security, provenance: 'SPECIFIED' };
  }
  return {
    spec,
    resources,
    dependencies,
    invariants,
    paginationOps,
    authRequirements,
    observations: []
  };
}

export { inferResources, inferDependencies, collectionPathOf, singularize, pathParamSegments } from './resourceGraph.js';
