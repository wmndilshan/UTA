# Autonomous collection testing

How to run, extend and debug autonomous discovery and verification of records inside tables,
card lists and mobile lists.

## Running

```bash
# Web: point at an isolated local application, read-only
pnpm uta autonomous-test -p web \
  --url http://127.0.0.1:3002 \
  --objective "Explore the admin dashboard. Discover offers, merchants, banners and review records. Open identifiable records and verify their details. Test available read-only search and filtering workflows." \
  --max-actions 1200 --max-cases 50 --max-time 600000

# Android: a connected device (no emulator is started for you)
pnpm uta autonomous-test -p android \
  --serial <adb serial> --package <application id> \
  --objective "Explore the application, identify available offer collections, open offers, verify their details, and test available read-only filters and navigation." \
  --max-actions 400 --max-cases 22 --max-time 540000
```

Artifacts land under `.runs/<timestamp>_autonomous/` (override with `UTA_RUNS_DIR`):

- `autonomous-report.json` — full session report: subgoals, `collectionProgress`, per-case
  reports, `defects`, `investigations`.
- `session/verified-records.csv` — one row per record whose detail was verified, with the
  collection, how many listing values were asserted, and the evidence.
- `session/reports/index.html` + `session/reports/cases/<caseKey>/` — per-case report, HTML and
  JUnit, written as each case finishes.
- `session/autonomous-checkpoint.json` — pending cases, completed keys and
  `collectionRecords` (records verified so far). Resume with `--resume-from <file-or-dir>`.

The CLI exits non-zero when the objective is not complete; read `stoppingReason` and the
incomplete subgoals in the report to see why. A collection can be `COMPLETED` (target met)
while `verify-fields` is `PARTIAL` because some destinations repeat no listing value — that is
reported as such, not hidden.

## Objective phrasing

`parseObjective` (in `packages/control-plane/src/autonomy/goals.ts`) decides the behaviour:

- A **collection objective** names records and what to do with them: a count
  (`first 20 offers`), a verb done to records (`inspect`, `collect`, `verify … records`), a
  `collection of …`, `detail pages`, `generate a csv`, or `open … verify their details`.
  Collection objectives without a count default to a target of 20.
- A **read-only objective** contains `read-only`, `non-mutating`, `without modifying`, or
  `no changes`. Write-oriented generators (workflow/CRUD/negative forms, advanced, business
  probes) do not run, and exploration taps no unknown controls. Use this whenever the target
  must not be changed; pair it with the absence of `--allow-destructive`.
  Planning exclusion is not the safety boundary: the session wraps the driver so every
  action is checked again at execution time. `uta run --read-only` and gateway `run_case`
  with `readOnly: true` apply the same guard to a stored case.
- A **collection-only** objective (records, no `explore`/`test … workflow` wording) skips
  unrelated suites entirely.

Words in the objective are also used to order navigation discovery: entries whose label names
something the objective talks about are visited first.

## What happens, step by step

1. **Discover screens** (`packages/control-plane/src/autonomy/multiScreenDiscovery.ts`):
   multi-screen discovery taps navigation entries (links, tabs, navigation buttons recognised
   structurally, not action verbs, not overflow menus, not a screen's record controls), records
   the route each screen was reached by and the screen each hop was read on, scrolls a screen
   with no collection but a scrollable list (bounded), waits (bounded) while a screen shows a
   loading message, and keeps every observation as a visit.
2. **Read collections** (`collectionInventory.ts`): `discoverCollections` runs on every visited
   screen; each collection is keyed by `location|route|kind:name:index`. Windowed lists are
   enumerated by `enumerateCollection` before probes are prepared, so later cases see distinct
   records rather than the first visible window. `prepareProbes` makes one identity-only case
   per collection with a readable way in (keys end `-PROBE`).
3. **Run probes first** then release the rest: when a probe passes, `startCollectionRun`
   learns which listing values the probe's own detail repeats (`learnDetailContract`) and
   queues field-asserting record cases, a search case when exactly one search field was
   observed and resolves uniquely, and a multi-record chain when every chained title is
   unambiguous. After Back the next title is re-found by scroll-hunt when the list shows
   only a window.
   The target is spread round-robin over collections (`allocateRecords`).
4. **Run cases** (`autonomousSession.ts`): all generated cases go through the normal quality
   gate (`admitGeneratedCases` with `groundingFor`), scheduler and runner. A collection case is
   grounded on its listing and on the screens its navigation steps were read from. Cases
   released by a probe are admitted and spliced into the live queue behind the remaining probes.
5. **Account** (`collectionVerification.ts` + session): every record gets a status and, if it
   failed, a taxonomy code; verified records go to the CSV and the checkpoint; subgoals
   (`discover-listing`, `identify-records`, `inspect-details`, `verify-fields`, `export-csv`,
   `report-completion`) reflect exactly what was checked.

## Statuses you will see

| Status | Meaning |
| --- | --- |
| `detail_verified` | Detail reached from the listing, record name asserted there (outside any listing and page chrome), and — when the probe showed such values — listing values asserted on the detail. |
| `listing_only` | Identifiable record with no read-only way in (only Edit/Delete and the like). |
| `ambiguous` | Two records share their title (or show identical text) and nothing tells them apart: `AMBIGUOUS_TARGET`, never guessed. |
| `not_selected` | Left for later: `BUDGET_EXHAUSTED`, or the collection's probe could not prove the way in (`TARGET_NOT_FOUND`, `NAVIGATION_FAILURE`, …). |
| `failed` | Detail reached but a check failed: `DETAIL_MISMATCH` / `ASSERTION_FAILURE` with `possibleApplicationDefect: true`, or `NAVIGATION_FAILURE` / `TARGET_NOT_FOUND` / `DRIVER_FAILURE` without it. |

`possibleApplicationDefect` is set only on a real contradiction between a record's own listing
and its own detail. Agent limitations are not defects, are not investigated as defects, and do
not feed business oracles. A name that left the screen because the detail was scrolled is an
observation limit, not `DETAIL_MISMATCH`.

A live relative-time badge (`2 days left`, `1 min ago`, `දින 2ක් ඉතිරියි`) may be repeated on the
detail and still stays off the hard assertion list. The rest of that collection is still opened
and identity-checked. A destination that repeats no listing value at all stays name-only.

A supported contradiction then becomes a collection candidate (`collectionProgress.defectCandidates`).
The session re-observes the same record, reopens it, and compares the same listing value.
Admission into `defects` requires hard field evidence and a fresh reproduction. On the physical
Android retest, `Maradana` was asserted only after the detail scroll collected that later viewport. Candidates that
stay inconclusive, or that fail because the agent or the driver could not reobserve the record,
remain in the candidate list and are not counted as product defects. The same collection,
record and listing value share one fingerprint across the probe, the follow-up, a later window
and a resume.

A Web investigation writes `regressions/REG-<case>.spec.ts`. Replay that file unchanged with
`AUT_BASE_URL` set to the target. A startup or network failure is not a RED result.

## Fixtures and tests

- `fixtures/web/collections-app.html` — generic console with no test ids: a tabbed SPA with a
  searchable, sortable, paginated table (`Load more` counts as paging, not a record); cards
  with a nested `Save` button; draft cards sharing a title with only Edit/Delete (ambiguous /
  listing-only); a windowed `Activity feed` (6 of 30 rendered); Unicode titles; browser
  history so Back returns from a detail.
- `packages/adapter-web/test/collectionGrounding.smoke.test.ts` — real Chromium through the
  whole session against that fixture.
- `packages/adapter-android/test/flutterGrounding.test.ts` + `fixtures/android/flutter-offers-dump.txt`,
  `flutter-offer-detail-dump.txt` — Flutter semantics trees with Sinhala labels, merged card
  labels, a nested save button, lazy list, multi-line tab names; includes tests for the
  hierarchy retry/fallback (`readUiHierarchy`).
- `packages/control-plane/test/collectionSession.test.ts` — fake driver end-to-end: probe →
  learn → verify, ambiguity reported, navigation failure blamed on the agent (no defect),
  budget stop + resume without repeating verified records, listing/detail contradiction
  reported as a possible application defect.
- `packages/control-plane/test/collectionVerification.test.ts` — contract learning (action
  caption vs. labelled badge; whole-word matching), optional unlabelled badges, and target
  allocation.
- `packages/control-plane/test/collectionEnumeration.test.ts` — recycled windows, identity
  deduplication and bounded scrolling.
- `packages/control-plane/test/readOnlyGuard.test.ts` — execution-time refusal of Save, Delete,
  Favorite and unknown actions, including a generated case that asks to Save.
- `fixtures/web/collection-reliability.html` and
  `packages/adapter-web/test/collectionReliability.smoke.test.ts` — controlled seeded variants:
  mixed optional fields, a genuine listing/detail contradiction, ambiguous twins, and a
  windowed feed. These are authored controls, not a blind benchmark.
- `fixtures/web/ticket-desk.html` and `packages/adapter-web/test/ticketDesk.smoke.test.ts` —
  a separately authored table holdout with labelled Owner/Priority, an optional SLA, a drawer
  detail and a title-button way in. Evaluator labels live in `ticketDesk.labels.ts` and are not
  imported by production code. The healthy desk must report no product defect; the defective
  desk must admit the owner contradiction and replay one exported script RED then GREEN.
- `packages/control-plane/test/collectionDefects.test.ts` — candidate admission, positional
  hypotheses, attribution and fingerprint deduplication.
- `packages/core/test/collections.test.ts`, `semantics.test.ts` — identity precedence,
  ambiguity, record queries resolving after re-render, detail checks ignoring page chrome, state
  rows (loading/empty notices).

Run the fast suites with `pnpm vitest run packages/core/test packages/control-plane/test/collection*.test.ts
packages/testgen/test/collectionCaseGenerator.test.ts packages/adapter-android/test/flutterGrounding.test.ts`
and the browser smoke test with `pnpm vitest run packages/adapter-web/test/collectionGrounding.smoke.test.ts`.
`pnpm check` runs everything deterministic (including smoke tests) offline.

Also run `pnpm vitest run packages/adapter-web/test/collectionReliability.smoke.test.ts` for
the seeded healthy, defective, ambiguous and virtualized controls, and
`pnpm vitest run packages/adapter-web/test/ticketDesk.smoke.test.ts` for the table holdout.

## Debugging

- **A listing value is missing from a detail that is only partly on screen.** Detail verification scrolls the detail, bounded, and keeps every viewport. The record name may leave the screen while a lower value is read; the check uses the union, then returns to the top. A value absent from every viewport can become a candidate.
- **`TARGET_NOT_FOUND` on a list you know shows the record.** The step's target is resolved
  on the current observation; the runner's scroll-hunt scrolls down (bounded) looking for the
  record's label. The hunt continues while any quoted label is missing: a collection heading
  that is already on screen is not the record. A recycled list that needs more scrolling than
  the hunt allows is an agent limitation, not a defect; the session API's
  `budgets.maxRecoveryAttempts` raises the hunt budget for a long deterministic list.
- **A numbered title opened the wrong neighbour.** `hasText` keeps neighbouring values apart.
  `Activity item 1` next to `1 min ago` is not `Activity item 11`.
- **`NAVIGATION_FAILURE` — "the screen after opening the record is still the listing".** The
  tap landed but nothing changed; usually the record's way in is not a navigation (a selectable
  row, an in-place preview) or a loading round-trip hid the change. The record is not counted.
- **Contract asserts a value you did not expect.** Check `learnDetailContract` and
  `strengthenContract`: only content text of the probe's own detail (whole words) and labelled
  badges (`Status Active`) are learned; page chrome and action captions (`Mark Online`) are
  not. An unlabelled value is asserted on later records only when its shape is supported across
  the collection and this record actually shows it.
- **A windowed list reports only the first screen of records.** Enumeration and scroll-hunt
  scroll the collection's overflow host. If the host is not marked `scrollable`/`scrollview`,
  or an untargeted page scroll leaves an inner feed in place, only the first window is seen.
- **A loading table read as one record.** `isStateRow` ignores a single spanning cell that is
  a loading/empty message; discovery also re-observes briefly while a screen shows a loading
  message. If a custom app paints a "Loading" cell across cells, extend `isStateMessage` in
  `packages/core/src/semantics.ts` with its wording — never special-case an application id.
- **Ambiguity on real data.** Two cards with the same heading and no differing value are
  reported `ambiguous`. That is the honest outcome: the model needs a value one of them shows
  and the other does not (then `recordContainerQuery` adds it), or a stable id.

## Rules to keep

- Never add a selector, route, product name or label from a particular application to
  production code. Record titles, query text and nav hints come from observations and the
  objective.
- A case target must resolve against an observation; a test id is used only when it is unique
  to the record.
- Do not "fix" a failure by weakening an assertion or counting a name-only verification as a
  field verification; report it.
