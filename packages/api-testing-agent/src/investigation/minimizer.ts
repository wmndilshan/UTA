/**
 * Failure minimizer: shrinks a failing request to a minimal failing payload
 * using a re-execution predicate (property-based shrinking).
 */

import type { ApiOperation, TestCase } from '../domain/models.js';
import { deepClone } from '../generation/requestMutation.js';

export async function minimizeTestCase(
  testCase: TestCase,
  operation: ApiOperation,
  isFailing: (candidate: TestCase) => Promise<boolean>
): Promise<TestCase | undefined> {
  let current = deepClone(testCase);
  if (!(await isFailing(current))) {
    return undefined;
  }

  // 1. Drop optional query parameters.
  const requiredQuery = new Set(operation.parameters.filter((p) => p.required).map((p) => p.name));
  for (const key of Object.keys({ ...(current.request.query ?? {}) })) {
    if (requiredQuery.has(key)) continue;
    const candidate = deepClone(current);
    delete candidate.request.query?.[key];
    if (await isFailing(candidate)) {
      current = candidate;
    }
  }

  // 2. Drop optional body keys (required ones must stay for the request to be valid).
  const body = current.request.body;
  if (body !== null && typeof body === 'object' && !Array.isArray(body)) {
    const record = body as Record<string, unknown>;
    const jsonKey = Object.keys(operation.requestBody?.content ?? {}).find((mt) => /json/i.test(mt));
    const schema = jsonKey !== undefined ? operation.requestBody?.content[jsonKey]?.schema : undefined;
    const required = new Set((schema?.['required'] as string[] | undefined) ?? []);
    for (const key of Object.keys(record)) {
      if (required.has(key)) continue;
      const candidate = deepClone(current);
      const candidateBody = candidate.request.body as Record<string, unknown>;
      delete candidateBody[key];
      if (await isFailing(candidate)) {
        current = candidate;
      }
    }

    // 3. Simplify remaining values.
    const currentBody = current.request.body;
    if (currentBody !== null && typeof currentBody === 'object' && !Array.isArray(currentBody)) {
      for (const [key, value] of Object.entries(currentBody as Record<string, unknown>)) {
        let simplified: unknown;
        if (typeof value === 'string' && value.length > 1) simplified = 'x';
        else if (typeof value === 'number' && value !== 1) simplified = 1;
        else if (typeof value === 'boolean' && value !== true) simplified = true;
        else if (Array.isArray(value) && value.length > 1) simplified = [value[0]];
        else continue;
        const candidate = deepClone(current);
        (candidate.request.body as Record<string, unknown>)[key] = simplified;
        if (await isFailing(candidate)) {
          current = candidate;
        }
      }
    }
  }

  return current;
}
