# Contributing

Use Node 20 or newer, npm on PATH for disposable project fixtures, pnpm and Playwright Chromium. Start with `pnpm install --frozen-lockfile`. See [package boundaries](docs/architecture/overview.md) before adding an internal dependency.

Run `pnpm check` and `git diff --check` before committing. For focused runs use `pnpm test:unit` or `pnpm test:smoke`. Add deterministic tests beside the owning package. Use a local HTTP server for integration tests and close it in teardown. Never run fixture setup in place. Use `fixtures/scripts/materialize.sh <phase>` or the test helper that disposes of the temporary copy.

Keep paid live tests and authored ground-truth benchmarks opt-in. Never substitute labels, change a frozen evaluator to improve a score, or commit raw evidence. Check the staged paths for secrets, state, screenshots and unrelated changes.
