# Universal Testing Agent (UTA)

Autonomous QA agent for **OpenAPI/Swagger APIs**, **Web (Playwright)**, **Android (ADB + UiAutomator)**, and **iOS (idb)**.

For APIs, UTA discovers operations, generates seeded tests, executes real HTTP workflows, checks contracts and business invariants, investigates defects, and writes replayable regressions. For UI targets, UTA observes the screen, plans actions, admits them against policy, executes through a platform driver, and verifies outcomes with deterministic assertions. Optional LLMs fill gaps that plain-language parsing cannot; the agent still runs without any API key for deterministic steps.

```text
observe → plan → admit → approve → execute → verify
```

Unverified expectations yield `INCOMPLETE`, never `PASSED`. Destructive risk cannot be lowered by a model.

---

[Architecture and migration](docs/architecture/overview.md) · [Contributing](CONTRIBUTING.md) · [Qualification evidence](docs/evaluation/qualification-status.md)

## Features

- **Specification-driven API QA** — OpenAPI 3.x / Swagger 2.0 discovery, seeded positive/negative/boundary/property tests, stateful CRUD and business workflows, auth and pagination checks, defect reproduction, RED/GREEN regression replay
- **Multi-platform drivers** — web, Android (primary mobile path), iOS (live on macOS with `idb`; fail-closed elsewhere)
- **Trusted control loop** — LangGraph spine with risk policy and human-in-the-loop
- **YAML / JSON test cases** — plain-language steps or structured Action IR
- **Autonomous sessions** — explore, generate grounded cases, execute, attribute defects
- **Code intelligence** — tree-sitter scan and impact-aware planning
- **MCP + CLI** — same tool catalogue over stdio (`pnpm mcp`) or terminal (`pnpm uta`)
- **Honest reports** — HTML / JSON / JUnit under `.runs/`

---

## Requirements

- Node.js **≥ 20**
- [pnpm](https://pnpm.io/)
- Web: Chromium/Chrome (Playwright)
- Android: `adb` and a connected device/emulator
- iOS: macOS + `idb` on `PATH` (optional; every capability is fail-closed on other hosts)

---

## Install

```bash
pnpm install

# Web browser (Playwright)
node node_modules/playwright/cli.js install --only-shell chromium
# or use an installed Chrome channel: --channel chrome
```

Copy env template if you want optional models:

```bash
cp .env.example .env
```

---

## Quick start

### API

```bash
# Inspect an OpenAPI/Swagger contract without calling the API
pnpm uta api inspect --spec ./openapi.yaml

# Read-only contract, validation, boundary and consistency tests
pnpm uta api run --spec ./openapi.yaml --url https://staging.example.com \
  --objective "Test registration, orders, authorization and pagination" \
  --max-requests 100 --max-test-cases 50

# Run an autonomous API session with a natural-language objective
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

The MCP equivalent is `autonomous_test` with the following arguments.

```json
{
  "target": { "platform": "api", "baseUrl": "http://127.0.0.1:5000", "specification": "openapi.yaml" },
  "objective": "Verify API validation and pagination",
  "maxActions": 150,
  "maxTestCases": 100
}
```

API sessions map actions to HTTP requests and cases to generated tests. Use `UTA_WORKSPACE_ROOT` for MCP spec resolution. The session writes `autonomous-report.json` beside the SDK report. A completed engine run may still have failures, skipped checks or uncovered operations. The session returns FAILED for failed tests or confirmed defects and INCOMPLETE for unresolved coverage. A zero CLI session exit requires PASSED.

For authentication, roles, extra origins and default budgets, use `api run --config <file>` with a file like this one.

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
```

### Android (USB)

```bash
adb devices

pnpm uta run fixtures/cases/android-settings.yaml \
  -p android \
  --package com.android.settings \
  --serial <device-serial>
```

### Android + ScreenBridge (browser preview / Wi-Fi)

UTA can drive the phone through [ScreenBridge](../ScreenBridge) so you see a live browser preview, set-of-marks visual grounding, and action flashes while the agent runs. Prefer the ADB control server on **:3210** for taps and screencap frames.

```bash
# In ../ScreenBridge
npm run adb-control   # http://127.0.0.1:3210

# USB + headed browser preview + bridge input + visual grounding
UTA_FORCE_GROUNDING=1 pnpm uta run fixtures/cases/android-settings.yaml \
  -p android \
  --package com.android.settings \
  --serial <device-serial> \
  --screenbridge http://127.0.0.1:3210 \
  --preview

# USB → Wi-Fi (phone IP), then keep testing wirelessly
pnpm uta autonomous-test -p android \
  --package com.example.app \
  --serial <usb-serial> \
  --screenbridge http://127.0.0.1:3210 \
  --wifi 192.168.1.40 \
  --preview \
  --objective "Explore this Android app with the browser preview open"
```

Flags: `--screenbridge`, `--preview` / `--no-preview`, `--bridge-input`, `--wifi host[:port]`, `--screenbridge-token`. Env: `UTA_SCREENBRIDGE_URL`, `UTA_ANDROID_PREVIEW=1`, `UTA_BRIDGE_INPUT=1`, `UTA_ANDROID_WIFI`, `ADB_CONTROL_TOKEN`.

### Autonomous testing

```bash
pnpm uta autonomous-test -p web --url http://127.0.0.1:4173 \
  --objective "Explore the app, generate functional tests, and verify important workflows"

pnpm uta autonomous-test -p android \
  --serial <device-serial> \
  --package com.example.app \
  --objective "Explore this Android app and execute functional tests"
```

Budgets: `--max-actions`, `--max-cases`, `--max-time`, `--max-llm-calls`, `--max-cost <usd>`. A session
stops before the next case once one is reached and says which (`stoppingReason`).

A session writes its evidence under `.runs/<run>/session/`: `reports/index.html` links the per-case
`report.html` pages, and `reports/junit.xml` holds every executed case for CI. `budgetUsage.estimatedCostUsd`
is the summed LLM spend of the executed cases.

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

---

## Project layout

```text
apps/cli                 CLI composition root (`pnpm uta`)
apps/mcp                 MCP stdio server (`pnpm mcp`)
packages/api-testing-agent OpenAPI/Swagger API test engine (standalone SDK, no UTA imports)
packages/core            Domain + ports (zod). No I/O.
packages/adapter-web     Playwright DeviceDriver
packages/adapter-android ADB + UiAutomator DeviceDriver
packages/adapter-ios     idb DeviceDriver (live with `idb` on macOS, fail-closed elsewhere)
packages/control-plane   LangGraph spine, autonomy, defects, runner
packages/testgen         Case store, generators, exporters
packages/code-intel      Tree-sitter scan + impact
packages/llm             Provider models + JSON calls + metrics
packages/gateway         Transport-free tool catalogue
packages/reporting       Artifacts + HTML / JUnit / JSON reports
fixtures/                Sample cases, web fixture, Android AUT source
testcases/               Your product cases (YAML/JSON)
```

**Layer rules** (enforced by `pnpm lint:arch`):

- `core` is pure (no Playwright, LangChain, or adapters)
- Adapters depend only on `core`
- Only `apps/*` may construct adapters
- Packages never import `apps`

See [AGENTS.md](AGENTS.md) for coding-agent guidance.

---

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

---

## Control loop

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
| Skills | Verified steps stored under `.uta/` and replayed when screens match |

---

## Models (optional)

Without keys, deterministic steps still run.

| Variable | Purpose |
|---|---|
| `ANTHROPIC_API_KEY` / `OPENAI_API_KEY` / `GOOGLE_API_KEY` / `DEEPSEEK_API_KEY` | Provider credentials |
| `UTA_PROVIDER` | Force provider when several keys exist |
| `UTA_MODEL_FAST` / `UTA_MODEL_STRONG` / `UTA_MODEL_VISION` | Pin `provider:model` |
| `UTA_FORCE_GROUNDING=1` | Set-of-marks grounding on every plan step |
| `UTA_GROUNDING_IMAGES=0` | Text mark map only (no PNGs to the model) |
| `UTA_ALLOW_PRIVATE_URLS=1` | Allow private/localhost hosts in URL guard |

Defaults and more knobs: [`.env.example`](.env.example).

---

## Development

```bash
pnpm install
pnpm typecheck
pnpm lint:arch
pnpm test:unit
pnpm check          # typecheck + arch + every deterministic test (offline, no API spend)
```

`pnpm check` is the default gate: unit tests plus the browser tests that run against local fixtures (Chromium required). It makes no network calls except to loopback, and it never runs the suites that cost money or need extra inputs:

| Command | Runs | When it is blocked |
|---|---|---|
| `pnpm test:benchmark` | Ground-truth defect benchmarks | Fails with `[BLOCKED]` if a ground-truth file in `fixtures/` is missing |
| `pnpm test:live` | Tests that call the paid OpenAI API | Fails with `[BLOCKED]` if `OPENAI_API_KEY` is not set |
| `pnpm check:all` | Every gate in turn, each one reported | — |

---

## Platform status

| Platform | Status |
|---|---|
| API (OpenAPI / Swagger) | Seeded HTTP workflows, contract/business oracles, reports and regression replay |
| Web (Chromium / Chrome) | Local Chromium workflows verified, broad autonomous coverage remains partial |
| Android (adb) | Primary mobile path — UiAutomator, gestures, crash/ANR, recovery |
| iOS (idb) | Live on macOS with `idb` on `PATH`; fail-closed on other hosts. Not yet verified on a real simulator from this repo |

### Known limits

- Swift grammar on Node 24: run with `--liftoff-only` (CLI scripts already do)
- Android `input text` / digit entry is ASCII-oriented
- Closed shadow roots are invisible; limited iframe depth on web

---

## Configuration tips

```bash
# Cases and run directories
export UTA_CASES_DIR=testcases
export UTA_RUNS_DIR=.runs
export UTA_STATE_DIR=.uta

# Default Android serial
export ANDROID_SERIAL=<device-serial>
```

CLI flags always override env defaults.
