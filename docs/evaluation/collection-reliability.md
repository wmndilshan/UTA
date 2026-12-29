# Collection reliability: measured results

Measurements from real autonomous sessions before and after semantic grounding, with the
limits that remain. All runs used no model key (0 LLM calls) and read-only objectives where
the target must not change. Raw artifacts stay under `.runs/` and are not committed.

## Read-only guarantee

- `ParsedObjective.readOnly` keeps write-oriented generators and business probes out of the
  session; only navigation, record opening, detail checks, Back and search/filter typing run.
- The admin target is an isolated local stack (Docker Postgres replica on port 5433, admin API
  on 3002). `GET /api/stats` was captured before and after every run and was byte-identical:
  offers `total_offers=15`, `pending_review=3`, `pending_sync=1`, banners `total=4`,
  notifications `total=3`, runs unchanged.
- The Android target is the release app on a physical device (`com.lankalk.offers`); the run
  opens offer cards, reads details, returns with Back, and taps filter chips — it does not
  save, edit or change any offer.

## Before (baseline)

Recorded from the earlier autonomous runs of the same objectives:

| Platform | Screens | Collections recognised | Records identified | Records verified | Cases generated / run | Outcome |
| --- | --- | --- | --- | --- | --- | --- |
| Admin web | 10 explored, no records read | 0 | 0 | 0/20 | 0 collection cases | objective not completed; no records opened or checked |
| Flutter Android | 8 screens walked | 0 | 0 | 0 | 0 cases | objective not completed; no offer collection, no detail verified |

Root causes (both platforms):

- nothing in the observation model described a record: identity, ambiguity, a way in or a
  detail were all missing; the old collection config required a single repeated test id or an
  explicit item query, and failed (`CONFIG_FAILED`) or opened the wrong thing without it;
- queries could not name a record by what it shows (`hasText`/`within` did not exist), so
  row controls and cards could not be scoped to their record;
- the web snapshot marked every descendant of a `cursor: pointer` card clickable and treated
  React's root `onclick` as a button; the Android dump had no retry, a loading table row could
  read as a record, and a lazy Flutter list showed only its current window;
- multi-screen discovery did not keep a screen's navigation path, observed screens mid-load,
  navigated by record links, and on Android kept using the pre-scroll snapshot;
- generated collection cases did not exist: no probe/learn/verify loop, no failure taxonomy,
  verified records were not checkpointed, and agent failures could be read as application
  defects.

## After

### Admin dashboard — isolated local stack, read-only objective

Objective: *"Explore the admin dashboard. Discover offers, merchants, banners and review
records. Open identifiable records and verify their details. Test available read-only search
and filtering workflows."*

| Metric | Result |
| --- | --- |
| Screens visited | 8 (sidebar entries ordered by objective nouns: Review queue, Offers, Merchants, Banners, Duplicates, Publish & sync, …) |
| Collections recognised | 11 on 6 screens: Offer list (15), Bank Operational Status (10), Merchant entities (4), Queue (2), Recent scrape runs (1), Approved offers pending publish (1), plus All banners (4, only Edit/Delete), settings/sync/dashboard summary panels (0 way in) |
| Records observed / identifiable / ambiguous | 49 / 49 / 0 |
| Records detail-verified | **20 / 20** (target met, `collection=COMPLETED`) |
| Listing values asserted on details | 25 across 14 records; 6 bank rows verified by name only because `/offers?bank=<bank>` repeats no listing value (reported, `verify-fields=PARTIAL`) |
| Cases admitted / executed / passed / failed | 32 / 32 / **32** / 0 (6 probes, 19 field-asserting record cases, 3 search/filter cases, 4 multi-record chains) |
| Search & filter workflows exercised | Offers, Queue and Merchants search fields: typed a token taken from an observed record, every row shown contained it and the record was among them — 3/3 passed |
| Defects / investigations | 0 / 0 |
| LLM calls / actions / duration | 0 / 145 / ~305 s |
| CSV | `session/verified-records.csv`, 20 rows, one per verified record with collection and values asserted |
| Objective completion | Details 20/20; `objectiveCompleted=false` with `verify-fields=PARTIAL` because 6 of 20 verified records repeat no listing value at their destination — reported, not hidden |
| Admin data | `/api/stats` byte-identical before and after |

Notable behaviour observed on the way (each fixed generically, with tests, before the final
run):

- loading tables read as a one-record collection ("Loading merchants", "No duplicate
  candidates.") → state rows ignored and discovery waits while a screen shows a loading message;
- detail contract learned `Scope ONLINE` from the button "Mark Online" and failed every
  `EXPLICIT_BRANCH` offer as a mismatch → contract reads whole-word content text and labelled
  badges (`Status Active`), never action captions;
- a flat per-collection target spread left records unverified → round-robin allocation over
  what each collection has left.

### Flutter Android — physical device, read-only objective

Objective: *"Explore the application, identify available offer collections, open offers,
verify their details, and test available read-only filters and navigation."*

Device: TECNO KL4 (`129305554R004031`), `com.lankalk.offers`, Sinhala UI, one activity, no
emulator, no scripted ADB used as proof (the session drove the app through the Android driver).

| Metric | Result |
| --- | --- |
| Screens visited | 8 screens (Home, Explore, Saved/Settings and filter-chip views: `බලන්න`, `අසල`, Colombo, Kandy, Galle, Negombo …) — 13 distinct screen states after lazy-list scrolls |
| Collections recognised | 8 card windows (2 cards visible each; one per screen/route — the same list layout on different filters is kept apart by its route) |
| Records observed / identifiable / ambiguous | 16 / 16 / 0 |
| Records detail-verified | **12 of 20** (`PARTIAL`: 16 records were visible in the recycled windows; target 20 not reachable this session) |
| Listing values asserted on details | **47** (Sinhala and English: discount `100% වට්ටමක්`, validity `වලංගු දිනය 2027 ජන 31`, bank `හැටන් නැෂනල් බැංකුව`, promo captions, …) all found on the detail screens |
| Cases executed / passed / failed | 23 / 20 / 3 (8 probes, 15 field-asserting record cases; a 24th follow-up was stopped by the time reserve) |
| Failed records | 3 `ASSERTION_FAILURE`: the probe's card showed a position-based value (a distance badge such as `2.8 km` or `700 m`) that the next card's detail does not carry; attributed to the agent's unlabelled-layout hypothesis, not the application |
| Stopped before | `COL-C8-8-R2` — `budget_exhausted_time` (wrap-up reserve); 1 record `BUDGET_EXHAUSTED` |
| Filter & navigation | Tabs and filter chips were exercised as read-only navigation during discovery; no text search field exists in the card views, so no typed search case was generated |
| Defects / investigations | 0 / 0 (no "no-op navigation chip" or "distance badge" false defects) |
| LLM calls / actions / duration | 0 / 133 / ~18.7 min |
| CSV | `session/verified-records.csv`, 12 rows, each with collection, values asserted and evidence |
| Objective completion | details 12/20; `objectiveCompleted=false`, `stoppingReason=budget_exhausted_time` |

What this proves on real hardware: steps through the Sinhala filter chips and bottom tabs to
each offer list; scroll-hunts a recycled `ScrollView` window to the identified card, taps it,
opens the offer detail and asserts the record's title **and** up to four listing values in
Sinhala; returns with Back; counts only what was verified and marks the three unlabelled-layout
value misses and the one time-budgeted record honestly, with zero defects and zero
investigations. The first two runs on the device (1 screen and 0 collections) drove the route
key, stale-snapshot and scroll-replay fixes recorded in git.

### Generic web fixture — real Chromium

`fixtures/web/collections-app.html`, objective *"Inspect the first 2 records and verify their
details"*:

| Metric | Result |
| --- | --- |
| Screens | 4 tabs of one SPA (same URL) |
| Collections | Offer list (table, 8 rows visible of 12 with Load more, search, sort), Merchant cards (4 cards with nested Save), Campaign drafts (4, two sharing a title with Edit/Delete only), Activity feed (windowed: 6 of 30 rendered) |
| Verified | 3 (one per collection with a read-only way in), with listing values asserted; Campaign drafts: 2 ambiguous (`AMBIGUOUS_TARGET`), 2 listing-only; Activity: exactly the 6-record window reported |
| Filter | Offers search case passed (all shown rows matched; record present) |
| Defects | 0 |

### Unit and smoke gates

- `packages/control-plane/test/collectionSession.test.ts` (fake driver): probe → learn → verify
  all 5 records of two collections; ambiguity `BLOCKED` with `IDENTITY_UNAVAILABLE` /
  `AMBIGUOUS_TARGET` and zero cases; a click that stays on the listing → `NAVIGATION_FAILURE`
  with `possibleApplicationDefect` unset, no defect, no investigation; budget stop + resume →
  4 new + 1 earlier verified, verified record not repeated; listing/detail contradiction →
  `ASSERTION_FAILURE` with `possibleApplicationDefect: true`, `verify-fields=FAILED`.
- `packages/adapter-android/test/flutterGrounding.test.ts`: real-shaped Flutter semantics
  trees (Sinhala labels, merged card labels, nested save button, lazy list, multi-line tab
  names); 4 cards identified, filter chips/sort button/bottom tabs not records; open queries
  resolve on a re-parsed dump; detail check; hierarchy retry/fallback and backoff.
- `packages/control-plane/test/collectionVerification.test.ts`: contract learning excludes
  `Mark Online` and includes `Status Active`; near-word (`BOCA`) not matched; allocation
  `[3,2,1]` for capacities 5/2/1 target 6 instead of flat `ceil(6/3)`.
- `packages/core/test/collections.test.ts`: 25 → 27 tests incl. state rows and page-chrome
  detail check; identity precedence, shared titles, record links, re-render matching.

## Reliability hardening (this stage)

Controlled seeded evaluations, not blind benchmarks. The reliability fixture was authored in
this repository: mixed offer layouts, optional distance/expiry, Sinhala text, nested Save /
Favorite, a recycled 18-row feed, duplicate twins, and a listing/detail discount contradiction.

### Generic reliability fixture — three healthy and three defective trials

Each trial used `maxTestCases=12`, so records beyond the case budget stay pending. Healthy
trials were identical:

| Trial | Observed | Distinct activity | Detail / field verified | Cases | Defects | Objective |
| --- | --- | --- | --- | --- | --- | --- |
| healthy 1–3 | 22 | 18 / 18 | 9 / 9 | 12/12 passed | 0 | incomplete (`budget_exhausted_cases`) |
| defective 1–3 | 22 | 18 / 18 | 8 / 8 | 10 passed, 2 failed | 1 `ASSERTION_FAILURE` on the seeded contradiction | incomplete |

The healthy run verified `Activity item 5`, which is outside the first four-row window. A
numbered title no longer opens its prefix neighbour (`Activity item 11` is not `Activity item 1`).
Optional badges did not become hard assertions. The defective variant still fails the genuine
listing/detail contradiction.

### Admin dashboard — isolated local stack, read-only, after this stage

Run: `.runs/stage-reliability-admin4/2026-12-28T20-28-40-682Z_autonomous`

| Metric | Result |
| --- | --- |
| Collections / observed / identifiable / ambiguous | 11 / 49 / 49 / 0 |
| Detail-verified / field-verified / name-only | **20 / 19 / 1** |
| Listing values asserted | 34 |
| Cases | 31/31 passed |
| Defects / LLM | 0 / 0 |
| Actions / duration | 147 / ~309 s |
| Objective | `objectiveCompleted=false`, `verify-fields=PARTIAL` (BOC destination repeats no listing value) |
| Replica hashes | offers, merchants, banners and banks unchanged before and after |

Unused bank-row slots were reallocated to collections that expose listing fields. The one
remaining name-only record is reported, not counted as a field verification.

### Android

`adb devices` listed no device. Live Flutter verification is blocked. Hierarchy grounding tests
passed (7). No live Android claim is made for this stage.

## Defect pipeline qualification

Collection contradictions now enter the existing investigation list only after hard field evidence
and a fresh read-only reproduction. A record-level `possibleApplicationDefect` flag is a candidate,
not a finding. All runs below used empty provider keys and made 0 LLM calls.

### Ticket desk — CLI and MCP, defective holdout

CLI run against `fixtures/web/ticket-desk.html?variant=defective`:

| Metric | Result |
| --- | --- |
| Observed / identifiable / ambiguous | 4 / 4 / 0 |
| Detail-verified / field-verified | 3 / 3 |
| Confirmed findings | 1: listing owner `Asha Fernando` missing from `Badge reader offline` |
| Candidate | 1, `CONFIRMED` after 2/2 reproductions |
| Objective | incomplete (`detailVerified` 3 of 20) |

MCP stdio listed 64 tools including `autonomous_test`. The same defective desk returned
`isError: false`, 1 confirmed finding, 1 candidate, `detailVerified` 3. The MULTI repeat of the
same record did not create a second unique defect. A Web investigation wrote
`session/regressions/REG-COL-OPEN-TICKETS-1-R2.spec.ts`.

### Admin dashboard — isolated local stack, read-only

| Metric | Result |
| --- | --- |
| Observed / identifiable / ambiguous | 48 / 48 / 0 |
| Detail-verified / field-verified / name-only | 18 / 17 / 1 |
| Listing values asserted | 34 |
| Defects / candidates / LLM | 0 / 0 / 0 |
| Duration | ~557 s, `budget_exhausted_time` |
| `/api/stats` | `total_offers=15`, `pending_review=3`, `pending_sync=1` before and after |
| Offers / merchants hashes | unchanged |

### Flutter Android — TECNO KL4, resume after detail-viewport recovery

Device `129305554R004031`, package `com.lankalk.offers`, read-only objective, 0 LLM calls.

Earlier sessions on this device produced false confirmed findings: a Sinhala countdown badge, then
the listing location `Maradana` that sat below the first detail viewport, then a name that left
the screen after a detail scroll. Those findings are agent limitations, not product defects.

The retest kept 4 records verified by the interrupted session and ran 16 further cases, all passed.
`COL-C3-3-R1` and `COL-C4-4-R1` opened D.S. Jayasinghe Opticians, scrolled the detail, and asserted
`Maradana` from a later viewport. `COL-C2-2-MULTI` and `COL-C3-3-MULTI` returned with Back and
re-found the next windowed card.

| Metric | Result |
| --- | --- |
| Screens / collections | 8 screens, 13 screen states, 8 card collections |
| Observed / identifiable / ambiguous | 35 / 35 / 0 |
| Detail-verified | 7 this session + 4 earlier / 20 (`PARTIAL`) |
| Field-verified / listing values asserted | 11 / 28 |
| Cases this resume | 16 passed, 0 failed |
| Defects / candidates | 0 / 0 |
| Duration | ~41.2 min, `budget_exhausted_time` |
| Objective | incomplete; 24 records left `BUDGET_EXHAUSTED` |

Coverage stayed partial because discovery and enumeration consume most of a 45-minute budget.

## Limits that remain

- **Virtualized / recycled lists**: enumeration walks rendered windows and deduplicates
  identities. A case budget can still stop before every enumerated record is opened. A
  multi-record chain is generated when every chained title is unambiguous; Back returns to the
  listing and the next record is re-found by title, including after a scroll.
- **Android chips are not search fields**: the Flutter app's filters are filter chips (buttons)
  that discovery taps as navigation; no typed-filter case is generated because no text search
  field is exposed in the card lists observed.
- **Name-only verification**: a destination that repeats no listing value (a filtered listing
  behind a dashboard row) verifies the record's name only and is reported as such; the overall
  objective is then `PARTIAL` on `verify-fields` even when `inspect-details` met its target.
- **Holdout authorship**: the reliability fixture and the ticket-desk holdout were both written
  in this repository. The ticket desk uses a different table layout, labelled fields, an
  optional SLA and a title-button way in, but it is not a blind third-party application.
- **Dashboard summary panels**: a few summary panels on settings/sync pages are structurally
  repeated groups; they have no read-only way in and are reported as `listing_only`, never
  counted verified. They inflate `recordsObserved` (49 includes these), which is why the
  per-collection breakdown is part of the report.
