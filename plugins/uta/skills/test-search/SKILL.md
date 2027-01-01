---
name: test-search
description: Test search boxes and filters - relevant results, no results, clearing, combining filters, special characters, and keeping state on back or reload.
---

# Testing search and filters

1. Search for a word copied from a visible item. That item must be found.
2. Every result must match the query in something visible. If one does not, find out why before reporting it:
   the match may be in a field the list does not show.
3. Change the case, add a space at each end, use part of the word. Note what changes; only call it a defect
   when the app promises otherwise or the result is plainly wrong.
4. Search for nonsense. The app must say there are no results, and must not show the old ones.
5. Try `%`, `'`, `"` and `<b>`. They must be treated as text: no error page, no bold result.
6. Clear the search. The full list and its first count must return.
7. Combine two filters. Results must satisfy both. Remove one, and the count may only grow or stay the same.
8. Open a result and go back. Query and filters must still be there.

Next: [[test-lists]] for the results themselves, [[triage-failure]] when a count does not add up.
