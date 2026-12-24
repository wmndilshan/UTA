# Android + ScreenBridge Qualification — Phase 19 (Stage 6: BLOCKED)

## Verdict

**BLOCKED — no real Android execution was possible on this host.** No Android claim in Phase 19
rests on a substitute. Real-device autonomous testing, ScreenBridge preview/grounding/AI actions,
Android defect replication and Android RED/GREEN regression were **not** executed and are not
reported as passed. The emulator/scripted driver route was deliberately not taken as a
replacement for the specified physical device.

## Host check performed at evaluation time

Raw log: `.runs/phase19/stage6/android-host-check.txt` (2026-12-24T22:55:59+05:30).

| Check | Result |
|---|---|
| Battery of the requested device over USB | `adb devices -l` → **empty list** (`/home/wmndilshan/Android/Sdk/platform-tools/adb`) |
| Wireless debugging discovery | `adb mdns services` → empty list |
| Requested Wi-Fi ADB endpoint `192.168.1.5:5555` | TCP connect → **`No route to host`** (host is `192.168.1.4/24` on `enp3s0`; the host has a `/24` route but the device did not answer ARP) |
| ScreenBridge service | `curl http://127.0.0.1:3210/` → `Connection refused` (no listener). The `../ScreenBridge` directory exists on this machine, but no service was running or reachable |
| Physical-device serial `129305554R004031` | not attached |
| AVDs | `~/.android/avd` does not exist; `emulator -list-avds` prints nothing; `ANDROID_HOME`/`ANDROID_SDK_ROOT` unset |
| Emulator prerequisites | `/dev/kvm` exists, SDK `emulator`, `sdkmanager`, `avdmanager` are installed, but no AVD exists |

Decision on the two possible workarounds:

- **Creating an AVD in the user's Android SDK was not authorized** and would not have been the
  requested physical TECNO KL4 device; it would turn a hardware result into a fixture result.
  Not done.
- **Enabling or switching Wi-Fi ADB** was not authorized for this network/device and was
  impossible anyway (no route); nothing was enabled, paired or connected. No personal Android
  applications were touched.

## What *was* verified about the Android/ScreenBridge code (contract level only)

These are deterministic unit tests, not device evidence:

- `packages/adapter-android/test/screenBridge.test.ts` (3 tests): `isWirelessSerial` detects
  `host:port`; `ScreenBridgeClient` detects `adb-remote` and signaling flavors and selects a
  device; bare WebRTC `/api/status` without ADB routes is rejected.
- `packages/adapter-android/test/uiautomator.test.ts`, `adbErrors.phase16.test.ts`,
  `mobileCrash.phase16.test.ts`: UI Automator dump parsing, ADB error classification, crash
  signals.
- `apps/cli/src/androidPreview.ts` (composition root only): browser preview and action flashes.
- `packages/adapter-android/src/screenBridge.ts` (HTTP client + flavor detection) and
  `packages/adapter-android/src/deviceCapabilities.ts` (capability truthfulness: unsupported
  actions are not advertised as live).
- `packages/adapter-android/test/...` all pass inside `pnpm check`
  (`.runs/phase19/baseline/check-after.log`).

All of the above is classified **CONTRACT_TESTED_ONLY** in the capability matrix; Android
runtime rows are **BLOCKED**.

## Commands that were prepared but not run

Once a device is reachable, the intended live commands are (not executed in this phase):

```bash
adb devices -l
# USB serial 129305554R004031 (or authorized Wi-Fi 192.168.1.5:5555 from the same /24):
pnpm uta autonomous-test -p android --serial 129305554R004031 \
  --package com.uta.phase16.fixture --objective "<objective>"
# With ScreenBridge running and wired to adb-control on :3210:
pnpm uta autonomous-test -p android --serial 129305554R004031 \
  --package com.uta.phase16.fixture --screenbridge http://127.0.0.1:3210 \
  --preview --no-bridge-input --objective "<objective>"
```

(`--bridge-input` stays opt-in, per the directive.)

## What would unblock Stage 6

1. The physical device attached over USB (`adb devices -l` shows `129305554R004031`), **or** the
   device and host on the same authorized network with Wi-Fi ADB reachable at
   `192.168.1.5:5555` (setting it up requires explicit authorization for that network/device).
2. ScreenBridge running at `http://127.0.0.1:3210` (or `--screenbridge <url>` / `UTA_SCREENBRIDGE_URL`)
   with its ADB-control endpoint attached to the device.
3. An explicitly authorized, disposable test application package (e.g. `com.uta.phase16.fixture`).

## Impact on Phase 19 outcomes

- Milestone F (real Android QA), the Android parts of Milestone G (ScreenBridge), Milestone H/I/J
  for Android, `REAL_E2E_VERIFIED` rows for Android in
  `CROSS_PLATFORM_CAPABILITY_MATRIX.md`, and the controlled-pilot Android scope are **blocked**,
  not failed.
- All independent Web, API, CLI/MCP, scoring, reliability, HITL and reporting milestones
  continued and are reported separately.
- iOS remains **BLOCKED / UNSUPPORTED on Linux** (no macOS/iOS runtime on this host; `idb`
  provider fails closed by design; no iOS claim is made).
