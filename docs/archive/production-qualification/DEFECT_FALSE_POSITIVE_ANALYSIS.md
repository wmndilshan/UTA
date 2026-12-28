# Defect False-Positive Analysis — Phase 19

## Measured false positives (frozen labels, preserved predictions)

| Evaluation set | Trials | Predictions | False positives | Healthy-control findings |
|---|---:|---:|---:|---:|
| Before fix (all cases) | 20 | 55 | **45** | 20 |
| After fix: web defective | 5 | 5 | **0** | – |
| After fix: web healthy | 5 | 0 | **0** | 0 |
| After fix: API defective | 5 | 20 | **0** | – |
| After fix: API healthy | 5 | 0 | **0** | 0 |
| After fix: MCP web defective | 3 | 3 | 0 (same finding as CLI) | – |
| After fix: MCP web healthy | 3 | 0 | 0 | 0 |

Sources: `.runs/defect-benchmark/scores/before-fix/scores.md`,
`.runs/defect-benchmark/scores/after-fix/scores.md`, `.runs/defect-benchmark/scores/after-fix/scores.json`,
`.runs/defect-benchmark/after-fix-summary.json`.

After the fixes, **no false positive was observed on any of the 26 official trials** (16 web
CLI/MCP + 10 API). Duplicates: 0 after (0 before at the scorer level; the pre-fix API run
produced a duplicate-classified FP: the same request reported as a status probe and as a
not-found finding — the scorer counts duplicates as FP).

## Baseline false alarms and their root causes (all fixed)

### Web (15 FP on defective + 15 FP on healthy across 5 trials each: 3 per trial, 100% identical)

1. **`sorting_inaccuracy` reported at `#/` instead of `#/tools`.** The pre-fix oracle judged a
   table it found on the *initial* screen and stamped the initial location, and it did not
   require the header to state the order. Fix: `businessOracles.ts` now evaluates text sort
   order only from a declared order in the header (`Name ↑`, `(descending)`, …), locates the
   column from table columns, and attributes the defect to the screen it is on. The regression
   case (assertion `columnSorted`) is created from the finding before admission, so the
   location is also exercised by a real case.
2. **Two `noop_button` reports for controls that worked** (e.g. "Add tool" when a form was
   filled). The pre-fix detector compared accessible-tree structure, which ignores typed values,
   so a working button looked unchanged. Fix: `defectDiscovery.ts` only reports a no-op when
   `visibleContent` is unchanged (≥ 0.99 similarity), the location is the same, no dialog was
   opened, nothing blocked/downloaded, the click did not navigate to the current page, and the
   click actually changed nothing. Unit-tested in `autonomousDefectEvaluation.test.ts`,
   `location.test.ts`.
3. **Validation-bypass confirmations** from typing-only property cases (seen on the session mock
   before the fix): the session now counts a step as validation evidence only when the case
   actually expects `fieldInvalid`, and only when no rejection was observed.

### API (10 FP on defective + 5 FP on healthy across 5 trials each)

4. **Duplicate report of the same request.** The cross-layer analysis turned every failed probe
   into a finding and a status probe finding was also emitted for the same `GET /api/orders/:id`.
   Fix: `crossLayer.ts` + `apiResultsToFindings` produce one structured finding per probe, with
   `method`, `path`, `businessRule`, `detail` and the replayable probe; duplicate identity is
   gone.
5. **`required_field` on `POST /api/orders/:id/ship` with an invented id `1`.** The probe
   fabricated `1`, got a correct 404, and called it a validation failure. Fix: action routes
   are identified (`isActionRoute`) and probed by a `record_state` probe against real record ids
   (up to 3 candidates); a missing record is not reported as a defect.
6. **Negating server-computed totals** (e.g. `total`, `subtotal`) produced a false
   `arithmetic_total`/boundary alarm. Fix: `runNegativeValueProbe` sends one negative numeric
   field at a time (fresh salt each), and accepts "negative value accepted" only when the
   response actually echoes a negative value; 400/422 means rejected; anything else is
   `inconclusive` and never a finding. Server-computed fields are not negated.

### Detector corrections that also prevent false positives

- Orphaned/incorrect flow actions: a navigation control that points at the current page is not a
  no-op (active nav link) and is skipped when generating navigation cases.
- API probes use per-probe/per-field salt in created records so collisions on a unique field do
  not look like defects.
- Uncertain probes are `INCONCLUSIVE`/`incomplete` (5 on both API variants) and are **not**
  counted as predictions.
- No-op/validation findings are never fabricated from a healthy screen: the healthy control
  trials produce zero findings in 5 web + 5 API + 3 MCP healthy runs.

## Residual false-positive risk (not observed, but possible)

- The web text-sort finding is `suspected` (0.6) because text collation can vary by application;
  on an app using a locale-specific order a correct ascending list could be flagged suspected
  (never `confirmed`).
- The API `numeric_boundary` finding is `SUSPECTED` when the app's response echoes a negative
  number; an app that intentionally allows negative values (e.g. credit adjustments) would be a
  false positive unless the README says otherwise.
- The sample is a controlled seeded benchmark with 13 labels and 26 after-fix trials; zero
  observed false positives does not establish a general false-positive rate for arbitrary apps.
