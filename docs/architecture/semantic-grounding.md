# Semantic grounding for record collections

The autonomous pipeline can walk screens and run generated cases, but a record inside a table,
a card list or a recycled Flutter list is only testable when the agent knows which thing on
screen a record is, what identifies it, how to open it, and how to tell that the detail it
reached belongs to that record. This document describes the shared model that answers those
questions from observation alone, and how the layers use it.

Nothing here names an application, a product label, a CSS selector or a test id supplied by a
person. Every target is described by what an observation showed.

## Where the model lives

| Layer | Module | Responsibility |
| --- | --- | --- |
| Core | `packages/core/src/semantics.ts` | Text semantics shared by all platforms: Unicode normalization, case-folded keys, reading-order text segments, merged-label splitting, placeholder/state-message detection (`isPlaceholderValue`, `isStateMessage`, `isLoadingScreen`). |
| Core | `packages/core/src/collections.ts` | `discoverCollections(root)` and the record model: identity, ambiguity, actions, containers, detail checks. Pure and platform-neutral. |
| Core | `packages/core/src/query.ts` | `ElementQuery` including `hasText` (contained text, spacing- and case-insensitive) and `within` (scoping a control to its record container). |
| Test generation | `packages/testgen/src/collectionCaseGenerator.ts` | Turns a collection and a record into grounded cases (`record-detail`, `multi-record`, `filter`) with an explicit plan of which step opens and which step verifies. |
| Test generation | `packages/testgen/src/caseQualityGate.ts` | Grounds each case on the screens its targets were read from; allows a case that navigates to be grounded on the screens it passes through and on its listing. |
| Control plane | `packages/control-plane/src/autonomy/collectionInventory.ts` | Reads the collections on every screen multi-screen discovery visited, with the navigation route that reached each screen. Prepares one identity-only probe per collection. |
| Control plane | `packages/control-plane/src/autonomy/collectionVerification.ts` | Learns what a detail repeats from the probe's own detail, releases the collection's follow-up cases, classifies every record's outcome with a failure taxonomy, allocates the target across collections, and reports verified records. |
| Control plane | `packages/control-plane/src/autonomy/autonomousSession.ts` | Runs the probes and released cases through the normal gates, scheduler and runner; keeps verified records in checkpoints; writes `verified-records.csv`; reports honest subgoals. |
| Android | `packages/adapter-android/src/uiautomator.ts`, `AndroidDriver.ts` | Reads hierarchies with retries (tty dump → file dump fallback), waits for the application to reach the foreground after launch, dismisses a foreign interstitial once during that wait. |

## What a collection is

`discoverCollections(root)` recognises two structures:

- a **table or grid** (`table`, `grid`): body rows under column headers; a row that is only a
  "Load more" control, a placeholder, or a loading/empty-result notice in a single spanning
  cell is not a record.
- a **repeated sibling group** under a non-landmark parent: list items, cards, repeated
  buttons/links — provided the members look like records (several values, a way in or a test
  id of their own, sized like a record), share the arrangement (vertical, horizontal carousel
  that is tall enough, or grid), and are not navigation, filter chips, tabs, page chrome or a
  dashboard of panels each with its own actions.

A group whose every record shares a `test id` or `resource id` is queried by it; otherwise the
record query is role + the container's stable scope (name when unique, else role index).

## Record identity

Each record gets a key by precedence, never invented:

1. a test id unique to that record;
2. a resource id unique to it;
3. a unique `href`;
4. its title (the strongest name observed: heading, naming control, longest merged value);
5. a composite of its segments when that composite is unique;
6. its full text — and if records still show exactly the same thing, it is ambiguous, not keyed.

A title shared by two records makes both **ambiguous** (`duplicate_title`), or
`identical_records` when everything shown is equal. Ambiguous records are reported with
`AMBIGUOUS_TARGET` and never chosen at random. A record that offers no read-only way in is
`listing_only`; a control the destructive policy knows (delete, remove, disable, publish-like
actions in the policy list) is never treated as a way in.

## Opening a record

`recordOpenQuery(record, collection)` returns a query that resolves on a fresh observation:

- a control on the record whose label names the record (`name-control`) or a record-specific
  link (`record-link`): role + name, scoped `within` the record's container query;
- a clickable container itself: the record's container query (`role` + `hasText` the title,
  plus a distinguishing value when the title is shared).

`recordContainerQuery` never uses node ids or positions: after a re-render, filter or scroll,
the same query resolves to the record by what it shows.

`hasText` matches spacing-insensitively inside one text piece, and never glues neighbouring
pieces. A card that shows `Activity item 1` beside `1 min ago` is not a match for
`Activity item 11`. A record that lives in a later rendered window is grounded on the
enumeration observation that showed it; the runner then scroll-hunts until every quoted label
in the step is on screen, including the record's own title.

## Checking a detail

`detailShowsRecord(detailRoot, record)` answers whether the record's title is on the detail
screen, whether it is a heading or plain text, and whether it is outside any collection of
records and outside page chrome (navigation, banner, footer, tablist). A drawer that leaves
the listing visible behind it does not pass as the record's detail.

`learnDetailContract(record, detailRoot)` learns from the probe's own detail which listing
values the detail actually repeats:

- content text (non-control elements outside page chrome) is matched as whole words/phrases;
- control captions count only when the caption is the value itself or the field label with the
  value (`Status Active`), never an action phrase (`Mark Online` is not the value `ONLINE`).

Each learned relationship carries an evidence class: `EXPLICIT_LABEL` for a labelled column,
`SEMANTIC_RELATIONSHIP` when structure names the field, `VERIFIED_REPEATED_PATTERN` when the
same value shape appears on every identifiable record, `POSITIONAL_HYPOTHESIS` when only one
card's position suggested the value, and `UNSUPPORTED` otherwise. Hard assertions use only the
first three. A distance, expiry or other badge that some cards omit stays a hypothesis: the
engine still asserts the values this record actually shows (merchant, discount) and does not
treat a missing optional badge as an application defect. A labelled listing value that the
detail contradicts remains a detectable mismatch.

Only those learned values are asserted on later records. A click, a URL change or a screenshot
verifies nothing on its own.

## Outcomes and failure taxonomy

Every record ends in one status with, when it failed, one of:
`DISCOVERY_FAILURE`, `IDENTITY_UNAVAILABLE`, `AMBIGUOUS_TARGET`, `TARGET_NOT_FOUND`,
`NAVIGATION_FAILURE`, `DETAIL_MISMATCH`, `ASSERTION_FAILURE`, `DRIVER_FAILURE`,
`BUDGET_EXHAUSTED`.

- A record counts as `detail_verified` only when its detail was reached from the listing, its
  name was asserted there, and the name was not merely the listing still on screen.
- `possibleApplicationDefect` is set only when the record's own way in was used, the list
  showed specific values, and the detail contradicted them. Agent limitations (a target not
  found, a click that left the listing, an ambiguous name, a detail scrolled far enough that
  the record name left the viewport) are never marked as application defects, are not
  investigated as defects, and are not fed to business oracles.
- Detail verification may scroll a detail and remember every viewport. A listing value that
  appears only below the first viewport is kept; the check does not require the name and that
  value to share one tree.
- A record flag is a candidate, not a finding. `collectionDefects.ts` admits a candidate only
  when the identity is unambiguous and the missing listing value came from `EXPLICIT_LABEL`,
  `SEMANTIC_RELATIONSHIP` or `VERIFIED_REPEATED_PATTERN`. The same grounded case is then
  replayed (bounded, read-only) against a fresh observation. Two matching reproductions make
  the finding `confirmed`; one makes it `suspected`. A vanished contradiction is
  `INCONCLUSIVE`, a missed or wrong record is `AGENT_FAILURE`, and a lost driver is
  `ENVIRONMENT_FAILURE`. Only a reproduced, hard-evidence candidate enters the session's
  `defects` list as `cross_view_inconsistency`.
- The session's `verify-fields` subgoal is `PARTIAL` when some verified records could be
  checked by name only (their destination repeats no listing value), and names how many.

## Session flow for a collection objective

1. **Discovery** visits screens through navigation entries (links, tabs, structurally selected
   navigation buttons, excluding action verbs, overflow menus and a screen's record controls).
   Each visit keeps the route that reached it and how many scrolls revealed a lazy list. A
   screen showing a loading message is re-observed (bounded) before it is read.
2. **Inventory** reads every visited screen; a collection is keyed by the screen's location and
   route plus its own kind/name/position, so screens of a single-activity app do not collapse
   into one. Windowed, recycled or paginated collections are then enumerated (`collectionEnumeration.ts`):
   the scrolling host is moved one window at a time, records are kept by identity, and
   enumeration stops on a bound, a budget, or two windows with no new identity. The visible
   window size is never reported as the collection size. Status is one of
   `ENUMERATION_COMPLETE`, `ENUMERATION_PARTIAL`, `WINDOW_ONLY`, `END_NOT_OBSERVED` or
   `BUDGET_EXHAUSTED`. One identity-only **probe** per collection with a read-only way in is queued.
3. **Execution** runs probes first. A probe that verified its record releases the collection's
   other record cases (with the learned contract), the search case and, when every chained
   record has an unambiguous title of at least four characters, a multi-record chain. The chain
   returns to the listing and re-finds the next record by that title. If Back restores a
   recycled window that no longer shows that title, recovery scroll-hunts and verifies again
   without pressing Back a second time. A weak or shared title still skips the chain. Cases released by a probe
   queue behind the remaining probes so one collection passing does not starve the others.
4. **Spread** of the target across collections is round-robin over what each collection has
   left to verify, so a one-record collection does not waste its share.
5. **Accounting** writes only verified records to `verified-records.csv`, groups failures by
   taxonomy, and marks subgoals honestly. Checkpoints keep `collectionRecords`; a resume keeps
   them verified, does not repeat them, and re-runs a completed probe whose collection is still
   unfinished.

## Read-only objectives and evidence

An objective that says `read-only` (or `without modifying`, `non-mutating`) sets
`ParsedObjective.readOnly`. The session then runs no write-oriented workflow, CRUD, negative
form or advanced generators and no business probes; exploration taps nothing unknown; only
navigation, record opening, detail checks, Back and searches run. Collection cases open
records, verify, go back and type into search fields only.

Planning-time exclusion is not the safety boundary. `withReadOnlyGuard` wraps the driver so
every `perform` — generated cases, recovery, enumeration, resume and MCP `device_act` — is
checked by `readOnlyDecision`. Save, Delete, Approve, Favorite toggles, unknown buttons and
coordinate taps fail closed. A short title button inside a listing row or card is allowed when
the row shows that name plus another value: that is the record's way in, not an unknown write.
A clickable card inside a scrollable list is the same kind of way in, including a short title.
A nested control whose label is not the record name stays blocked. Side-by-side filter chips
and tabs are allowed when the run carries a selected state, whatever language the labels use.
Human approval does not widen a read-only authorization.

## Platform notes

- **Web** (`packages/adapter-web/src/domSnapshot.ts`): CSS `cursor` inherits, so only an element
  that sets `cursor: pointer` itself (its parent's cursor differs) is clickable for that reason;
  otherwise a clickable card's text would all turn into controls. A root container carrying an
  `onclick` handler (React's root) is a page, not a button. An element whose overflow actually
  scrolls is marked `scrollable`, so a windowed feed whose records sit in a spacer is still
  treated as virtualized and scrolled on that host rather than on the page.
- **Flutter / Android**: one Activity hosts every screen (`app.location` stays constant) and
  lists are recycled: only visible cards exist in a dump. Collections are therefore keyed with
  the navigation route, and records are found by their label through the runner's scroll-hunt
  from the top of the list. A multi-record chain is generated only when every chained title is
  unambiguous; after Back the next record is re-found by that title rather than by a stale row
  index.
  The hierarchy reader retries a refused `uiautomator dump /dev/tty` via a file dump and
  backoff; a failure that remains is a driver failure (`ui_hierarchy_unavailable`).
