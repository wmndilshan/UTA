# Archived milestone audits

These directories preserve historical milestone audit records for traceability. They were
written at specific points in time and are kept as records — they are not current guides.

| Directory | Scope | Status label in the record |
| --- | --- | --- |
| [`production-qa-readiness/`](production-qa-readiness/IMPLEMENTATION_REPORT.md) | Scheduling, checkpoint/resume, defect deduplication, Android ScreenBridge preview | `PHASE18_VERIFIED_WITH_LIMITATIONS` |
| [`production-qualification/`](production-qualification/IMPLEMENTATION_REPORT.md) | Controlled seeded defect benchmark, CLI/MCP/API/Web execution, regression proof | `PHASE19_VERIFIED_WITH_LIMITATIONS` |

## How to read them

- Paths and test names inside the records were corrected for the current repository layout
  (`eval/defect-benchmark`, `fixtures/workspaces/...`, `docs/archive/...`, current test file
  names). Prose, verdict labels and quoted command output were left as written, including the
  milestone wording used at the time.
- Raw evidence files captured during those audits remain beside the reports where they were
  recorded (for example `production-qa-readiness/evidence/`).
- Current architecture, development and evaluation guidance lives under
  [`docs/architecture/`](../architecture/overview.md), [`docs/development/`](../development/collection-testing.md)
  and [`docs/evaluation/`](../evaluation/qualification-status.md).
