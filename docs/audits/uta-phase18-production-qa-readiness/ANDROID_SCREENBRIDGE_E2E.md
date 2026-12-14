# Android + ScreenBridge E2E (Phase 18)

## Environment

- Device: TECNO KL4 / Android 14 / serial `129305554R004031`
- Fixture: `com.uta.phase16.fixture`
- ScreenBridge: `npm run adb-control` → `http://127.0.0.1:3210`

## Commands

```bash
# Preview + local adb actions (recommended default)
UTA_FORCE_GROUNDING=1 pnpm uta autonomous-test -p android \
  --package com.uta.phase16.fixture \
  --serial 129305554R004031 \
  --screenbridge http://127.0.0.1:3210 \
  --preview \
  --objective "Explore this Android app, generate grounded functional tests, execute them, and find defects" \
  --max-actions 45 --max-cases 5 --max-time 240000 --json

# Optional: route taps through ScreenBridge HTTP (pixel coords)
... --bridge-input
```

## H1 Preview

Verified headed Chromium opens `http://127.0.0.1:3210/` (stderr: `browser preview → http://127.0.0.1:3210/`). Soft-fails if Playwright Chromium missing so autonomy continues.

## H2–H3 Grounding / flashes

Set-of-marks overlays + action flashes implemented in `androidPreview.ts`. Enabled with `UTA_FORCE_GROUNDING=1`.

## H4 Bridge input bugfix

adb-remote `planInput` expects **pixels**, not normalized 0..1. Early runs failed with `Tap 0.5,0.201875 is outside 720x1600`. Fixed to `tapPixels(center)`. Bridge input is **opt-in** (`--bridge-input` / `UTA_BRIDGE_INPUT=1`).

## Primary evidence (preview + adb actions)

`evidence/android-screenbridge-autonomous.summary.json`

| Metric | Value |
|---|---|
| objectiveCompleted | true |
| screens | 8 |
| features | 4 |
| executed | 5/5 passed |
| defects | 10 observations → 4 unique (dup 0.60) |
| schedule | 5 queued, reserve ~17s |
| preview | yes |

## Bridge-input verification (after pixel fix)

Evidence: `evidence/android-bridge-input-autonomous.summary.json`

| Metric | Value |
|---|---|
| objectiveCompleted | true |
| screens | 8 |
| executed | 4/4 passed |
| defects | 7 → 3 unique |
| ScreenBridge tap smoke | `input tap 360 400` ok |

## Wi-Fi

Device already listed as `192.168.1.5:5555`. Automatic USB→Wi-Fi switch is **not** performed unless `--wifi` is explicit.

### Wi-Fi autonomous E2E (2026-12-14)

Command used wireless serial directly (USB unplugged):

```bash
pnpm uta autonomous-test -p android \
  --package com.uta.phase16.fixture \
  --serial 192.168.1.5:5555 \
  --screenbridge http://127.0.0.1:3210 --preview ...
```

Evidence: `evidence/android-wifi-autonomous.summary.json`

| Metric | Value |
|---|---|
| transport | wifi (`192.168.1.5:5555`) |
| objectiveCompleted | true |
| screens | 8 |
| executed | 4/4 passed |
| defects | 7 → 3 unique |
| preview | `browser preview → http://127.0.0.1:3210/` |

