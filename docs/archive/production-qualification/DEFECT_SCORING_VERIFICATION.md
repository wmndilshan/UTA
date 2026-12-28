# Defect Scoring Verification — Phase 19 (Milestone C)

## The scorer is preserved and is the only scoring implementation

- `packages/adapter-web/test/defectScorer.ts` is the shared scorer named by the Phase 19
  directive. It is preserved in place and `eval/defect-benchmark/harness/score.ts` imports it directly
  (`scoreDefectDetection`, `formatPredictionReports`, `formatPercent`). There is no second
  scoring implementation in this phase.
- `packages/adapter-web/test/groundTruthIsolation.test.ts` is preserved and green (4 tests):
  production sources do not refer to ground truth, discovery/exploration never name or load
  labels, benchmarks read labels only after discovery has finished.
- Historical precision/recall/F1 claims from the defective Phase 7 K / Phase 8 J / Phase 9 L
  scoring paths are **not** reused anywhere in this phase. Two of the scorer's own regression
  tests keep those old behaviours from returning ("the Milestone K scorer this replaces",
  "no longer reports 100% precision for a run in which half the findings are fabricated").

## What the scorer computes

The rules are frozen in `eval/defect-benchmark/dataset.json` → `evaluationRules`:

- **Predictions**: each web `defects[]` entry is one prediction; each API
  `apiTesting.findings[]` entry with confidence `CONFIRMED` or `SUSPECTED` is one prediction
  (`INCONCLUSIVE` findings are counted as unverified, not predictions). UTA's confidence class
  is recorded and never used to rescue a false positive.
- **Identity = class + location**:
  - class equals the label's `kind` or one of its `aliases`, or the scorer's lenient rule
    applies (`filter_inaccuracy` may stand for a label whose class contains `inaccuracy`);
  - location: web `evidence.location` matches the label's `urlPattern`, and when `anyOfText` is
    given the target label/action/title/description/context mentions one of those terms; API
    request line equals `route` after id-shaped segments (digits or prefix+digits, e.g. `p1`,
    `o999999`) are read as `:id`;
  - pairing is one-to-one by maximum matching.
- **False positives**: duplicates (a repeated report), wrong-location findings, findings on the
  healthy control, and findings on unlabeled applications are all accounted for; a wrong
  location is listed under `rejected` with its reason.
- **Description similarity** never changes identity; each TP is annotated `full` / `partial` /
  `none`.
- **Withheld metrics**: precision/recall/F1 are `null` (`n/a`) whenever the data cannot support
  them; unavailable scoring is never printed as 100%.
- **Missing/malformed labels**: scoring without ground truth fails; an unmatched label is an
  error, not a silent miss.

## Milestone C edge-case verification (all 12 required cases)

`packages/adapter-web/test/defectScorer.test.ts` — **36 tests**, green in the final deterministic
gate (`pnpm check`, record: `.runs/defect-benchmark/baseline/check-after.log` line 156). The
`Milestone C edge cases (identity = class + location)` block covers every required case:

| # | Required edge case | Test |
|---:|---|---|
| 1 | No predictions + known defects | `1. no predictions on known defects: FN = all, recall 0, precision withheld` |
| 2 | One correct detection | `2. one correct detection (class and location): TP 1` |
| 3 | One fabricated finding | `3. one fabricated finding: FP, itemized with its reason` |
| 4 | Duplicate detection | `4. duplicate detection: counted as duplicate AND false positive` |
| 5 | Multiple same-kind defects | `5. two same-kind defects, two same-kind findings: maximum matching pairs both` |
| 6 | Correct finding with wrong location | `6. right kind at the wrong location: false positive, listed as rejected with the reason` and `6b. right kind with no location at all: not a true positive either` |
| 7 | Partially matching description | `7. correct detection with a partial description: still a TP, annotated partial` |
| 8 | Healthy app with no findings | `8. healthy control with no findings: FP 0` |
| 9 | Healthy app with invented findings | `9. healthy control with invented findings: every one a false positive` |
| 10 | Missing labels | `10. missing labels: findings on unlabeled apps are unscored and precision is withheld` |
| 11 | Malformed labels | `11. malformed labels: an error, never a silent miss` |
| 12 | No evaluated opportunities | `12. no evaluated opportunities: totals zero, scores n/a` |

Additional verified properties: API id normalization (`GET /api/orders/999999` matches
`GET /api/orders/:id`), aliases and the lenient class rule, apps kept isolated (a finding never
matches another app's label), order-independent maximum matching, `n/a` rendering (never 100%),
and a hand-checked example (TP 1, FP 2 = 1 duplicate + 1 wrong location, FN 1 → precision 33.3%,
recall 50%).

## Verification of the harness adapter (`score.ts`)

- Reads predictions only from preserved trial report files; never from a typed summary.
- Web predictions come from `report.defects[]` as recorded; API predictions from
  `report.apiTesting.findings[]` with `finding.method/path/businessRule` when structured, and
  from the summary line when not (legacy).
- Scores each trial as its own application instance so repeats across trials are not merged.
- Selects trials strictly: `--label before-fix` → `.runs/defect-benchmark/trials-before-fix/`,
  `--label after-fix` → `.runs/defect-benchmark/trials/`, and only `--cli` trials (MCP consistency runs
  are never pooled into accuracy).
- `--label before-fix` on the preserved baseline reproduced the historical pre-fix numbers
  identically after the directory move (`scores.original.{json,md}` kept alongside).

## Where the evidence lives

- Scorer and tests: `packages/adapter-web/test/defectScorer.ts`, `defectScorer.test.ts`,
  `groundTruthIsolation.test.ts`
- Rules: `eval/defect-benchmark/dataset.json` (`evaluationRules`)
- Adapter: `eval/defect-benchmark/harness/score.ts`
- Score outputs: `.runs/defect-benchmark/scores/before-fix/` and `.runs/defect-benchmark/scores/after-fix/`
  (human-readable `scores.md` + machine-readable `scores.json`)
- Gate record: `.runs/defect-benchmark/baseline/check-after.log`
