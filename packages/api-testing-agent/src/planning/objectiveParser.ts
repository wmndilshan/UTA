/**
 * Objective parser: natural-language objective -> structured subgoals.
 *
 * Deterministic keyword-driven parsing is the default. An optional
 * provider-neutral LLM can refine subgoal suggestions, but every suggested
 * subgoal is validated against the deterministic kind map before use: the
 * model never executes HTTP requests and never adds unvalidated plans.
 */

export type SubgoalKind =
  | 'workflow'
  | 'crud'
  | 'validation'
  | 'calculation'
  | 'duplicate'
  | 'persistence'
  | 'pagination'
  | 'sorting'
  | 'auth'
  | 'contract'
  | 'comprehensive';

export interface Subgoal {
  id: string;
  text: string;
  kind: SubgoalKind;
}

interface KindRule {
  kind: SubgoalKind;
  patterns: RegExp[];
  text: (match: string) => string;
}

const KIND_RULES: KindRule[] = [
  {
    kind: 'workflow',
    patterns: [/payment/i, /transaction/i, /transfer/i, /checkout/i, /subscription/i],
    text: (m) => `Exercise the ${m} workflow end to end`
  },
  {
    kind: 'workflow',
    patterns: [/registration/i, /sign[- ]?up/i, /onboarding/i, /account creation/i],
    text: (m) => `Exercise the ${m} workflow end to end`
  },
  {
    kind: 'crud',
    patterns: [/crud/i, /lifecycle/i, /create.*update.*delete/i, /resource lifecycle/i],
    text: () => 'Verify full CRUD lifecycle per resource'
  },
  {
    kind: 'validation',
    patterns: [/validation/i, /invalid/i, /negative test/i, /malformed/i, /reject/i],
    text: () => 'Probe invalid and boundary inputs against documented constraints'
  },
  {
    kind: 'calculation',
    patterns: [/total/i, /calculation/i, /arithmetic/i, /balance/i, /amount/i, /sum/i, /price/i, /discount/i],
    text: () => 'Verify documented business calculations and invariants'
  },
  {
    kind: 'duplicate',
    patterns: [/duplicate/i, /idempoten/i, /double (?:submit|charge|payment)/i],
    text: () => 'Check duplicate submission behavior'
  },
  {
    kind: 'persistence',
    patterns: [/persist/i, /storage/i, /save(?:d|s)?\b/i, /durab/i],
    text: () => 'Verify persistence: writes must be readable afterwards'
  },
  {
    kind: 'pagination',
    patterns: [/paginat/i, /page (?:through|listing)/i, /cursor/i, /listing completeness/i],
    text: () => 'Check pagination consistency'
  },
  {
    kind: 'sorting',
    patterns: [/sort/i, /order(?:ing)?\b/i],
    text: () => 'Check sorting correctness'
  },
  {
    kind: 'auth',
    patterns: [/auth/i, /login/i, /token/i, /permission/i, /role/i, /credential/i, /unauthorized/i],
    text: () => 'Check authentication and authorization contracts'
  },
  {
    kind: 'contract',
    patterns: [/contract/i, /schema/i, /response shape/i, /content type/i, /status code/i],
    text: () => 'Validate response contract conformance'
  }
];

export interface ParsedObjective {
  objective: string;
  subgoals: Subgoal[];
  keywords: string[];
}

export function parseObjective(objective: string): ParsedObjective {
  const trimmed = objective.trim();
  const subgoals: Subgoal[] = [];
  const keywords = new Set<string>();
  let index = 0;

  const matched = new Set<SubgoalKind>();
  for (const rule of KIND_RULES) {
    for (const pattern of rule.patterns) {
      const match = pattern.exec(trimmed);
      if (match !== null) {
        keywords.add(match[0].toLowerCase());
        if (!matched.has(rule.kind)) {
          matched.add(rule.kind);
          index += 1;
          subgoals.push({
            id: `subgoal-${index}`,
            text: rule.text(match[0]),
            kind: rule.kind
          });
        }
        break;
      }
    }
  }

  if (subgoals.length === 0) {
    subgoals.push({
      id: 'subgoal-1',
      text: 'Comprehensive smoke: exercise every discovered operation',
      kind: 'comprehensive'
    });
  }

  return { objective: trimmed, subgoals, keywords: [...keywords] };
}

/** Map a free-text subgoal to a known kind; unknown kinds are rejected. */
export function classifySubgoalText(text: string): SubgoalKind | undefined {
  for (const rule of KIND_RULES) {
    for (const pattern of rule.patterns) {
      if (pattern.test(text)) return rule.kind;
    }
  }
  return undefined;
}

/**
 * Provider-neutral LLM interface. Implementations refine subgoal wording;
 * suggestions are always re-validated with classifySubgoalText before use.
 */
export interface ObjectiveLlmProvider {
  name: string;
  suggestSubgoals(input: { objective: string; operations: string[] }): Promise<string[]>;
}

export function mergeLlmSubgoals(
  deterministic: ParsedObjective,
  suggestions: string[]
): { subgoals: Subgoal[]; rejected: string[] } {
  const kinds = new Set(deterministic.subgoals.map((s) => s.kind));
  const subgoals = [...deterministic.subgoals];
  const rejected: string[] = [];
  let index = deterministic.subgoals.length;
  for (const suggestion of suggestions) {
    const kind = classifySubgoalText(suggestion);
    if (kind === undefined || kinds.has(kind)) {
      rejected.push(suggestion);
      continue;
    }
    kinds.add(kind);
    index += 1;
    subgoals.push({ id: `subgoal-${index}`, text: suggestion, kind });
  }
  return { subgoals, rejected };
}
