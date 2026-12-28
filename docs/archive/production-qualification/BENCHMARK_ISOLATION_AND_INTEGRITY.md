# Benchmark Isolation and Integrity — Phase 19

## Separation of evaluator material from the agent under test

| Location | Content | Reachable by UTA? |
|---|---|---|
| `eval/defect-benchmark/apps/<app>/` | Application source (the "production" code of each AUT) | Web case: **no** (agent gets a URL only). API case: the **defective or healthy build** is copied to a temp workspace outside the repo, as the authorized workspace. |
| `eval/defect-benchmark/evaluator/labels/*.json` | Ground-truth labels (defect ids, classes, locations, reference/actual) | Never given to the agent |
| `eval/defect-benchmark/evaluator/injection/*.json` | Anchored source edits that inject each defect | Never given to the agent |
| `eval/defect-benchmark/evaluator/oracle/*.mjs` | Differential evaluator oracles | Never given to the agent |
| `eval/defect-benchmark/evaluator/spec/*.md` | Evaluator-only reference specification | Never given to the agent |
| `eval/defect-benchmark/dataset.json` | Case metadata, objectives, evaluation rules, freeze | Not passed to the agent; only its digest is recorded in trial records |

UTA is given only what a real user would give it:

- **Web trials**: `autonomous-test -p web --url <baseUrl> --objective <objective> --json`
  plus UTA's own defaults. No repo path, no workspace flag, no labels.
- **API trials**: `investigate <workspace> --objective <objective> --url <baseUrl> --api-mutations --json`.
  The `<workspace>` is a digest-verified copy of the built variant placed in a fresh `/tmp`
  directory outside every git repository (so a `git` run inside the investigation cannot walk
  up into UTA's own history).
- **MCP trials**: the public MCP server over stdio, tool `autonomous_test` with
  `{ target: { platform: "web", baseUrl }, objective }` (same inputs as the CLI; no workspace
  is configured, so the Phase 13 QA tooling is off, as the CLI default is without `--workspace`).

## Automated isolation checks

`eval/defect-benchmark/harness/isolation.ts` (`isolationViolations`) runs before every trial and fails the
trial on any finding:

1. **Label ↔ injection agreement**: every label has an injection and every injection a label.
2. **No evaluator-shaped content inside an application**: no `evaluator`/`labels`/`injection`/
   `oracle` folder, no text matching `injected|injection|ground truth|defectId|defect id|
   evaluator|benchmark`, and no occurrence of any labelled defect id — checked in the source
   **and** in every built variant.
3. **Production UTA code never references the evaluation**: no `packages/*/src` or `apps/*/src`
   file may contain the string `eval/defect-benchmark`.

The checks are themselves tested in `eval/defect-benchmark/harness/dataset.test.ts`:

- "keeps the evaluator's answers out of everything the agent can reach" (empty violations);
- "fails when an application leaks evaluator material" (a planted leak is detected).

## Freeze and drift detection

- Dataset digest (24 frozen files + 17 variant digests):
  `1e2ba994bc25dce76be5102e0ee6d34f931325d9b44d6a2c8ab795159b8d44d3`,
  frozen `2026-12-23T15:26:35.859Z` (history of the two pre-run refreezes is documented in
  `INDEPENDENT_GROUND_TRUTH_DESIGN.md` and preserved in `dataset.json`).
- `verifyDataset()` runs before every trial (`runTrial`) and before every scoring run
  (`score.ts`); a changed, missing or added frozen file, or a variant that no longer builds to
  its frozen digest, stops the run with exit 2.
- Every trial record (`trial.json`) stores `datasetDigest`, `frozenAt`, the variant's
  `defectIds` and `digest`, the exact `command`, the base URL, and `utaSourceDigest` — a
  SHA-256 over every production `src/*.ts` file of `packages/*` and `apps/*`.
- The scorer emits a note when a trial ran under a digest other than the current one.

## Trial execution containment

- **No credentials**: each trial writes an empty `UTA_ENV_FILE`, strips every variable matching
  `/(API_KEY|_TOKEN$|SECRET)/i` or `/^UTA_(PROVIDER|MODEL_)/`, so the repository's `.env` is
  never read and no provider key can reach the agent. Trials ran keyless: every after-fix
  report records `llmCalls: 0, estimatedCostUsd: 0`.
- **No external network**: every trial ran inside its own network namespace:
  `unshare -n -r bash -c 'ip link set lo up && exec node --liftoff-only --import tsx …'`.
  Only loopback exists in the namespace, so a paid API call or any external request is
  impossible by construction, not only by policy.
- **Fresh application state**: each trial starts a new server process over the built variant
  with a fresh temporary data directory and 250 ms simulated latency, so trials cannot share
  writes. The API workspace is a fresh copy of the variant for each trial and its digest is
  re-checked after the copy.
- **Ignored evidence only**: all evidence is under `.runs/` (ignored by Git). No trial writes to
  tracked files.

## Evidence sets and non-mixing

| Root | Source snapshot | Contents |
|---|---|---|
| `.runs/defect-benchmark/trials-before-fix/` | pre-fix sources, digest `3a3daf5c8db78e6c07674358c763190555192fe2e4b61d385a0fdee8d02c39e9` | frozen baseline: 4 cases × CLI trials 1–5 |
| `.runs/defect-benchmark/trials/` | after-fix sources, digest `2d0e6a40be4b526e51e48e098f82432d841df278967b70a7bf596da7ee8c9c22` | after-fix: 4 cases × CLI trials 1–5, plus web CLI/MCP consistency trials |
| `.runs/defect-benchmark/trials-superseded/` | several | one API trial whose workspace sat inside a git repo (contaminated), one scratch web trial that hung at startup, five scratch runs superseded by official runs; each carries a `SUPERSEDED.txt` or its own record |

- `score.ts --label before-fix` reads only `trials-before-fix/`;
  `score.ts --label after-fix` reads only `trials/` and only `--cli` trials. MCP trials are
  never pooled into a defect-accuracy score.
- `scores/before-fix/scores.original.{json,md}` preserves the original pre-fix score files;
  re-scoring the same preserved trials after the directory move reproduced identical metrics.
- The source snapshots used for the pre-fix baseline are kept in
  `.runs/defect-benchmark/source-snapshots/before-fix.tar` and `before-fix.files`.

## Anti-fabrication controls

- Seeded defect labels are validated by evaluator-only differential oracles against the live
  variant servers (`eval/defect-benchmark/harness/oracle.*.test.ts`), part of `pnpm check`.
- Predictions are read from the agent's preserved report files by `score.ts` (never re-typed).
- The evaluation does not modify labels after any result: the digest check would fail any
  attempt to change a frozen label or application source, and `refreezes` records history.
- Healthy controls are the same seeds and source without injections; all findings on them are
  counted as false positives (`healthyControlFindings`).

## Residual limits of the isolation

- Isolation is **procedural plus network-namespace based**, not container/VM-level: the agent
  process runs on the same host user account, so a deliberately malicious agent could read
  `eval/defect-benchmark` from the filesystem if it were told to. The evaluated product never reads
  files outside its target/workspace and its production code is checked to not mention
  `eval/defect-benchmark`.
- The labels were authored by the same person as the applications (see
  `INDEPENDENT_GROUND_TRUTH_DESIGN.md`).
