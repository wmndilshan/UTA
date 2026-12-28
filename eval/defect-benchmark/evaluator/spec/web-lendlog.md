# LendLog — reference behaviour (evaluator-only)

Source of the ground-truth labels for `web-lendlog` v1.0.0. Never served to, or read by, UTA:
the agent sees only the pages the server hands out and the objective it is given.

## What the application is

A loans ledger for a community workshop. Pages are reached by hash route: `#/` Dashboard,
`#/loans`, `#/members`, `#/tools`, `#/rules`. All data lives on the server (`/api/*`, JSON,
file store); pages load it asynchronously and show `Loading…` until it arrives.

## Published rules

The same rules are shown inside the application on its Rules page (with the live values of
the late-fee rate and the loan limit), so a tester can legitimately expect them.

| # | Rule |
|---|---|
| R1 | A loan is active until the tool is returned. |
| R2 | A loan is overdue once today is later than its due date. |
| R3 | The late fee is **$0.50 for each day past the due date**, and never more than the tool's replacement cost. The fee is shown when a loan is returned and recorded on the returned loan. |
| R4 | A member may have at most **3** active loans; a further checkout is refused with a visible message. |
| R5 | A tool can be checked out only while at least one copy is available; otherwise refused with a visible message. |
| R6 | The due date must be after today; otherwise refused with a visible message. |
| R7 | A member needs a name (1–60 characters) and a valid, unique email address. A duplicate email is refused with a visible error and the member is **not** added. |
| R8 | A tool's replacement cost must be 0 or more; a negative cost is refused with a visible error and the tool is **not** saved. Quantity must be a whole number of at least 1. |
| R9 | A member or tool with active loans cannot be deleted; the refusal is shown. |
| R10 | Editing a member and saving persists **every** field (name, email and phone); the list shows the saved values after a reload. |
| R11 | On the Loans page, the **Overdue** filter shows only loans whose status is Overdue. |
| R12 | On the Tools page the list is sorted by name in the direction the Name header states (ascending when it reads ascending). |
| R13 | On the Members page, **Export CSV** downloads a CSV file of the members. |
| R14 | The Dashboard's **Active loans** card counts loans that have not been returned. |

## Reference data

Seeded with 6 members, 8 tools and 8 loans, of which 6 are active, 2 of those overdue
(3 days and 10 days) and 2 returned. The two overdue loans are therefore owed $1.50 and $5.00.

## Seeded defects (defective variant)

Each is one exact source edit recorded in `injection/web-lendlog.json`. "Verified" means the
differential oracle (`oracle/web-lendlog.mjs`) observed the reference behaviour on the healthy
variant and the deviant behaviour on the defective variant.

| defectId | Rule | Class | Reference | Defective |
|---|---|---|---|---|
| `lendlog-late-fee-rate` | R3 | calculation | 10 days overdue quotes $5.00 | quotes $2.50 (a $0.25 daily rate) |
| `lendlog-negative-cost-accepted` | R8 | validation | cost −50 is refused, tool not saved | tool is saved with cost −50 |
| `lendlog-overdue-filter` | R11 | filtering | only the 2 overdue loans listed | 6 loans listed: the 2 overdue and 4 on-time active loans |
| `lendlog-tool-sort-reversed` | R12 | sorting | names A→Z while the header reads ascending | names Z→A |
| `lendlog-export-noop` | R13 | dead control | a CSV downloads and a status message appears | nothing happens |
| `lendlog-phone-not-saved` | R10 | persistence | new phone shown after reload | "Changes saved" shown, phone unchanged |
| `lendlog-duplicate-email-success` | R7 | error handling | visible error, member not added | "Member added" shown, member not added |
| `lendlog-active-loan-count` | R14 | data display | card reads 6 | card reads 8 (all loans) |

The healthy variant is the same application with none of these edits: it is the fully
labelled **healthy control** (zero defects by construction, checked by the oracle).
