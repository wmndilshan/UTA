/**
 * Resource graph inference.
 *
 * Derives resources (collection/detail paths), CRUD roles and operation
 * dependencies from the normalized operation list. All inferred knowledge is
 * tagged INFERRED so it is never mistaken for a specification fact; OpenAPI
 * links, when present, upgrade the dependency to SPECIFIED.
 */

import type { ApiOperation, OperationDependency, ResourceModel } from '../domain/models.js';

export function collectionPathOf(path: string): string {
  const segments = path.split('/').filter((seg) => seg.length > 0 && !seg.startsWith('{'));
  return `/${segments.join('/')}`.replace(/\/+/g, '/');
}

export function pathParamSegments(path: string): Array<{ index: number; name: string }> {
  return path
    .split('/')
    .map((seg, index) => ({ seg, index }))
    .filter(({ seg }) => seg.startsWith('{') && seg.endsWith('}') && seg.length > 2)
    .map(({ seg, index }) => ({ index, name: seg.slice(1, -1) }));
}

export function singularize(name: string): string {
  if (name.endsWith('ies') && name.length > 3) return `${name.slice(0, -3)}y`;
  if (name.endsWith('ses') && name.length > 3) return name.slice(0, -2);
  if (name.endsWith('s') && !name.endsWith('ss') && name.length > 1) return name.slice(0, -1);
  return name;
}

export function inferResources(operations: ApiOperation[]): ResourceModel[] {
  const groups = new Map<string, ApiOperation[]>();
  for (const op of operations) {
    const key = collectionPathOf(op.path);
    const list = groups.get(key) ?? [];
    list.push(op);
    groups.set(key, list);
  }

  const resources: ResourceModel[] = [];
  for (const [collectionPath, ops] of groups) {
    const name = collectionPath.split('/').filter(Boolean).pop() ?? 'resource';
    const singular = singularize(name);
    const detailParam = findDetailParam(ops, collectionPath);

    const byRole = (method: string, isDetail: boolean): string | undefined =>
      ops.find((op) => op.method === method && isDetailPath(op.path, collectionPath) === isDetail)?.id;

    const custom = ops.filter((op) => !isStandardRole(op, collectionPath)).map((op) => op.id);

    resources.push({
      name,
      pathTemplate: collectionPath,
      singular,
      identifierParam: detailParam ?? 'id',
      operations: {
        create: byRole('POST', false),
        list: byRole('GET', false),
        read: byRole('GET', true),
        update: byRole('PATCH', true) ?? byRole('PUT', true),
        delete: byRole('DELETE', true),
        custom
      },
      provenance: 'INFERRED'
    });
  }
  return resources;
}

function findDetailParam(ops: ApiOperation[], collectionPath: string): string | undefined {
  for (const op of ops) {
    const segs = pathParamSegments(op.path);
    if (segs.length === 1 && op.path === `${collectionPath}/{${segs[0]?.name}}`) {
      return segs[0]?.name;
    }
  }
  return undefined;
}

function isDetailPath(path: string, collectionPath: string): boolean {
  const segs = pathParamSegments(path);
  return segs.length === 1 && path === `${collectionPath}/{${segs[0]?.name}}`;
}

function isStandardRole(op: ApiOperation, collectionPath: string): boolean {
  const detail = isDetailPath(op.path, collectionPath);
  const collectionLevel = op.path === collectionPath;
  if (!collectionLevel && !detail) return false;
  switch (op.method) {
    case 'POST':
      return collectionLevel;
    case 'GET':
      return true;
    case 'PUT':
    case 'PATCH':
    case 'DELETE':
      return detail;
    default:
      return false;
  }
}

/**
 * Infer which operations can supply path parameters for which consumers.
 * Preference: OpenAPI links (SPECIFIED), then create, then list operations.
 */
export function inferDependencies(operations: ApiOperation[], resources: ResourceModel[]): OperationDependency[] {
  const byId = new Map(operations.map((op) => [op.id, op]));
  const deps: OperationDependency[] = [];

  for (const op of operations) {
    const segs = pathParamSegments(op.path);
    for (const seg of segs) {
      const owner = findOwnerResource(op.path, seg.index, resources);
      if (!owner) continue;
      const linkFields = linkExtractFields(op, byId);
      const provider = providerViaLinks(op, byId) ?? owner.operations.create ?? owner.operations.list;
      if (!provider) continue;
      const extractFrom = unique([...linkFields, seg.name, `${owner.singular}Id`, `${owner.singular}_id`, 'id']);
      deps.push({
        fromOperationId: provider,
        toOperationId: op.id,
        param: seg.name,
        source: 'response-body',
        extractFrom,
        provenance: linkFields.length > 0 ? 'SPECIFIED' : 'INFERRED'
      });
    }
  }
  return deps;
}

/** The param-free path prefix before the {param} segment names the owner. */
function findOwnerResource(path: string, segIndex: number, resources: ResourceModel[]): ResourceModel | undefined {
  const before = path
    .split('/')
    .slice(0, segIndex)
    .filter((s) => s.length > 0 && !s.startsWith('{'));
  const ownerPrefix = `/${before.join('/')}`;
  return (
    resources.find((r) => ownerPrefix === r.pathTemplate) ??
    resources.find((r) => ownerPrefix.startsWith(`${r.pathTemplate}/`))
  );
}

function providerViaLinks(consumer: ApiOperation, byId: Map<string, ApiOperation>): string | undefined {
  for (const providerOp of byId.values()) {
    for (const link of Object.values(providerOp.links ?? {})) {
      if (link.operationId === consumer.id) {
        return providerOp.id;
      }
    }
  }
  return undefined;
}

function linkExtractFields(consumer: ApiOperation, byId: Map<string, ApiOperation>): string[] {
  const fields: string[] = [];
  for (const providerOp of byId.values()) {
    for (const link of Object.values(providerOp.links ?? {})) {
      if (link.operationId === consumer.id) {
        for (const value of Object.values(link.parameters ?? {})) {
          const match = /^\$response\.body#\/?(.*)$/.exec(String(value));
          if (match) {
            const field = match[1]?.split('/').pop();
            if (field) fields.push(field);
          }
        }
      }
    }
  }
  return fields;
}

function unique(values: string[]): string[] {
  return [...new Set(values)];
}
