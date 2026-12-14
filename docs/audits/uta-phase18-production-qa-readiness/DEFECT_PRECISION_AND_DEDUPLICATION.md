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
