# Testing

UTA has one default deterministic gate (`pnpm check`) and two opt-in suites that are never
collected by it.

## Commands and tiers

| Command | Files collected | Needs | Notes |
| --- | --- | --- | --- |
| `pnpm check` | `*.test.ts` | nothing (plus local Chromium for smoke tests) | `typecheck` + `lint:arch` + `vitest run`, offline |
| `pnpm test:unit` | `*.test.ts` excluding smoke/live/benchmark | nothing | Fast feedback without a browser |
| `pnpm test:smoke` | `*.smoke.test.ts` | Playwright Chromium | Browser/local server tests against fixtures |
| `pnpm test:benchmark` | `*.benchmark.test.ts` | authored ground truth in `fixtures/` | Fails with `[BLOCKED]` when ground truth is missing |
| `pnpm test:live` | `*.live.test.ts` | `OPENAI_API_KEY` | Calls the paid OpenAI API — opt in explicitly |
| `pnpm check:all` | all of the above | — | Runs every gate in turn and reports each; includes `test:live` |

Suite membership is decided by file suffix in `vitest.config.ts`:

| Suffix | Tier |
| --- | --- |
| `.test.ts` | Deterministic unit suite collected by `pnpm check` |
| `.smoke.test.ts` | Deterministic browser suite collected by `pnpm check` (Chromium required) |
| `.benchmark.test.ts` | Opt-in ground-truth benchmark (`pnpm test:benchmark` only) |
| `.live.test.ts` | Opt-in live paid suite (`pnpm test:live` only) |

## The deterministic gate

`pnpm check` runs:

1. `pnpm typecheck` — `tsc -p tsconfig.json`
2. `pnpm lint:arch` — dependency-cruiser rules for package boundaries
3. `pnpm test` — every `.test.ts` and `.smoke.test.ts` file (including `eval/defect-benchmark/harness/*.test.ts`)

Every deterministic suite loads `vitest.offline.ts`, which replaces `fetch` with a guard that
throws on any non-loopback host. A missing external call fails immediately instead of reaching
a network or spending money. Browser smoke tests start local loopback fixture servers and
require Playwright Chromium (`pnpm exec playwright install chromium`).

Run `pnpm check` on an idle machine before pushing a branch or merging. Avoid running other
browser/device jobs in parallel with the smoke suite.

## Opt-in suites

- `*.benchmark.test.ts` are ground-truth benchmarks that need authored files under `fixtures/`.
  When an input is missing they fail with `[BLOCKED]` naming what is missing. Never substitute
  labels or weaken a benchmark to make it pass.
- `*.live.test.ts` call the paid OpenAI API. Do not run `pnpm test:live` or `pnpm check:all`
  without explicit approval from the repository owner.
- Neither suite is collected by `pnpm check`; a test that requires a network or paid key
  belongs in one of these files.

## Writing tests

- Place deterministic tests beside the owning package (`packages/<name>/test/*.test.ts`,
  `apps/<name>/test/*.test.ts`).
- Tests must be deterministic and offline: loopback HTTP servers only, closed in teardown.
  Use `startFixtureServer()` from `fixtures/web/server.mjs` for static web fixtures.
- Use the temporary-directory helpers (`packages/tools/test/tempDir.ts`) and dispose of them.
  Tests must leave the checkout untouched.
- Fixture setup scripts rewrite sources and re-initialise nested git repositories. Never run
  them in place under `fixtures/`. Use `materializeFixture()` from
  `packages/tools/test/materializeFixture.ts` (or `fixtures/scripts/materialize.sh <suite>`),
  which operates on a disposable copy and removes it when the test file ends.
- Do not hardcode application-specific IDs, labels or defect names into production logic.
  Assertions in tests should come from fixtures, observations or explicit ground truth.
- Android adapter tests use recorded UiAutomator hierarchy dumps from `fixtures/android/`;
  keep new dumps free of personal data.

## Benchmark and freeze rules

`eval/defect-benchmark/` holds the frozen controlled benchmark (two applications with anchored
defect injections, independent oracles, labels and a dataset freeze). Deterministic tests
verify that the inputs still match the freeze:

- `dataset.test.ts` — manifest metadata, `verifyDataset()` returns no differences, every variant
  rebuilds to its frozen digest, each defect is one anchored edit, isolation violations are empty.
- `oracle.api.test.ts` — every injected API defect changes exactly its own probe.
- `oracle.web.smoke.test.ts` — the same for the web application in Chromium.

Rules for contributors:

- Never edit application sources, evaluator labels, injection manifests, oracles or
  specifications to change an evaluation result. Do not re-freeze the dataset to fit a result.
- Keep evaluator material isolated: nothing under an application may name evaluator files or
  defect identifiers, and production code under `packages/*/src` or `apps/*/src` must not
  reference `eval/defect-benchmark`.
- Runtime evidence for trials and scores is written under `.runs/defect-benchmark/` (ignored).

## Platform notes

- Node 24 needs `--liftoff-only` for the Swift grammar; the `package.json` scripts already
  run Node with `--liftoff-only --import tsx` for the CLI and MCP entry points.
- On Windows, fixture setup uses Git Bash (`bash fixtures/scripts/materialize.sh ...`); the
  script converts its result path with `cygpath -m` when available.
- Web smoke tests use Playwright; close servers and drivers in `afterAll` to avoid open handles.
