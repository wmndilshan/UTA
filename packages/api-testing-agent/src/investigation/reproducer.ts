/**
 * Defect reproduction: re-executes the originating test case and checks that
 * the same assertion fails again. Reproducibility upgrades the confidence of
 * a finding; non-reproducible findings are downgraded or marked flaky.
 */

import type { TestCase, TestCaseResult } from '../domain/models.js';

export interface ReproductionOutcome {
  status: 'reproduced' | 'not-reproduced' | 'not-attempted' | 'mutation-blocked';
  attempts: number;
  note?: string;
}

export async function reproduceFinding(
  testCase: TestCase,
  reexecute: (testCase: TestCase) => Promise<TestCaseResult>
): Promise<ReproductionOutcome & { result?: TestCaseResult }> {
  if (testCase.request.method !== 'GET') {
    // Mutating reproductions are skipped by default to avoid state damage;
    // the caller may explicitly allow them for mutation-mode runs.
    return { status: 'mutation-blocked', attempts: 0, note: 'non-GET reproduction skipped by policy' };
  }
  const result = await reexecute(testCase);
  const failedAgain = result.assertions.some((a) => a.outcome === 'failed');
  return {
    status: failedAgain ? 'reproduced' : 'not-reproduced',
    attempts: 1,
    result
  };
}

export async function reproduceFindingAllowed(
  testCase: TestCase,
  reexecute: (testCase: TestCase) => Promise<TestCaseResult>
): Promise<ReproductionOutcome & { result?: TestCaseResult }> {
  const result = await reexecute(testCase);
  const failedAgain = result.assertions.some((a) => a.outcome === 'failed');
  return {
    status: failedAgain ? 'reproduced' : 'not-reproduced',
    attempts: 1,
    result
  };
}
