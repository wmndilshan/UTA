import { randomUUID } from "node:crypto"
import { fail, targetsOf, type Action, type ActionResult } from "./action"
import type { ElementRef } from "./query"
import { flatten, type UiNode } from "./ui"

/**
 * Holds a driver's latest snapshot and turns ElementRefs back into nodes.
 * Shared by every adapter so stale-snapshot rejection behaves identically.
 */
export class SnapshotCache {
  private current?: { id: string; nodes: Map<string, UiNode> }

  remember(root: UiNode): string {
    const id = randomUUID().slice(0, 8)
    this.current = { id, nodes: new Map(flatten(root).map(node => [node.id, node])) }
    return id
  }

  get latestId(): string | undefined {
    return this.current?.id
  }

  node(ref: ElementRef): UiNode | ActionResult {
    if (!this.current || ref.snapshotId !== this.current.id) {
      return fail("stale_snapshot", `snapshot ${ref.snapshotId} is not the latest (${this.current?.id ?? "none"}); observe again`)
    }
    const node = this.current.nodes.get(ref.elementId)
    if (!node) return fail("element_not_found", `element ${ref.elementId} is not in snapshot ${ref.snapshotId}`)
    return node
  }

  /** Validates every element an action names; returns a failure or the resolved nodes. */
  check(action: Action): UiNode[] | ActionResult {
    const nodes: UiNode[] = []
    for (const ref of targetsOf(action)) {
      const node = this.node(ref)
      if ("ok" in node) return node
      nodes.push(node)
    }
    return nodes
  }

  invalidate(): void {
    this.current = undefined
  }
}

export function isFailure(value: unknown): value is ActionResult {
  return typeof value === "object" && value !== null && "ok" in value && (value as ActionResult).ok === false
}
