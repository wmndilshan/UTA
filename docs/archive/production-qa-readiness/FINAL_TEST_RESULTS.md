# Final Test Results (Phase 18)

## Automated

- `pnpm typecheck` — PASS
- `pnpm lint:arch` — PASS
- `packages/control-plane/test/schedulerAndDeduplication.test.ts` — 5/5 PASS
- `packages/adapter-android/test/screenBridge.test.ts` — PASS
- `packages/code-intel/test/codeIntel.test.ts` + related restored fixtures — PASS (after fixture restore)

## Live E2E

### Web

See `WEB_AUTONOMOUS_E2E.md` / `evidence/web-autonomous.summary.json`  
`objectiveCompleted=true`, 4 cases, defects 3→2 unique.

### Android + ScreenBridge

See `ANDROID_SCREENBRIDGE_E2E.md`

1. Preview + adb actions: 8 screens, 5/5 passed, defects 10→4 unique  
2. Preview + bridge-input (pixel fix): 8 screens, 4/4 passed, defects 7→3 unique

## Exit codes

CLI exits non-zero when confirmed defects exist even if `objectiveCompleted=true` — intentional (quality signal).
