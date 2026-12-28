# Universal Testing Agent — guide for coding agents

## Layout

```text
apps/cli                 composition root + CLI (`pnpm uta`)
apps/mcp                 MCP stdio server (`pnpm mcp`)
packages/api-testing-agent OpenAPI/Swagger discovery, generation, HTTP workflows, oracles, regressions
packages/core            domain + ports (zod). No I/O.
packages/adapter-*       DeviceDriver implementations (web / android / ios)
packages/control-plane   LangGraph spine, explore, autonomy, defects
packages/testgen         case store, generators, exporters
packages/code-intel      tree-sitter scan + impact
packages/llm             provider models + JSON calls + metrics
packages/gateway         transport-free tool catalogue
packages/reporting       artifacts + HTML / JUnit / JSON reports
fixtures/                sample cases, web/workspace/API fixtures, Android fixture app and dumps
eval/defect-benchmark/   frozen controlled defect benchmark (inputs immutable)
testcases/               product cases (YAML/JSON)
```

## Layer rules (enforced)

Run `pnpm lint:arch`.

- `core` is pure (no Playwright, LangChain, adapters)
- Adapters depend only on `core`
- `api-testing-agent` stays independent; `@uta/tools` adapts its public SDK
- Only `apps/*` may construct adapters
- Packages never import `apps`
- No cycles

| Kind of change | Put it in |
|---|---|
| API specification/testing engine behavior | `packages/api-testing-agent` (keep it independent of UTA imports) |
| UTA API tool/config adaptation | `packages/tools/src/api/specApiTesting.ts` |
| Action / Assertion / Observation shapes | `packages/core` |
| Playwright / adb / idb behaviour | matching `packages/adapter-*` |
| Plan / admit / verify / recover | `packages/control-plane` |
| Explore / autonomy / defects | `packages/control-plane/src/autonomy/` or `defects/` |
| New MCP/CLI tool | `packages/gateway` (then apps pick it up) |
| Wiring a driver | `apps/cli/src/compose.ts` only |

## Commands

```bash
pnpm install
pnpm check          # typecheck + lint:arch + every deterministic test (offline, no API spend)
pnpm test:unit      # unit tests only, no browser
pnpm test:smoke     # browser tests against local fixtures (needs Chromium)
pnpm test:benchmark # ground-truth benchmarks; fails with [BLOCKED] when a ground-truth file is missing
pnpm test:live      # calls the paid OpenAI API: opt-in, never run by check
pnpm check:all      # every gate in turn, each one reported
pnpm uta api run --spec <openapi.yaml> --url …
pnpm uta autonomous-test -p api --spec <openapi.yaml> --url … --objective "Verify API contracts"
pnpm uta run <case> -p web --url … --headed
pnpm uta autonomous-test -p android --serial … --package …
pnpm mcp
```

Test suites are selected by file name in `vitest.config.ts`:

| Suffix | Runs under | Needs |
|---|---|---|
| `.test.ts` | `check` | nothing |
| `.smoke.test.ts` | `check` | local Chromium |
| `.benchmark.test.ts` | `test:benchmark` only | authored ground truth in `fixtures/` |
| `.live.test.ts` | `test:live` only | `OPENAI_API_KEY`; costs money |

`check` never collects `.live` or `.benchmark` files and blocks any `fetch` to a non-loopback host. Do not run `test:live` or `check:all` without the user's explicit go-ahead. An opt-in suite never skips silently: fail with `[BLOCKED]` and say what is missing, and never substitute or weaken ground truth.

Tests must leave the checkout untouched. The fixture setup scripts rewrite sources and re-init
nested git repos, so run them on a disposable copy — `fixtures/scripts/materialize.sh <tool-orchestration|failure-investigation>`
prints a temp dir — never in place under `fixtures/`.

## Env knobs

| Variable | Purpose |
|---|---|
| `UTA_PROVIDER` | Force provider when several keys exist |
| `UTA_MODEL_FAST` / `_STRONG` / `_VISION` | Pin `provider:model` |
| `UTA_FORCE_GROUNDING=1` | Set-of-marks every plan step |
| `UTA_GROUNDING_IMAGES=0` | Never send grounding PNGs to the model |
| `UTA_ALLOW_PRIVATE_URLS` | Allow private hosts in urlGuard |

## Execution ownership

Use `packages/control-plane/src/autonomy/apiSession.ts` for API session verdicts. Keep engine-specific adaptation in `@uta/tools`. Source-route investigation remains available without a contract. Check [architecture and migration](docs/architecture/overview.md) for package paths and report compatibility. New UI checkpoint directories use `session/`.

## Trusted spine

`observe → plan → admit → approve → execute → verify`

Unverified expectations → `INCOMPLETE`, never `PASSED`. Destructive risk cannot be lowered by a model.

## Android notes

- Prefer a real device (`adb devices`)
- `waitFor` works for `text` / `target`; `urlContains` / `loadState` are web-only
- Notification shade is collapsed after wake/launch so tiles do not steal taps
- ScreenBridge (`../ScreenBridge`, prefer `:3210` adb-control): wire via `--screenbridge` / `UTA_SCREENBRIDGE_URL`
- Browser preview + action flashes live in `apps/cli/src/androidPreview.ts` (composition root only)
- HTTP client + flavor detection live in `packages/adapter-android/src/screenBridge.ts`
- Wi-Fi: `--wifi host[:port]` (signaling HTTP or local `adb tcpip`+`connect` for adb-remote)

## Skills

- `SkillStore` (`.uta/skills.json`): verified (app, step, screen) → action sequence
- Prefer recovery scroll-hunts for labels in the step text before giving up
- Do not hardcode product-specific IDs or defect labels into production logic
