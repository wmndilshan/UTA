---
name: triage-failure
description: Decide whether an unexpected result is an app defect, a test mistake or an environment problem, reproduce it, and write it up. Use before reporting any bug.
---

# From surprise to finding

1. Read the screen again after a short wait. Slow is not broken.
2. Look at the signals: failed requests, console errors, a crash, a blocker such as a login or CAPTCHA.
   - The server cannot be reached, or another app is in front: environment. Report it as blocked.
   - The control exists under another name or place: the test is wrong. Fix the test.
3. Start again from the first screen and repeat the steps. Once is suspected, twice is reproduced.
4. Shorten it: leave out steps until it stops failing.
5. Find the promise it breaks: a label in the app, its documentation, the API contract, or two places that
   disagree. Without one, write it as an observation or a question.
6. Check that the app runs the current build. An old build reports old bugs.

Write: steps, what was expected and why, what happened, how often, and the run id.

`web_search` helps when the promise comes from a framework or a standard. Search for the public behaviour only.

Next: the playbook of the area under test: [[test-forms]], [[test-lists]], [[test-search]], [[test-sign-in]], [[test-mobile]].
