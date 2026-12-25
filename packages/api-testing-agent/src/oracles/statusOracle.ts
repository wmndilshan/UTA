/**
 * HTTP status oracle: expected vs actual status codes.
 */

import type { AssertionSpec, CapturedResponse } from '../domain/models.js';

export interface OracleOutcome {
  passed: boolean;
  message: string;
  expected?: string;
  actual?: string;
}

export function checkStatusAssertion(assertion: AssertionSpec, response: CapturedResponse): OracleOutcome {
  const statuses = assertion.statuses ?? [];
  if (assertion.type === 'status-in') {
    if (statuses.length === 0) {
      return { passed: true, message: 'no expected statuses; observed only' };
    }
    const passed = statuses.includes(response.status);
    return {
      passed,
      message: passed
        ? `status ${response.status} matches expectation`
        : `status ${response.status} is not one of the expected statuses`,
      expected: statuses.join(' | '),
      actual: String(response.status)
    };
  }
  if (assertion.type === 'not-status') {
    const passed = !statuses.includes(response.status);
    return {
      passed,
      message: passed
        ? `status ${response.status} correctly avoided forbidden statuses`
        : `status ${response.status} is forbidden (${statuses.join(' | ')}) but was returned`,
      expected: `not in [${statuses.join(' | ')}]`,
      actual: String(response.status)
    };
  }
  return { passed: true, message: 'status assertion not applicable' };
}

/** Success statuses documented for an operation (2xx keys or examples). */
export function documentedSuccessStatuses(statuses: string[]): number[] {
  const success: number[] = [];
  for (const key of statuses) {
    const direct = /^(\d{3})$/.exec(key);
    if (direct !== null) {
      const code = Number(direct[1]);
      if (code >= 200 && code < 300) success.push(code);
      continue;
    }
    const range = /^([1-5])XX$/.exec(key);
    if (range !== null && (range[1] === '2')) {
      for (let code = 200; code < 300; code++) success.push(code);
    }
  }
  return [...new Set(success)];
}
