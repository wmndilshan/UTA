# Universal Testing Agent (UTA)

Autonomous QA agent for **Web (Playwright)**, **Android (ADB + UiAutomator)**, and **iOS (idb)**.

UTA observes a real UI, plans actions, admits them against policy, executes through a platform driver, and verifies outcomes with deterministic assertions. Optional LLMs fill gaps that plain-language parsing cannot; the agent still runs without any API key for deterministic steps.

```text
observe → plan → admit → approve → execute → verify
```

Unverified expectations yield `INCOMPLETE`, never `PASSED`. Destructive risk cannot be lowered by a model.

---

## Features

- **Multi-platform drivers** — web, Android (primary mobile path), iOS (driver present; live wiring needs macOS)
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
- iOS: macOS + `idb` (optional; fail-closed on Linux)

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
packages/core            Domain + ports (zod). No I/O.
packages/adapter-web     Playwright DeviceDriver
packages/adapter-android ADB + UiAutomator DeviceDriver
packages/adapter-ios     idb DeviceDriver (fail-closed without client)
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
pnpm check          # typecheck + arch + tests
```

---

## Platform status

| Platform | Status |
|---|---|
| Web (Chromium / Chrome) | Production path — fixtures and live sites |
| Android (adb) | Primary mobile path — UiAutomator, gestures, crash/ANR, recovery |
| iOS (idb) | Driver present; live client wiring needs macOS — fail-closed by default here |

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
