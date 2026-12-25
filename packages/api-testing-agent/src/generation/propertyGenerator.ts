/**
 * Property-based variation generation.
 *
 * Produces multiple deterministic valid variations of an operation's request
 * so property-style invariants can be exercised across inputs. Shrinking of
 * failing payloads lives in investigation/minimizer.ts (it needs an execution
 * predicate).
 */

import type { ApiOperation } from '../domain/models.js';
import { createRng, deriveSeed } from './rng.js';
import { generateValidRequest, type GeneratedRequest } from './validData.js';

export function generatePropertyVariations(
  op: ApiOperation,
  baseSeed: number,
  count: number
): GeneratedRequest[] {
  const out: GeneratedRequest[] = [];
  for (let i = 0; i < count; i++) {
    const rng = createRng(deriveSeed(baseSeed, 'property', op.id, i));
    out.push(generateValidRequest(op, rng, { useExamples: false }));
  }
  return out;
}
