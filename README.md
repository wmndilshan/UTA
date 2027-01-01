# Universal Testing Agent (UTA)

Autonomous QA agent for **OpenAPI/Swagger APIs**, **Web (Playwright)**, **Android (ADB + UiAutomator)**, and **iOS (idb)**.

For APIs, UTA discovers operations, generates seeded tests, executes real HTTP workflows, checks contracts and business invariants, investigates defects, and writes replayable regressions. For UI targets, UTA observes the screen, plans actions, admits them against policy, executes through a platform driver, and verifies outcomes with deterministic assertions. Optional LLMs fill gaps that plain-language parsing cannot; the agent still runs without any API key for deterministic steps.

```text
observe → plan → admit → approve → execute → verify
```

Unverified expectations yield `INCOMPLETE`, never `PASSED`. Destructive risk cannot be lowered by a model.

**Documentation:** [Docs index](docs/README.md) · [Architecture](docs/architecture/overview.md) · [Semantic grounding](docs/architecture/semantic-grounding.md) · [Contributing](CONTRIBUTING.md) · [Qualification evidence](docs/evaluation/qualification-status.md)

## Contents

- [Features](#features)
- [Repository layout](#repository-layout)
- [Requirements](#requirements)
- [Install](#install)
- [Quick start](#quick-start)
- [Test case format](#test-case-format)
- [Control loop and safety](#control-loop-and-safety)
- [Models and configuration](#models-and-configuration)
- [Development and quality gates](#development-and-quality-gates)
- [Evaluation and benchmarks](#evaluation-and-benchmarks)
- [Documentation](#documentation)
- [Platform status and limits](#platform-status-and-limits)
- [Contributing](#contributing)

## Features

- **Specification-driven API QA** — OpenAPI 3.x / Swagger 2.0 discovery, seeded positive/negative/boundary/property tests, stateful CRUD and business workflows, auth and pagination checks, defect reproduction, RED/GREEN regression replay
- **Multi-platform drivers** — web, Android (primary mobile path), iOS (live on macOS with `idb`; fail-closed elsewhere)
- **Trusted control loop** — LangGraph spine with risk policy and human-in-the-loop
- **YAML / JSON test cases** — plain-language steps or structured Action IR
- **Autonomous sessions** — explore, generate grounded cases, execute, attribute defects
- **Semantic collection grounding** — identifies records in tables, card lists and recycled Flutter lists by observed identity, probes a detail, learns which listing values it repeats, verifies records, and reports every failure with a taxonomy that keeps agent limitations apart from application defects
- **Code intelligence** — tree-sitter scan and impact-aware planning
- **MCP + CLI** — same tool catalogue over stdio (`pnpm mcp`) or terminal (`pnpm uta`)
- **Honest reports** — HTML / JSON / JUnit under `.runs/`

## Repository layout

```text
bin/uta.mjs                `uta` command: the CLI, and the MCP server as `uta mcp`
apps/
  cli/                    CLI composition root (`pnpm uta`)
  mcp/                    MCP stdio server (`pnpm mcp`)
packages/
  api-testing-agent/      OpenAPI/Swagger API test engine (standalone SDK, no UTA imports)
  core/                   Domain + ports (zod); no I/O
  adapter-web/            Playwright DeviceDriver
  adapter-android/        ADB + UiAutomator DeviceDriver
  adapter-ios/            idb DeviceDriver (live with `idb` on macOS, fail-closed elsewhere)
  control-plane/          LangGraph spine, autonomy, defects, runner
  testgen/                Case store, generators, exporters
  code-intel/             Tree-sitter scan + impact
  llm/                    Provider models + JSON calls + metrics
  gateway/                Transport-free tool catalogue
  reporting/              Artifacts + HTML / JUnit / JSON reports
  tools/                  Workspace, command, memory and API adaptation tools
docs/                     Architecture, development, evaluation and archived audits
eval/defect-benchmark/    Frozen controlled defect benchmark (apps, evaluator, harness)
plugins/uta/              Claude Code plugin (MCP server + testing skill)
fixtures/                 Sample cases, web fixture apps, workspace/API fixtures, Android fixtures
scripts/                  Repository maintenance scripts (`check:all`)
testcases/                Product test cases (YAML/JSON)
```

Layer rules enforced by `pnpm lint:arch`:

- `core` is pure (no Playwright, LangChain, or adapters)
- Adapters depend only on `core`
- `api-testing-agent` stays independent of UTA imports; `@uta/tools` adapts its public SDK
- Only `apps/*` may construct adapters
- Packages never import `apps`, and there are no dependency cycles

See [AGENTS.md](AGENTS.md) for coding-agent guidance and [docs/architecture/overview.md](docs/architecture/overview.md) for package boundaries.

## Requirements

- Node.js **≥ 20**
- [pnpm](https://pnpm.io/)
- Web: Chromium/Chrome (Playwright)
- Android: `adb` and a connected device
- iOS: macOS + `idb` on `PATH` (optional; every capability is fail-closed on other hosts)

## Install

```bash
pnpm install
node node_modules/playwright/cli.js install --only-shell chromium   # or use --channel chrome
cp .env.example .env                     # only needed for optional model access
```

## Quick start

### API

```bash
# Inspect an OpenAPI/Swagger contract without calling the API
pnpm uta api inspect --spec ./openapi.yaml

# Read-only contract, validation, boundary and consistency tests
pnpm uta api run --spec ./openapi.yaml --url https://staging.example.com \
  --objective "Test registration, orders, authorization and pagination" \
  --max-requests 100 --max-test-cases 50

# Autonomous API session driven by a natural-language objective
pnpm uta autonomous-test -p api --spec ./openapi.yaml --url http://127.0.0.1:5000 \
  --objective "Verify API validation and pagination" --max-actions 150 --max-cases 100

# Explicitly authorized CRUD/workflow tests on a disposable test environment
pnpm uta api run --spec ./openapi.yaml --url http://127.0.0.1:5000 \
  --environment test --allow-mutations --max-requests 500

# Read a stored report and replay its regressions after a fix
pnpm uta api report --run-id <run-id>
pnpm uta api replay --run-id <run-id> --url http://127.0.0.1:5000
```

API runs default to read-only mode. On disposable non-production targets, use `--allow-mutations` for `api run` and `api replay`, or `--api-mutations` for `autonomous-test -p api`. Local specs must be inside `--workspace` (the current directory by default); remote specs must share an authorized origin. Artifacts include `report.html`, `report.json`, `junit.xml`, `findings.json`, `coverage.json`, redacted history, and regressions under `.runs/api/<run-id>/`.

The MCP equivalent is `autonomous_test` with the following arguments:

```json
{
  "target": { "platform": "api", "baseUrl": "http://127.0.0.1:5000", "specification": "openapi.yaml" },
  "objective": "Verify API validation and pagination",
  "maxActions": 150,
  "maxTestCases": 100
}
```

API sessions map actions to HTTP requests and cases to generated tests. Use `UTA_WORKSPACE_ROOT` for MCP spec resolution. The session writes `autonomous-report.json` beside the SDK report. A completed engine run may still have failures, skipped checks or uncovered operations. The session returns `FAILED` for failed tests or confirmed defects and `INCOMPLETE` for unresolved coverage. A zero CLI session exit requires `PASSED`.

For authentication, roles, extra origins and default budgets, use `api run --config <file>`:

```yaml
target: { baseUrl: http://127.0.0.1:5000, environment: test, mode: read-only }
auth: { type: bearer, tokenEnv: API_TOKEN }
network: { allowLoopback: true, requestTimeoutMs: 10000 }
defaults: { maxRequests: 300, maxTestCases: 200 }
```

Credential values stay in environment variables. The same `api_discover_routes`, `api_run_tests`, `api_get_report`, and `api_replay` tools are available through `pnpm uta tool call` and MCP.

### Web

```bash
# Local fixture server
node fixtures/web/server.mjs 4173

# Run sample cases
pnpm uta run fixtures/cases/web-login.yaml -p web --url http://127.0.0.1:4173 --channel chrome
pnpm uta run fixtures/cases/web-features.yaml -p web --url http://127.0.0.1:4173 --channel chrome --uploads-dir fixtures/uploads

# Autonomous collection walk-through against the generic fixture console
node fixtures/web/server.mjs 4173
pnpm uta autonomous-test -p web --url http://127.0.0.1:4173/collections-app.html \
  --objective "Inspect the first 2 records and verify their details"
```

### Android (USB)

```bash
adb devices

pnpm uta run fixtures/cases/android-settings.yaml \
  -p android \
  --package com.android.settings \
  --serial <device-serial>
```

### UTA Studio

```bash
pnpm uta agent "find an offer, open it and check its price" -p web --url https://example.com --read-only
pnpm uta studio -p android --package com.example.app   # or: -p web --url http://127.0.0.1:3000
```

Opens a local app (the command prints its link) with four pages:

- **Device** — the live phone or browser screen with a number on every usable element. Click the picture or the list to act, type into fields, and switch a phone to Wi-Fi.
- **Record a test** — what you do is recorded. Add checks for text that must be shown, then save a YAML case.
- **Test cases** and **Runs** — replay cases and open their reports.
- **API** — run read-only tests from an OpenAPI file.

It listens on `127.0.0.1` only and needs the printed link. Command, file and git tools are not reachable from it.

### Android over Wi-Fi, preview and visual grounding

These work over plain adb; no helper server is needed.

```bash
pnpm uta wifi                                   # USB → Wi-Fi; prints the host:port serial
pnpm uta run <case> -p android --serial 192.168.1.5:5555 --package com.example.app --preview
pnpm uta autonomous-test -p android --package com.example.app --wifi --preview   # switch and run in one go
pnpm uta wifi --off --serial 192.168.1.5:5555   # close the port again
```

- The first Wi-Fi connection asks for permission on the phone; choose **Always allow**. Until `--off` (or a reboot) the adb port is open to everyone on the network, so use a network you trust.
- `--preview` opens a window with the live phone, the numbered elements and every tap.
- `UTA_FORCE_GROUNDING=1` sends numbered screenshots to the vision model on every planning step.
- The ScreenBridge server remains optional: `--screenbridge http://127.0.0.1:3210` uses its page as the preview, and `--bridge-input` sends taps through it. Env: `UTA_SCREENBRIDGE_URL`, `UTA_ANDROID_PREVIEW=1`, `UTA_BRIDGE_INPUT=1`, `UTA_ANDROID_WIFI`, `ADB_CONTROL_TOKEN`.
- UTA reads the phone's screen through its own small helper (5 KB), which it starts over adb for the length of a run: nothing to install or switch on. If a phone refuses it, UTA says so and uses `uiautomator`, about 3 s per screen instead of 0.4 s.

### Claude Code (MCP and plugin)

```bash
pnpm link --global                     # puts `uta` on PATH, needed by the plugin
claude plugin marketplace add <path to this checkout>
claude plugin install uta@uta
```

The plugin adds the MCP server and a testing skill to every project. Inside this checkout `.mcp.json` already registers the server, so the plugin is not needed here. `uta mcp` starts the same server for any other MCP client. The first start after a reboot can take over a minute; set `MCP_TIMEOUT=120000` if the client gives up.

With `device_observe` and `grounded: true` the client receives the numbered picture itself, acts with `device_act { "mark": 5 }`, verifies with `device_check`, and saves the flow with `record_case`.

### Autonomous testing

```bash
pnpm uta autonomous-test -p web --url http://127.0.0.1:4173 \
  --objective "Explore the app, generate functional tests, and verify important workflows"

pnpm uta autonomous-test -p android \
  --serial <device-serial> \
  --package com.example.app \
  --objective "Explore this Android app and execute functional tests"
```

Budgets: `--max-actions`, `--max-cases`, `--max-time`, `--max-llm-calls`, `--max-cost <usd>`. A session stops before the next case once a budget is reached and reports which one in `stoppingReason`.

Objectives that mention **read-only** (or non-mutating / without modifying) restrict the session to navigation, record opening, detail checks and search/filter typing: write-oriented workflow, CRUD and negative generators and business probes do not run. Collection objectives name records and what to do with them (`Open identifiable records and verify their details`, `Inspect the first 20 offers`); see [Autonomous collection testing](docs/development/collection-testing.md).

A session writes its evidence under `.runs/<run>/session/`: `reports/index.html` links the per-case `report.html` pages, `reports/junit.xml` holds every executed case for CI, and collection objectives add `verified-records.csv` and `autonomous-checkpoint.json`. `budgetUsage.estimatedCostUsd` is the summed LLM spend of the executed cases. Use `--resume-from <checkpoint-file-or-dir>` to continue an interrupted session without repeating completed work.

### Other commands

```bash
pnpm uta smoke   -p web --url http://localhost:3000 --repo ../my-web-app
pnpm uta explore -p android --package com.example.app --max 10 --save
pnpm uta analyze ../my-app
pnpm uta plan    ../my-app
pnpm uta generate -p web --repo ../my-app --story "As a user I can reset my password"
pnpm uta caps -p android --package com.example.app
pnpm mcp   # MCP server on stdio
```

Reports: `.runs/<run>/report.html`, `report.json`, `junit.xml`, screenshots.

## Test case format

```yaml
key: WEB-LOGIN-001
title: Sign in with valid credentials
platforms: [web]
setup: { launch: true, restart: false, reset: false, path: /login }
steps:
  - action: Enter email
    data: qa@example.com
  - action: Type "secret" into Password
  - action: Tap "Sign in" button
    expected: '"Welcome, qa" is displayed'
    expect:
      - { kind: locationMatches, pattern: /dashboard$ }
invariants: [{ kind: noCrash }]
```

A step may use a structured `do:` action (for example `{ type: tap, target: { testId: submit } }`). That skips the planner; a missing element fails the step instead of being re-planned.

Sample cases: `fixtures/cases/`.

## Control loop and safety

```text
setup → observe ─(device locked?)→ deviceGate → person
          ↓
        plan: case do → skill → plain-language parser → model → person
          ↓
        admit: schema, capability, fresh snapshot, risk → policy
          ↓ allow / ask / deny
        execute
          ↓
        verify → advance / recover / guidance
```

| Concern | Behavior |
|---|---|
| Verdict honesty | Unverified expectation → `INCOMPLETE`, never `PASSED` |
| Risk | `readOnly` \| `reversible` \| `destructive` — models cannot lower risk |
| Modes | `auto`, `review-destructive` (default), `step-by-step`, `--allow-destructive` |
| Scope (web) | Navigation limited to base host + `--allow-host` |
| Goal agent | `uta agent "<goal>"` lets a model work through a goal with UTA's own tools. It passes only when a text it checked was on the screen |
| Skills | Verified steps stored under `.uta/` and replayed when screens match. Each also records where it led, so UTA can find its way back to a screen it knows (`app_route`) |
| Playbooks | How to test forms, lists, search, sign-in, phones and failures, in `plugins/uta/skills/`. Add your own as `.uta/skills/<name>/SKILL.md` |
| Memory | `uta agent` keeps one note per goal and app, and recalls the best matches on the next run |
| Web lookup | `web_search` and `web_read` through Exa, when `EXA_API_KEY` is set. Public questions only |
| Collection outcomes | `detail_verified`, `listing_only`, `ambiguous`, `not_selected`, `failed`, each with a failure-taxonomy code; agent limitations are never reported as application defects |

## Models and configuration

Without keys, deterministic steps still run.

| Variable | Purpose |
|---|---|
| `ANTHROPIC_API_KEY` / `OPENAI_API_KEY` / `GOOGLE_API_KEY` / `DEEPSEEK_API_KEY` | Provider credentials |
| `UTA_PROVIDER` | Force provider when several keys exist |
| `UTA_MODEL_FAST` / `UTA_MODEL_STRONG` / `UTA_MODEL_VISION` | Pin `provider:model` |
| `UTA_FORCE_GROUNDING=1` | Set-of-marks grounding on every plan step |
| `UTA_GROUNDING_IMAGES=0` | Text mark map only (no PNGs to the model) |
| `UTA_ALLOW_PRIVATE_URLS=1` | Allow private/localhost hosts in the URL guard |
| `UTA_CASES_DIR` / `UTA_RUNS_DIR` / `UTA_STATE_DIR` | Cases, run artifacts and skills/state directories |

Defaults and more knobs: [`.env.example`](.env.example). CLI flags always override environment defaults.

## Development and quality gates

```bash
pnpm install
pnpm check          # typecheck + lint:arch + every deterministic test (offline, no API spend)
```

`pnpm check` is the default gate. It runs the unit tests and the browser tests that run against local fixtures (Chromium required), makes no network calls except to loopback, and never collects suites that cost money or need authored ground truth:

| Command | Runs | When it is blocked |
|---|---|---|
| `pnpm test:unit` | Unit tests without a browser | — |
| `pnpm test:smoke` | Browser smoke tests against local fixtures | Chromium missing |
| `pnpm test:benchmark` | Ground-truth defect benchmarks | Fails with `[BLOCKED]` if a ground-truth file in `fixtures/` is missing |
| `pnpm test:live` | Tests that call the paid OpenAI API | Fails with `[BLOCKED]` if `OPENAI_API_KEY` is not set |
| `pnpm check:all` | Every gate in turn, each one reported | — |

Do not run `test:live` or `check:all` without explicit approval. Read [Contributing](CONTRIBUTING.md) and [Testing](docs/development/testing.md) before changing tests or fixtures; fixture materialization rules and the benchmark freeze rules are described there and in [Fixtures](docs/development/fixtures.md).

## Evaluation and benchmarks

- [`eval/defect-benchmark/`](eval/defect-benchmark/README.md) — frozen, same-author controlled benchmark: two applications, injected defects with anchored edits, independent differential oracles, and a frozen dataset manifest. `verifyDataset()` proves the inputs still match the freeze; the harness runs isolated trials, scores predictions and proves RED/GREEN regressions. See [Fixtures and benchmarks](docs/development/fixtures.md#defect-benchmark-evaldefect-benchmark).
- [Qualification status](docs/evaluation/qualification-status.md) — local qualification results and reproduction commands.
- [Collection reliability](docs/evaluation/collection-reliability.md) — measured before/after results of semantic collection grounding on the admin dashboard, a Flutter device and the generic web fixture.
- [Archived milestone audits](docs/archive/README.md) — historical records retained for traceability.

## Documentation

| Document | Contents |
| --- | --- |
| [Docs index](docs/README.md) | Map of all documentation |
| [Architecture and migration](docs/architecture/overview.md) | Package boundaries, ownership, migration record |
| [Semantic grounding](docs/architecture/semantic-grounding.md) | Record model, identity precedence, detail verification, failure taxonomy |
| [Collection testing](docs/development/collection-testing.md) | Running and extending autonomous collection verification |
| [Testing](docs/development/testing.md) | Test tiers, deterministic gate, offline guard, benchmark rules |
| [Fixtures](docs/development/fixtures.md) | Fixture suites, materialization, Android fixture app, benchmark dataset |
| [Qualification status](docs/evaluation/qualification-status.md) | Local qualification evidence and reproduction |
| [Collection reliability](docs/evaluation/collection-reliability.md) | Measured before/after reliability results |
| [Archived audits](docs/archive/README.md) | Historical production QA readiness and production qualification records |
| [AGENTS.md](AGENTS.md) | Guidance for coding agents working in this repository |
| [CONTRIBUTING.md](CONTRIBUTING.md) | Development workflow, conventions, review checklist |

## Platform status and limits

| Platform | Status |
|---|---|
| API (OpenAPI / Swagger) | Seeded HTTP workflows, contract/business oracles, reports and regression replay |
| Web (Chromium / Chrome) | Local Chromium workflows verified, broad autonomous coverage remains partial |
| Android (adb) | Primary mobile path — UiAutomator, gestures, crash/ANR, recovery |
| iOS (idb) | Live on macOS with `idb` on `PATH`; fail-closed on other hosts. Not yet verified on a real simulator from this repo |

Known limits:

- Swift grammar on Node 24: run with `--liftoff-only` (package scripts already do)
- Android `input text` / digit entry is ASCII-oriented
- Closed shadow roots are invisible; limited iframe depth on web
- Virtualized/recycled lists expose only their rendered window to collection discovery; records outside the window are not reported as verified
- Positions learned from an unlabelled card layout may not hold on a differently shaped card; such records are reported as failed assertions, not as application defects

## Contributing

Use Node 20 or newer, pnpm and Playwright Chromium. Keep `pnpm check` and `git diff --check` green before committing, never commit secrets or raw runtime evidence, and do not weaken opt-in gates or frozen benchmark labels. See [CONTRIBUTING.md](CONTRIBUTING.md) for the full workflow, commit conventions and review checklist.
