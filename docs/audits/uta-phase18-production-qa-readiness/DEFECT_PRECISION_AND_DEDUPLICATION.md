# Defect Precision and Deduplication (Phase 18)

## Problem (Phase 17)

Ten confirmed defect reports were attributed to a fixture with a small set of seeded issues — high duplicate-report risk.

## Implementation

- `defectFingerprint(defect)` groups by kind + location + normalized title/description.
- `incorrect_calculation` collapses aggressively per location.
- `dedupeDiscoveredDefects` preserves all observations under each unique identity.
- Session report exposes `uniqueDefects` + `defectDedup.{totalObservations,uniqueCount,duplicateRate}`.
- `confirmedDefects` / `defects` in the report are unique primaries (with observation counts in titles when >1).

## Measured

| Run | Observations | Unique | Duplicate rate |
|---|---:|---:|---:|
| Web autonomous | 3 | 2 | 0.333 |
| Android ScreenBridge (adb) | 10 | 4 | 0.600 |
| Unit (synthetic arithmetic×3 + noop) | 4 | 2 | 0.500 |

## Confidence classes

`CONFIRMED` | `SUSPECTED` | `INCONCLUSIVE` | `AGENT_FAILURE` | `ENVIRONMENT_FAILURE` — derived in `confidenceClassOf`.

## Remaining limits

- Duplicate noop_button groups can still appear as separate fingerprints when titles/locations differ.
- No independently labeled holdout precision/recall table yet in this phase slice.

## Scoring-path audit (2026-12-22)

An audit of the benchmark scorers found that precision/recall/F1 were computed on a faulty path in three places. All three were in the **default gate** at `HEAD` (`6177e22`) as blocks of `.smoke.test.ts` files, so every `pnpm check` attempted them. Each can be re-read from history:

```
git show HEAD:packages/adapter-web/test/autonomousBenchmark.smoke.test.ts        # Milestone K, line 377
git show HEAD:packages/adapter-web/test/phase9GeneralizationBenchmark.smoke.test.ts # Milestone L, line 487
git show HEAD:packages/adapter-web/test/phase8RealWorldBenchmark.smoke.test.ts     # Milestone J, line 459
```

- **Phase 7 Milestone K** (first committed in `8539fb0`): `falsePositives` was declared and never incremented, so precision was `TP / max(1, TP)` — 100% whenever anything matched. Matching ran over the *seeded* defects with `discovered.find(...)` and never consumed the match, so two seeds of the same kind could both be credited to one single finding (TP could exceed the number of distinct findings). Extra findings, duplicates, and findings on unlisted apps were never examined.
- **Phase 9 Milestone L** (first committed in `8539fb0`): findings were matched to ground truth **by count** — `truePositives += min(discovered.length, seededForApp)` — so any finding counted as a true positive whatever defect it described. Precision and recall defaulted to `100` when the denominators were zero, so a run that found nothing and was labeled with nothing scored 100%.
- **Phase 8 Milestone J**: printed a "confusion matrix" with precision/recall/F1 = 100% where false positives were structurally zero and ground truth was a hardcoded count (`totalSeeded = 11`).

Ground truth for the first two (`fixtures/ground_truth_defects.json`, `fixtures/phase9_ground_truth_defects.json`) was never committed and is not gitignored, and neither file exists in this checkout. In a checkout without them, K and L threw `ENOENT` inside the test and never printed a matrix. Phase 8 J is self-contained and is the one faulty scorer known to have run to completion; its output was console-only.

The same input through the original Milestone K loop and the corrected scorer (kept as a regression test in `defectScorer.test.ts`) — three labels (`noop_button` twice, `validation_bypass`), two findings (one real `noop_button`, one invented):

| Scorer | TP | FP | FN | Precision | Recall |
|---|---:|---:|---:|---:|---:|
| Original Milestone K | 2 | 0 | 1 | 100.0% | 66.7% |
| Corrected | 1 | 1 | 2 | 50.0% | 33.3% |

The original reports 100% precision for a run in which half the findings were fabricated.

**Historical-claims outcome:** no tracked or untracked report, evidence file, or commit message quotes a precision/recall/F1 figure from these scorers (checked all of `docs/`, including `docs/audits/*/evidence/`, untracked files, and `git log --all`). The Phase 18 docs' precision statements are explicit non-claims. Metrics from these paths produced outside this repository (terminal logs, external notes) are unverified until recomputed from the original prediction evidence against independent labels. The only other scorer in the repository, `packages/control-plane/test/defectBenchmark.test.ts`, derives every detection from an executed run and genuinely counts false positives; it is scenario-level and is not on the faulty path.

**Affected — treat as historical/unverified until recomputed:** every precision/recall/F1 figure attributed to Phase 7 Milestone K, Phase 8 Milestone J, or Phase 9 Milestone L. None is recorded in this repository.

**Fixes applied:**

- `packages/adapter-web/test/defectScorer.ts` — shared defect-level scorer. A true positive is a finding paired one-to-one with a ground-truth defect (a maximum matching, so the count depends on neither listing order; one finding can no longer credit two labels). Every other finding is a false positive, itemized as a duplicate report, an unmatched prediction, or a healthy-control finding; an unpaired ground-truth defect is a false negative. Findings on apps the ground truth does not label are counted separately and withhold precision and F1. Scores are computed only when the evaluation data supports them and render as `n/a` with the reason otherwise — never as 100%. Ground truth that is missing, malformed, or of an unexpected shape is an error, not a silent miss. Unit-tested in `defectScorer.test.ts` (default gate).
- `packages/adapter-web/test/groundTruthIsolation.test.ts` (default gate) — no production module refers to ground truth; discovery helpers neither name nor load the labels; each benchmark reads its labels only after every discovery has finished.
- Milestones K and L are now standalone opt-in benchmarks (`phase7GroundTruth.benchmark.test.ts`, `phase9GroundTruth.benchmark.test.ts`, run by `pnpm test:benchmark` only) that score through the shared scorer and fail loudly on a ground-truth file of an unexpected shape.
- Phase 8 Milestone J no longer prints a confusion matrix: it keeps the count-level assertion (11 findings) and states that no defect-level ground truth exists, so precision/recall are not computed.

