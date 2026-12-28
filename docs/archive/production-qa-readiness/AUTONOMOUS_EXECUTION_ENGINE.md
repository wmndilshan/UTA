# Autonomous Execution Engine (Phase 18)

`runAutonomousTestingSession` remains the unified engine.

Lifecycle now:

1. Optional QA tools (`--workspace`)
2. Observe + feature discovery + knowledge model
3. Multi-screen discovery (marks explore complete)
4. Generate candidates → quality gate admit/skip
5. **Schedule** against remaining budget (new)
6. Execute via `runCase` with live budget gate + **checkpoint** after each case
7. Oracles + transition defects → **dedupe**
8. Optional explore if not already covered
9. Coverage + honest completion evaluation

Platform adapters stay separate (Playwright / ADB+ScreenBridge / idb). The session selects strategy from objective + target, not by invoking every tool.
