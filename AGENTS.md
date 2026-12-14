# Universal Testing Agent — guide for coding agents

## Layout

```text
apps/cli                 composition root + CLI (`pnpm uta`)
apps/mcp                 MCP stdio server (`pnpm mcp`)
packages/core            domain + ports (zod). No I/O.
packages/adapter-*       DeviceDriver implementations (web / android / ios)
packages/control-plane   LangGraph spine, explore, autonomy, defects
packages/testgen         case store, generators, exporters
packages/code-intel      tree-sitter scan + impact
packages/llm             provider models + JSON calls + metrics
packages/gateway         transport-free tool catalogue
packages/reporting       artifacts + HTML / JUnit / JSON reports
fixtures/                sample cases, web fixture, Android AUT source
testcases/               product cases (YAML/JSON)
```

## Layer rules (enforced)

Run `pnpm lint:arch`.

- `core` is pure (no Playwright, LangChain, adapters)
- Adapters depend only on `core`
- Only `apps/*` may construct adapters
- Packages never import `apps`
- No cycles

| Kind of change | Put it in |
|---|---|
| Action / Assertion / Observation shapes | `packages/core` |
| Playwright / adb / idb behaviour | matching `packages/adapter-*` |
| Plan / admit / verify / recover | `packages/control-plane` |
| Explore / autonomy / defects | `packages/control-plane/src/autonomy/` or `defects/` |
| New MCP/CLI tool | `packages/gateway` (then apps pick it up) |
| Wiring a driver | `apps/cli/src/compose.ts` only |

## Commands

```bash
pnpm install
pnpm check          # typecheck + lint:arch + tests
pnpm test:unit
pnpm uta run <case> -p web --url … --headed
pnpm uta autonomous-test -p android --serial … --package …
pnpm mcp
```

## Env knobs

| Variable | Purpose |
|---|---|
| `UTA_PROVIDER` | Force provider when several keys exist |
| `UTA_MODEL_FAST` / `_STRONG` / `_VISION` | Pin `provider:model` |
| `UTA_FORCE_GROUNDING=1` | Set-of-marks every plan step |
| `UTA_GROUNDING_IMAGES=0` | Never send grounding PNGs to the model |
| `UTA_ALLOW_PRIVATE_URLS` | Allow private hosts in urlGuard |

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
