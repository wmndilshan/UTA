---
name: uta-testing
description: Test or explore a running web app, Android app or HTTP API with UTA. Use when asked to try an app like a person would, check a flow on a phone or in a browser, record a test case, test an API from its OpenAPI file, or find and reproduce bugs.
---

# Testing with UTA

The `uta` MCP server drives real targets. Read screens before acting, and report only what a tool result shows.

## Use an app like a person

1. `device_observe` with `grounded: true` and `restart: true`. The target is
   `{"platform":"android","packageName":"...","serial":"..."}` or `{"platform":"web","baseUrl":"..."}`.
   You get the picture with numbered boxes, the numbers' labels, and the element list.
2. `device_act` with `mark: <number>` to tap, plus `text` to type. Use `action` for anything else:
   `{"type":"back"}`, `{"type":"scroll","direction":"down"}`.
3. Every result is the new screen with new numbers. Never reuse a number from an earlier picture.
4. `device_stop` when finished.

Add `readOnly: true` when the data must not change. UTA refuses destructive actions and password or
OTP entry here; do not work around that, ask the person.

## Know how before you start

`skill_find` with the task returns the playbook to follow: [[test-forms]], [[test-lists]], [[test-search]],
[[test-sign-in]], [[test-mobile]] or [[triage-failure]]. `memory_search` (with `repositoryId` set to the package
name or web origin) returns notes from earlier runs, and `app_route` the way to a screen seen before. Both can be
out of date: use them to find your way, never as proof.

## Write a test case

Do the flow once as above. After each meaningful action call `device_check` with text that proves it
worked, preferring text that a broken app would not show. Then `record_case`, and prove the recording
with `run_case`. A case that has not been replayed is not finished.

## Phone over Wi-Fi

With the phone on USB run `uta wifi`, or set `"wifi":"auto"` in the target. The person may have to accept
a prompt on the phone. The port stays open to the network until `uta wifi --off --serial <host:port>`.

## Test an API

`api_run_tests` with `baseUrl` and `specification` (a path inside the workspace). It sends only reads
unless `includeMutations` is true; ask before setting that, and never against production.
After a fix, `api_replay` with the run id shows whether the defect is gone.

Before calling a finding a bug, check that the server runs the current code: an old build reports old bugs.

## Reading results

- `INCOMPLETE` means not verified. Never report it as a pass.
- A `CONFIRMED` finding reproduced; `SUSPECTED` did not or was not retried.
- Name the run id or report path so the person can open the evidence.

`uta studio` opens the same features as an app for the person.
