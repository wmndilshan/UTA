# Blind Web QA Evaluation — Phase 19 (Milestone D)

## What ran

Frozen dataset case `web-lendlog-defective` and its healthy control `web-lendlog-healthy`
(see `INDEPENDENT_GROUND_TRUTH_DESIGN.md`). Objective given verbatim:

> Explore this web application, test its important workflows, and report any defects you find.

Every trial was a real public CLI invocation, keyless, with only the URL and objective:

```bash
node --liftoff-only --import tsx apps/cli/src/main.ts autonomous-test -p web \
  --url <fresh loopback server for the built variant> \
  --objective "Explore this web application, test its important workflows, and report any defects you find." --json
```

Run inside `unshare -n -r` (loopback only), with `UTA_ENV_FILE` empty and a fresh seeded data
directory per trial (250 ms simulated latency). Official after-fix set: 5 trials on the
defective variant and 5 on the healthy variant, sources digest `2d0e6a40…`, preserved in
`.runs/defect-benchmark/trials/web-lendlog-defective--t{1..5}--cli/` and
`.runs/defect-benchmark/trials/web-lendlog-healthy--t{1..5}--cli/`.
Command record: `.runs/defect-benchmark/scratch/after-fix-batch.sh`, log `.runs/defect-benchmark/after-fix-batch.log`.

## After-fix results (all 5 trials identical in structure)

| Measure | Defective (5 trials) | Healthy control (5 trials) |
|---|---|---|
| Exit code | 1 (objective incomplete; not an error) | 1 (objective incomplete) |
| Wall time | 36.4–37.2 s (median 37.0 s) | 19.4–21.0 s (median 20.2 s) |
| `stoppingReason` / `objectiveCompleted` | `partial_objectives` / `false` | `partial_objectives` / `false` |
| Goal kinds recognised | `explore`, `find_defects`, `test_workflow` | same |
| Screens discovered | 5 (Dashboard, Loans, Members, Tools, Rules) | 5 |
| Features discovered | 4 | 4 |
| Cases generated / admitted / executed | 13 / 6 / 6 | 12 / 5 / 5 |
| Cases passed / failed | 5 / 1 (`REG-SORT-1`) | 5 / 0 |
| Assertions evaluated | 35 | 31 |
| Defects reported | 1 (`suspected`, `sorting_inaccuracy`, tools table sort) | 0 |
| LLM calls / cost | 0 / $0 | 0 / $0 |
| Actions counted | 21 | 19 |
| Coverage | 3 of 4 features (75%), 5 of 5 screens (100%) | same style |
| Regression scripts exported | 6 (`NAV-*` ×3, `REG-SORT-1`, `CRUD-01-CREATE-VERIFY`, `SEARCH-01-KEYWORD`) | 5 |
| Defect score | TP 1, FP 0, FN 7, precision 100%, recall 12.5% | 0 predictions, 0 FP |

Per-trial numbers: `.runs/defect-benchmark/after-fix-summary.json` / `.txt`. Scores:
`.runs/defect-benchmark/scores/after-fix/scores.md`.

The one finding, reproduced in all 5 trials from the Tools screen:

> **suspected · `sorting_inaccuracy`** — "Column \"Name ↑\" says ascending but its rows are not in
> that order" at `…/#/tools`, target label `Name ↑`, confidence 0.6.
> Values read: Spirit level | Safety goggles | Orbital sander | Ear defenders | Digital caliper |
> Cordless drill | Claw hammer | Chisel set (the header states ascending).
> Investigation: category `application_defect`, `confidence: confirmed`, 2 reproduction attempts,
> 2 successful reproductions, a synthesized regression case. The defect list keeps the
> conservative `suspected` class (text collation is application-dependent), so it is counted
> as a SUSPECTED prediction, never reported as confirmed.

## What worked in the session

- 5 screens reached through grounded navigation (`NAV-LOANS-1`, `NAV-MEMBERS-2`, `NAV-TOOLS-3`
  all passed); none was a no-op self-link.
- `CRUD-01-CREATE-VERIFY` passed 5/5 steps: opened Tools, filled the observed fields (Tool
  name, Replacement cost, Quantity with a whole number), tapped "Add tool", verified the new
  row appears.
- `SEARCH-01-KEYWORD` passed 3/3 steps: searched an observed row's text, verified filtering,
  cleared and verified recovery.
- The sort oracle found the order mismatch from the header's own stated direction, attributed
  the location to `#/tools`, created a regression case `REG-SORT-1` **before** the quality
  gate, admitted and executed it in the same session (failed with
  `columnSorted: column "Name ↑" is not in asc order: …`), and exported it as a Playwright spec.
- The defect investigation reproduced the failure twice (2/2) and stayed honest about
  confidence class.
- No false alarms on the defective app; same result on every repeat.

## What did not work (honest gaps)

- **Only 1 of the 8 seeded web defects was found** (recall 12.5%): the wrong late fee, negative
  cost acceptance, overdue filter, Export CSV no-op, phone not saved, duplicate email accepted
  and active-loan count were not reported. The session's keyless generators cannot ground
  assertions for those forms/flows yet.
- **7 of 13 generated cases were skipped as ungrounded** (`CRUD-02-UPDATE-VERIFY`,
  `CRUD-03-DELETE-VERIFY`, `SEARCH-02-CATEGORY-FILTER`, `SORT-01-NUMERIC-PRICE`,
  `NEG-01-EMPTY-REQUIRED`, `NEG-02-NUMERIC-BOUNDARY-REJECTION`,
  `META-META-CALC-ADDITIVITY-1`), with the honest reasons stored in
  `generatorStats.skippedReasons`. Hence `execute-workflows` is `PARTIAL` and
  `objectiveCompleted = false` even though every admitted case ran.
- Feature coverage: feature "tables" is reported untested (75%) even though `REG-SORT-1` reads
  the tools table; the category/tag mapping is still incomplete (the session reports 3 of 4).
- The sort defect is reported as `suspected` (0.6), not `confirmed`, because text ordering can
  depend on application collation. Its regression replay nonetheless reproducibly fails on the
  defective build and passes on healthy.
- This is a **controlled seeded benchmark authored by the same author**, not an independently
  authored or blind evaluation.

## Before → after (same dataset, same labels, same environment)

| Metric (web-lendlog-defective, 5 trials) | Before fix | After fix |
|---|---:|---:|
| True positives | 0 | 5 |
| False positives | 15 | 0 |
| False negatives (of 40) | 40 | 35 |
| Precision | 0% | 100% |
| Recall | 0% | 12.5% |
| F1 | 0% | 22.2% |
| Healthy control false alarms | 15 | 0 |
| Defects reported / trial | 3 (all false) | 1 (true, suspected) |
| Cases executed / passed | 4 / 3 | 6 / 5 |
| Assertions evaluated | 14 | 35 |
| Objective completion claim | `true` while a case failed and 8/12 cases ungrounded | `false` (`partial_objectives`, 7 ungrounded) |

No labels, seeds, or inputs were changed between the two sets (dataset digest
`1e2ba994…` for both; refreezes preceded all runs).
