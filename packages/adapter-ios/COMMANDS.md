# iOS adapter: planned idb mapping

`IdbDriver` implements observe/act when an `IdbClient` is injected (unit-tested with
`MockIdbClient`). The CLI/MCP composition root currently constructs `new IdbDriver(target)`
**without** a live client, so production paths stay `FAIL_CLOSED` until macOS + idb
wiring is added. This workspace has no Mac/simulator infrastructure; Android is the
primary mobile path.

When a client is wired, process calls belong in one `IdbClient` (argument arrays, no
shell), mirroring the Swift agent's `IDBClient`.

| Action / port call | idb / simctl command | Status without client | Status with client |
|---|---|---|---|
| `start` | `idb connect <udid>`; `idb install <appPath>` if given | FAIL_CLOSED | implemented |
| `observe` | `idb ui describe-all --json --udid <udid>` → `mapDescribeAll` | FAIL_CLOSED | implemented |
| `screenshot` | `idb screenshot --udid <udid> <file>` (fallback `xcrun simctl io <udid> screenshot`) | FAIL_CLOSED | implemented |
| `appState` | `idb list-apps --json` (`process_state`) / foreground check before observing | FAIL_CLOSED | implemented |
| `tap` | `idb ui tap <cx> <cy>` from element frame centre | FAIL_CLOSED | implemented |
| `doubleTap` | two `idb ui tap` calls | FAIL_CLOSED | implemented |
| `longPress` | `idb ui tap --duration <s> <cx> <cy>` | FAIL_CLOSED | implemented |
| `typeText` | tap field, then `idb ui text "<text>"` | FAIL_CLOSED | implemented |
| `clearText` | tap field, `idb ui key-sequence` with delete (42) × length | FAIL_CLOSED | implemented |
| `swipe` / `scroll` | `idb ui swipe x1 y1 x2 y2 --duration 0.3` | FAIL_CLOSED | implemented |
| `pressKey` | `idb ui key <hid-code>` / `idb ui button HOME` | FAIL_CLOSED | implemented |
| `back` | tap the navigation bar back button (no system back on iOS) | FAIL_CLOSED | not implemented |
| `openDeepLink` | `idb open <url>` | FAIL_CLOSED | not implemented |
| `launchApp` | `idb launch <bundleId>`; reset = `idb uninstall` + `install` (destructive) | FAIL_CLOSED | implemented |
| `terminateApp` | `idb terminate <bundleId>` | FAIL_CLOSED | implemented |
| crash signal | `idb log --` filtered on the bundle / `xcrun simctl diagnose` | FAIL_CLOSED | not implemented |
