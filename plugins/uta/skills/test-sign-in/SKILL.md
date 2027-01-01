---
name: test-sign-in
description: Test sign-in, sign-out, sessions and protected pages. Use when a flow needs an account, a login blocks the test, or access rules must be checked.
---

# Testing sign-in and access

A person types passwords and one-time codes, never the agent. On the web use `human_takeover`, or start from a
saved login (`--storage-state`). If neither is possible, report the test as blocked and say what is needed.

1. Open a protected page while signed out. It must lead to sign-in and show none of its content, not even briefly.
2. Submit the sign-in form empty, then with an unknown `someone@example.com` and a made-up password. The message
   must not reveal whether the account exists. Do not repeat wrong attempts on a real account: it may get locked.
3. After a real sign-in, the app must return to the page first asked for.
4. Reload. The session must survive.
5. Sign out, then press back. Private content must not be usable.
6. With a normal account, open an address meant for an administrator. Hiding the button is not enough: the page
   itself must refuse.

Never bypass a CAPTCHA. It is a stop, not a step.

Next: [[test-forms]] for the registration form, [[triage-failure]] when access is refused unexpectedly.
