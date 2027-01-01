---
name: test-mobile
description: Test what only phones do - back button, permissions, keyboard covering fields, leaving and returning to the app, slow or lost network, long text and large font.
---

# Testing on a phone

1. Back: from each screen one press goes one level up, and never loses typed data without asking.
2. Keyboard: with it open, the active field and the submit button must be reachable by scrolling.
3. Leave and return: open another app and come back. The same screen and its data must still be there.
4. Permissions: refuse once. The app must explain and still work where the permission is not needed.
5. Loading: a screen that waits must show that it does. Read it again before reporting it as empty.
6. Labels: an icon button without a name cannot be used with a screen reader. Report it once per screen.

Changing the phone's network, font size or other system settings affects its owner. Ask first and put it back.

If a tap seems to do nothing, look again before tapping twice: on a slow phone the second tap hits the next screen.

Next: [[test-forms]], [[test-lists]], [[triage-failure]].
