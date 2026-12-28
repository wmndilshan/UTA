# Session Checkpoint and Resume (Phase 18)

## Artifact

`{artifactDir}/autonomous-checkpoint.json` (version 1)

Preserves: sessionId, objective, target identity, subgoals, completed/pending case keys, pending TestCase IR, budget usage, defect fingerprints, stoppingReason.

## CLI

```bash
pnpm uta autonomous-test ... --resume-from .runs/<run>/phase11
# or
pnpm uta autonomous-test ... --resume-from .runs/<run>/phase11/autonomous-checkpoint.json
```

## Behavior

1. Load checkpoint; reject on incompatible package/baseUrl/serial (USB↔Wi-Fi serial change allowed).
2. Skip completed case keys (no duplicate state-changing replay of finished cases).
3. Rebuild schedule for remaining admitted cases.
4. Checkpoint rewritten after each case and at session end.

## Tests

`packages/control-plane/test/schedulerAndDeduplication.test.ts` — resume skips completed keys.
