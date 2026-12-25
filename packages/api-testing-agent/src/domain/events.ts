/**
 * Agent event catalog. Events are the integration surface for future hosts
 * (see docs/AGENT_EVENTS.md). Payloads are plain JSON-safe objects.
 */

export type AgentEventName =
  | 'run.started'
  | 'discovery.completed'
  | 'plan.created'
  | 'operation.started'
  | 'request.completed'
  | 'assertion.completed'
  | 'finding.detected'
  | 'finding.reproduced'
  | 'regression.generated'
  | 'budget.exhausted'
  | 'run.completed'
  | 'run.failed'
  | 'warning';

export interface AgentEvent {
  type: AgentEventName;
  at: string;
  runId?: string;
  data: Record<string, unknown>;
}

export type EventListener = (event: AgentEvent) => void;

export interface EventEmitter {
  on(event: AgentEventName, listener: EventListener): () => void;
  emit(event: AgentEvent): void;
}

export function createEventEmitter(): EventEmitter {
  const listeners = new Map<AgentEventName, Set<EventListener>>();
  return {
    on(event, listener) {
      let set = listeners.get(event);
      if (!set) {
        set = new Set();
        listeners.set(event, set);
      }
      set.add(listener);
      return () => set?.delete(listener);
    },
    emit(event) {
      const set = listeners.get(event.type);
      if (set) {
        for (const listener of set) {
          try {
            listener(event);
          } catch {
            // Listener errors must never break the agent run.
          }
        }
      }
    }
  };
}

export function nowIso(): string {
  return new Date().toISOString();
}
