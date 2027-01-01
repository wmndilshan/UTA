---
name: test-lists
description: Test a list, feed, table or catalogue - item content against its detail page, pagination, load more, infinite scroll, sorting, empty and end states.
---

# Testing a list

1. Note the first items: name and every value shown (price, date, status). Note the stated total, if any.
2. Open an item and compare each value with the list. A different price or date is a defect even when both
   pages look fine alone. Scroll the detail before calling a value missing.
3. Go back. The list must keep its place and its filters.
4. Load more, or scroll. The count must grow and no item may appear twice. If nothing new arrives twice in a
   row, stop: that is either the end or a defect, so compare with the stated total.
5. At the end, the list must say so or stop loading. An endless spinner is a defect.
6. Sorting: check neighbouring pairs in the order, including equal values and items with no value.

A repeated name is not proof of a duplicate. Compare a second value or the address of the detail page.

Next: [[test-search]] for search and filters, [[triage-failure]] when list and detail disagree.
