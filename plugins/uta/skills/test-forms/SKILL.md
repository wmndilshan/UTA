---
name: test-forms
description: Test a form in a web or mobile app - required fields, invalid input, boundaries, saving and editing. Use for create, edit, checkout, settings or registration screens.
---

# Testing a form

1. Read every field first: label, type, required mark, default value, hint. The hints are the promises to test.
2. Submit it empty. Each required field must say what is wrong, next to that field, and nothing may be saved.
3. Break one field at a time and keep the others valid, so a rejection can only be about that field. Try:
   spaces only, one character below and above a stated limit, a wrong format, a negative or zero number,
   a past date where a future one is meant, non-Latin text and an emoji.
4. After a rejection, check that the values already typed are still there.
5. Submit valid data once. Check the saved record itself, not only the success message: reopen it and compare
   every value. Look for trimmed text, a shifted date, a rounded number.
6. Edit one field, save, reopen: only that field may have changed.

Saving creates data. Do steps 5 and 6 only where test data is allowed, and use values that are easy to recognise.

Use reserved test values: `someone@example.com`. Never enter a real person's details.

Next: [[test-lists]] to see whether the new record appears, [[triage-failure]] when something does not match.
