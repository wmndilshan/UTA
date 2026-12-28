# Fixtures and benchmarks

Everything deterministic tests use lives under `fixtures/` or `eval/defect-benchmark/`. This
page is the map; each section says how the fixture may be used safely.

## Overview

| Path | Purpose | Safe to edit in place? |
| --- | --- | --- |
| `fixtures/cases/` | Sample YAML test cases used by README examples and CLI smoke runs | Yes |
| `fixtures/web/` | Static HTML fixture applications and the local server (`server.mjs`) | Yes (keep stable for tests) |
| `fixtures/uploads/` | Allowed upload directory for web upload tests | Yes |
| `fixtures/ios/` | Recorded accessibility dump for iOS adapter parsing tests | Yes |
| `fixtures/repos/` | Small sample repositories (`react-app`, `next-app`, `express-app`, `ios-app`, `android-app`) | Yes |
| `fixtures/workspaces/tool-orchestration/` | Multi-language workspace used by workspace tool orchestration tests | **No — materialize** |
| `fixtures/workspaces/failure-investigation/` | Workspace used by failure investigation tests | **No — materialize** |
| `fixtures/api-apps/` | Express routing fixtures (`nested-api`, `fullstack-app`, `healthy-api`) | Yes |
| `fixtures/android/` | Recorded UiAutomator dumps and the Gradle fixture app | Yes |
| `eval/defect-benchmark/` | Frozen controlled defect benchmark (see its [README](../../eval/defect-benchmark/README.md)) | **No — frozen inputs** |

## Workspace fixtures

Two fixture suites simulate small projects for tools that inspect or test a workspace:

- `fixtures/workspaces/tool-orchestration/` — `a-node-api` (dirty worktree and a deliberate
  payment defect), `b-python` (pytest project), `c-git-regression` (baseline and regression
  commits), `d-long-service` (long-running server) and `e-memory` (two-commit repo for QA
  memory checks). Used by `toolOrchestration`, `workspaceTools.e2e` and `tools` tests.
- `fixtures/workspaces/failure-investigation/` — `a-node-api`, `b-python`,
  `c-git-regression`, `d-browser` (static page with a `calc` test) and `e-healthy`. Used by
  `investigation` and `investigation.cli-entry` tests.

Each suite contains `scripts/setup-git-fixtures.sh`, which rewrites sources and re-initialises
nested git repositories. **Never run it in place.** Materialize a disposable copy instead:

```bash
# Prints the path of a temp copy and exits non-zero after cleaning up on failure.
fixtures/scripts/materialize.sh tool-orchestration
fixtures/scripts/materialize.sh failure-investigation
```

In tests use the helper, which disposes of the copy when the test file ends:

```ts
import { materializeFixture } from "../../tools/test/materializeFixture"

const root = materializeFixture("tool-orchestration")
```

Nested `.git/`, `.baseline-sha`, `.regression-sha` and `.setup.lock` files under `fixtures/`
are ignored by git so accidental in-place runs do not pollute the checkout.

## Web fixtures

`fixtures/web/server.mjs` serves the directory statically on loopback and exports
`startFixtureServer(port = 0)` for tests (`const server = await startFixtureServer(0)`).

| Page | What it exercises |
| --- | --- |
| `index.html` (also `/dashboard`) | Default fixture shop with form, navigation and async content |
| `login.html`, `features.html`, `modal.html`, `snackbar.html`, `broken.html`, `drift.html` | Interactive cases used by `webDriver.smoke.test.ts` |
| `complex-app.html`, `dashboard-app.html`, `crm-leads-app.html`, `ecommerce-store-app.html` | Larger synthetic applications for generators/planners |
| `collections-app.html` | Generic record collections: searchable/sortable/paginated table, cards with nested Save, duplicate-title drafts, windowed Activity feed, Unicode titles (used by `collectionGrounding.smoke.test.ts`) |
| `long-horizon.html`, `long-horizon-detail.html`, `infinite-scroll.html`, `recycledList` style pages | Long lists and scrolling behaviours |
| `ambiguous-save.html`, `canvas-control.html`, `frame-child.html` | Edge cases for targeting and overlays |

Fixtures contain no real personal data and no test ids unless the scenario is about test ids
(the collection fixture deliberately has none).

## API fixture apps

`fixtures/api-apps/` contains three small Node HTTP apps for route discovery and engine tests:

- `nested-api` — Express routers mounted under `/api` (used by `expressCompose.test.ts`)
- `fullstack-app` — server plus static public page
- `healthy-api` — small API with healthy endpoints

They listen on loopback only; tests start and close them in teardown.

## Android fixtures

- Recorded UiAutomator dumps: `settings-home-dump.txt`, `settings-dump.txt`,
  `omi-lobby-dump.txt`, `flutter-offers-dump.txt`, `flutter-offer-detail-dump.txt`. The
  Flutter fixtures are modelled on the real semantics tree of a Sinhala offer list (merged
  card labels, nested save button, lazy list, multi-line tab names) and its detail screen.
- `uta-fixture-app/` — a small Gradle Android application used for manual and automated
  Android runs: package `com.uta.fixture.app`, launch label "UTA Fixture". Its intentional crash
  button logs the sentinel `UTA_FIXTURE_INTENTIONAL_TEST_CRASH`, which the crash attribution
  recognises as an intentional fixture crash. Build outputs are git-ignored. There is no
  emulator; use a connected device or build the APK locally.

## Defect benchmark (`eval/defect-benchmark`)

See [`eval/defect-benchmark/README.md`](../../eval/defect-benchmark/README.md) for the frozen
dataset rules, harness commands, isolation checks and trial artifacts. Summary:

- `apps/` — healthy sources of `web-lendlog` and `api-workshop-billing`
- `evaluator/` — labels, defect injection manifests, differential oracles and reference specs
- `dataset.json` — case metadata, evaluation rules and the frozen input digests
- `harness/` — dataset verification, variant builder, trial runner (`run-trial.ts`), RED/GREEN
  regression runner (`red-green.ts`), scorer (`score.ts`), batch script and report integrity
  check

Do not edit the frozen inputs or re-freeze to accommodate a result.

## Rules

- Keep fixtures deterministic, offline and free of real personal data, credentials or
  production identifiers.
- Never commit runtime output under `fixtures/` or `eval/`; tests write evidence under `.runs/`.
- When adding a fixture, add it to the owning test suite and document it here. Prefer a
  descriptive name over a numbered or milestone-prefixed one.
