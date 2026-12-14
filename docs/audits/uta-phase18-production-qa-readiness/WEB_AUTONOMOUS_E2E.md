# Web Autonomous E2E (Phase 18)

## Command

```bash
node fixtures/web/server.mjs 4173
pnpm uta autonomous-test -p web --url http://127.0.0.1:4173 --channel chrome \
  --objective "Explore and test important functional workflows on the login and features pages" \
  --max-actions 30 --max-cases 4 --max-time 120000 --json
```

## Results

Evidence: `evidence/web-autonomous.json` + `evidence/web-autonomous.summary.json`

| Metric | Value |
|---|---|
| objectiveCompleted | true |
| stoppingReason | all_objectives_completed |
| multiScreen | 2 |
| Generated / admitted / executed | 11 / 4 / 4 |
| Statuses | passed, passed, blocked, failed |
| Defect observations → unique | 3 → 2 (dup rate 0.333) |
| Schedule | 4 queued, 0 deferred |

Honest failures retained (blocked/failed cases not rewritten).
