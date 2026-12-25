/**
 * Resource lifecycle: tracks resources created by the current run and cleans
 * up ONLY those resources. Pre-existing data is never deleted.
 */

import type { CreatedResource } from './stateMachine.js';

export class ResourceLifecycle {
  private readonly resources: CreatedResource[] = [];

  register(resource: CreatedResource): void {
    this.resources.push(resource);
  }

  markDeleted(id: string): void {
    const resource = this.resources.find((r) => r.id === id);
    if (resource !== undefined) resource.deleted = true;
  }

  /** True when the id was created by this run. */
  owns(id: string): boolean {
    return this.resources.some((r) => r.id === id);
  }

  pendingCleanup(): CreatedResource[] {
    return this.resources.filter((r) => !r.deleted && r.deleteOperationId !== undefined);
  }

  all(): CreatedResource[] {
    return [...this.resources];
  }

  /**
   * Delete resources created by this run (mutation mode only). The executor
   * returns true when the delete succeeded.
   */
  async cleanup(deleteExecutor: (operationId: string, id: string) => Promise<boolean>): Promise<{ deleted: number; failed: number }> {
    let deleted = 0;
    let failed = 0;
    for (const resource of this.pendingCleanup()) {
      const ok = await deleteExecutor(resource.deleteOperationId as string, resource.id);
      if (ok) {
        resource.deleted = true;
        deleted += 1;
      } else {
        failed += 1;
      }
    }
    return { deleted, failed };
  }
}
