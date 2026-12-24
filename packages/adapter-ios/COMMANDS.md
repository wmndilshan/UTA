# iOS adapter: idb mapping

`IdbDriver` implements observe/act when an `IdbClient` is injected (unit-tested with
`MockIdbClient`). The CLI/MCP composition root (`apps/cli/src/compose.ts`) asks
`idbClientForHost()` for a live `CliIdbClient`: it returns one only on macOS with facebook
`idb` on `PATH`. Anywhere else no client is injected and every capability is `FAIL_CLOSED`,
so `pnpm uta … -p ios` on Linux fails closed with a message saying what is missing.

The capability matrix lists as `IMPLEMENTED` only the actions the driver carries out; every
other action is `NOT_SUPPORTED` up front instead of failing mid-run. `logs` is
`NOT_SUPPORTED`: observations always carry empty signals because idb gives this driver no
crash/log feed.

Process calls live in one `IdbClient` (argument arrays, no shell), mirroring the Swift
agent's `IDBClient`. Requires a booted simulator.

| Action / port call | idb / simctl command | Status with client |
|---|---|---|
| `start` | `idb connect <udid>`; `idb launch <bundleId>` | implemented |
| `observe` | `idb ui describe-all --json --udid <udid>` → `mapDescribeAll` | implemented |
| `screenshot` | `idb screenshot --udid <udid> <file>` (fallback `xcrun simctl io <udid> screenshot`); one temp path per call | implemented |
| `appState` | `idb list-apps --json` (`process_state`) | implemented |
| `tap` | `idb ui tap <cx> <cy>` from element frame centre | implemented |
| `doubleTap` | two `idb ui tap` calls | implemented |
| `longPress` | `idb ui tap --duration <s> <cx> <cy>` | implemented |
| `typeText` | tap field, then `idb ui text "<text>"` (delete × length first when `clear`) | implemented |
| `clearText` | tap field, `idb ui key-sequence` with delete (42) × length | implemented |
| `swipe` / `scroll` | `idb ui swipe x1 y1 x2 y2 --duration 0.3` | implemented |
| `pressKey` | `idb ui key-sequence <hid>` for Enter/Return, Escape, Delete/Backspace, Tab, Space and arrows; a single printable character via `idb ui text`. Other named keys (`Back`, `Home`) → `unsupported` | implemented |
| `waitFor` | polls `idb ui describe-all` for `text` or `target` (visible/hidden); `urlContains` / `loadState` are web-only | implemented |
| `openDeepLink` | `idb open --udid <udid> <url>` | implemented |
| `launchApp` | `idb terminate` then `idb launch <bundleId>` (cold start). `reset` (wiping app data) → `unsupported`: it would need uninstall + reinstall | implemented |
| `terminateApp` | `idb terminate <bundleId>` | implemented |
| `tapPoint` | `idb ui tap <x> <y>` | implemented |
| `back` | no system back on iOS (a screen's own back button is an ordinary `tap`) | not supported |
| `navigate`, tabs, storage, `mockRoute`, `evaluateScript`, … | web-only | not supported |
| crash signal | `idb log --` filtered on the bundle / `xcrun simctl diagnose` | not implemented |

## Live verification

No macOS host is part of this repo's CI. `scripts/verify_macos.sh` checks for Xcode + idb on a
Mac; contract behaviour is covered on every platform by `test/ios.test.ts`.
