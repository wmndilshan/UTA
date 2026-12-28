# Controlled defect benchmark

A frozen, same-author controlled benchmark for defect discovery and regression proof. Two small
applications are evaluated in healthy and defective builds; the evaluator knows the ground
truth (defect identities, injected edits, reference behaviour) and scores predictions without
revealing that material to the agent under test.

> Classification: `controlled_seeded_benchmark`. Applications and labels share an author with
> the evaluation; it measures the named fixtures only and is not an independent sample.

## Layout

```text
apps/                    Healthy sources of the benchmark applications
  web-lendlog/           SPA served in Chromium
  api-workshop-billing/  Express billing API
evaluator/               Evaluator-only material (never given to the agent)
  labels/                Ground-truth defect labels per application
  injection/             Anchored source edits that inject each defect
  oracle/                Differential evaluator oracles (probe each variant)
  spec/                  Reference specification for each application
dataset.json             Case metadata, evaluation rules and the frozen input digests
harness/                 TypeScript harness, tests and helper scripts
```

## How variants work

`harness/variants.ts` builds a variant from the healthy sources by applying the zero, one or
more anchored edits in `evaluator/injection/<app>.json` (`healthy`, `defective`,
`only-<defectId>`). Each anchor must occur exactly once in the healthy source, and the resulting
variant digest is computed from all file contents plus the set of injected defect ids. Because
a defect's identity is its edit, a build can be reproduced and checked.

`dataset.json` stores the frozen case definitions, evaluation rules and `frozenInputs`:
SHA-256 digests of every application file and evaluator file, plus the digest of every
buildable variant. `verifyDataset()` compares the manifest with what is on disk and returns a
list of problems (empty means the inputs are exactly the frozen ones). `datasetDigest()`
identifies the exact inputs used for a trial.

## Freeze rules

- `frozenAt` is set once before any evaluation. `freezeDataset()` refuses to freeze again.
- `refreezeDataset()` is for legitimate pre-result corrections only. It appends a
  `refreezes` entry with the previous time, new time, reason and changed inputs, so any attempt
  to fit labels to a result is visible.
- Never change labels, injections, oracles, specifications or application sources to improve a
  score. The harness tests in `pnpm check` prove the freeze and the oracle invariants:

```bash
pnpm vitest run eval/defect-benchmark/harness/dataset.test.ts \
  eval/defect-benchmark/harness/oracle.api.test.ts \
  eval/defect-benchmark/harness/oracle.web.smoke.test.ts
```

`dataset.test.ts` checks manifest metadata, `verifyDataset()`, deterministic variant rebuilds,
one-anchored-edit defects and isolation. `oracle.api.test.ts` checks that each injected API
defect changes exactly its own probe and nothing else; `oracle.web.smoke.test.ts` does the same
for the web application in Chromium.

## Isolation

The agent under test may only receive a built variant of an application. Evaluator material
must stay out of reach:

- No evaluator folder (`evaluator`, `labels`, `injection`, `oracle`) may exist inside an
  application or a built variant.
- Application files must not mention evaluation terms (`injected`, `injection`, `ground truth`,
  `defect id`, `evaluator`, `benchmark`) or any defect identifier.
- Production source under `packages/*/src` and `apps/*/src` must not reference
  `eval/defect-benchmark`.

`isolationViolations()` in `harness/isolation.ts` enforces these rules before every trial and
in the deterministic test suite.

## Running trials

Use a disposable checkout or accept that trials write runtime evidence under
`.runs/defect-benchmark/` (git-ignored). Node 22+ and Playwright Chromium are required for web
trials; API trials need loopback only.

```bash
# One CLI trial of each case (case ids: web-lendlog-defective, web-lendlog-healthy,
# api-workshop-billing-defective, api-workshop-billing-healthy)
node --liftoff-only --import tsx eval/defect-benchmark/harness/run-trial.ts web-lendlog-defective 1
node --liftoff-only --import tsx eval/defect-benchmark/harness/run-trial.ts api-workshop-billing-defective 1
node --liftoff-only --import tsx eval/defect-benchmark/harness/run-trial.ts api-workshop-billing-healthy 1
node --liftoff-only --import tsx eval/defect-benchmark/harness/run-trial.ts web-lendlog-healthy 1

# Run a trial batch (uses isolated network namespaces on Linux)
eval/defect-benchmark/harness/run-batch.sh 1

# Run the exported regressions against the defective (RED) and healthy (GREEN) variants
node --liftoff-only --import tsx eval/defect-benchmark/harness/red-green.ts web-lendlog-defective 1 --label qualification
node --liftoff-only --import tsx eval/defect-benchmark/harness/red-green.ts api-workshop-billing-defective 1 --label qualification

# Score stored trials
node --liftoff-only --import tsx eval/defect-benchmark/harness/score.ts --label qualification
```

Trial output is written under `.runs/defect-benchmark/trials/<case>--t<trial>--<entry>/`; scores
and RED/GREEN records under `.runs/defect-benchmark/scores/` and
`.runs/defect-benchmark/red-green/`. Scores include the dataset digest so results from
different freezes cannot be mixed silently. `harness/reportIntegrity.py` checks stored report
artifacts against their manifests.

## Evaluation rules

`dataset.json` defines the evaluation rules (`evaluationRules`): a prediction matches a label
by the matching rule recorded there, healthy controls require zero predictions, and scores are
reported as counts plus precision/recall/F1. Read the manifest before interpreting results.
