# Contributing to Universal Testing Agent

Thanks for improving UTA. This guide covers setup, repository conventions, the deterministic
quality gate and the review checklist.

## Quick checklist

- [ ] `pnpm install --frozen-lockfile` succeeded
- [ ] `pnpm check` is green (`typecheck`, `lint:arch`, all deterministic tests)
- [ ] `git diff --check` reports no whitespace errors
- [ ] Tests live beside the owning package and are deterministic and offline
- [ ] No secrets, `.env` files, runtime state, screenshots or raw evidence are staged
- [ ] Documentation and the docs index are updated when behaviour or paths change

## Prerequisites

- Node.js 20 or newer
- pnpm (the lockfile is committed)
- `npm` on `PATH` for disposable fixture projects
- Playwright Chromium for the browser smoke tests (`pnpm exec playwright install chromium`)
- Optional: `adb` and an Android device; macOS and `idb` for iOS; a ScreenBridge checkout for
  Android preview / Wi-Fi features

## Getting started

```bash
git clone <repository> universal-testing-agent
cd universal-testing-agent
pnpm install --frozen-lockfile
pnpm check
```

Useful focused commands:

```bash
pnpm typecheck
pnpm lint:arch
pnpm test:unit
pnpm test:smoke
pnpm test:benchmark   # opt-in, requires authored ground truth in fixtures/
pnpm test:live        # opt-in, calls the paid OpenAI API — ask before running
pnpm uta --help
```

See [Testing](docs/development/testing.md) and [Fixtures](docs/development/fixtures.md) for the
test tiers, the offline guard and the fixture materialization rules.

## Repository conventions

### Architecture boundaries

Read [Architecture and package boundaries](docs/architecture/overview.md) before adding an
internal dependency. `pnpm lint:arch` enforces the rules:

- `packages/core` is pure domain + ports (zod); no Playwright, LangChain or adapters
- adapters depend only on `core`
- `packages/api-testing-agent` stays independent of UTA imports; `@uta/tools` adapts its SDK
- only `apps/*` may construct drivers (`apps/cli/src/compose.ts`)
- packages never import `apps`; no dependency cycles

Choose the owning package for a change (for example `packages/api-testing-agent` for engine
behaviour, `packages/core` for shapes, `packages/adapter-*` for platform behaviour,
`packages/control-plane` for plan/admit/verify/recover and autonomy, `packages/gateway` for a
new tool that both CLI and MCP pick up).

### Naming

- Name files, tests, helpers, fixtures and docs by behaviour or purpose — not by development
  milestone, ticket or phase number. Prefer `autonomousDefectEvaluation.test.ts` over a dated
  prefix, `fixtures/workspaces/tool-orchestration/` over a numbered directory.
- Test tiers are selected by suffix: `.test.ts`, `.smoke.test.ts`, `.benchmark.test.ts`,
  `.live.test.ts` (see `vitest.config.ts`). Keep the suffix honest about what the test needs.
- Do not hardcode product-specific IDs, labels or defect names into production logic. Targets
  and expectations come from observations, test cases and the objective.

### Where things live

| Path | Contents |
| --- | --- |
| `apps/cli`, `apps/mcp` | Entry points and composition roots |
| `packages/*` | Libraries with a single owner and explicit dependencies |
| `docs/architecture` | Boundaries, ownership, semantic grounding model |
| `docs/development` | Testing, fixtures, collection testing guides |
| `docs/evaluation` | Qualification evidence and measured reliability results |
| `docs/archive` | Historical milestone audit records (historical wording preserved) |
| `fixtures/` | Sample cases and deterministic fixtures (see [Fixtures](docs/development/fixtures.md)) |
| `eval/defect-benchmark/` | Frozen controlled defect benchmark — treat its inputs as immutable |
| `testcases/` | Product test cases (YAML/JSON) |

## Tests

- Add deterministic tests beside the owning package. A test in `pnpm check` must not reach a
  non-loopback host: the deterministic suites load `vitest.offline.ts`, which fails any such
  `fetch`.
- Use the public helpers (`packages/tools/test/tempDir.ts`, `materializeFixture`) so tests
  leave the checkout untouched and clean up temporary files.
- For integration tests, start a local loopback server and close it in `afterAll`/teardown.
- Opt-in suites (`*.benchmark.test.ts`, `*.live.test.ts`) never skip silently: when required
  inputs are missing they must fail with `[BLOCKED]` and say what is missing. Never substitute
  or weaken labels, assertions or ground truth to make them pass.
- Never run fixture setup scripts in place under `fixtures/`; they rewrite sources and re-init
  nested git repositories. Use `fixtures/scripts/materialize.sh <suite>` or the test helper
  `materializeFixture()` and operate on the disposable copy.

### Frozen benchmark rules

`eval/defect-benchmark/` is a frozen, same-author controlled benchmark. Its applications,
labels, injection manifests, oracles, specifications and dataset freeze are verified by
`verifyDataset()` in the deterministic test suite.

- Do not edit application sources, evaluator labels, injections, oracles or specifications to
  change a score.
- Do not re-freeze the dataset to accommodate a result. The freeze is recorded at `frozenAt`;
  re-freezing is reserved for legitimate pre-result corrections and must be recorded in the
  manifest's `refreezes` history with a reason.
- Keep evaluator material isolated: applications must not reference evaluator folders or
  defect identifiers, and production sources under `packages/*/src` and `apps/*/src` must not
  point at `eval/defect-benchmark`.

## Evidence and artifacts

- Runtime output belongs under `.runs/` and `.uta/` (ignored). Never commit session artifacts,
  raw evidence dumps, screenshots, databases or logs.
- Commit only the reviewed files needed for the change. Check `git status --short` and stage
  paths explicitly.
- Never stage or commit `.env` files, credentials, tokens, keys or device-private data.

## Commit and pull request conventions

- Use Conventional Commits with an optional scope: `feat(core): ...`, `fix(android): ...`,
  `refactor(fixtures): ...`, `test(e2e): ...`, `docs: ...`, `chore: ...`.
- Make commits incremental and self-contained (one logical change per commit). Keep unrelated
  refactoring out of behaviour changes.
- Before each commit run `git diff --check` and, when feasible, the focused tests for the
  touched package; before submitting, run the full `pnpm check`.
- In a pull request, state what changed, which gates ran and their results, and any intentional
  limitations. Do not push branches or publish artifacts without the repository owner's
  agreement.

## Documentation

- Start from the [docs index](docs/README.md). Active documentation uses current names and
  paths; do not introduce milestone-numbered names.
- Update documentation when commands, paths, fixtures or behaviour change.
- Historical milestone audits live under `docs/archive/` and are retained as archives; do not
  rewrite their prose, but keep path references accurate when active paths move.
- Use clear headings, tables for reference material, and runnable commands with explicit
  placeholders (`<device-serial>`, `<run-id>`).

## Platform notes

- **Android**: prefer a real device (`adb devices`); `waitFor` supports `text` and `target`
  (`urlContains`/`loadState` are web-only); the notification shade is collapsed after
  wake/launch; ScreenBridge is wired through `--screenbridge` / `UTA_SCREENBRIDGE_URL`.
- **iOS**: requires macOS and `idb` on `PATH`; every capability is fail-closed on other hosts.
- **Windows/MSYS**: WebDriver paths and Node arguments are sensitive to leading-slash
  conversion; prefer PowerShell/cmd paths or `MSYS_NO_PATHCONV=1` where relevant. Swift
  grammar support needs `--liftoff-only` (package scripts already pass it).
