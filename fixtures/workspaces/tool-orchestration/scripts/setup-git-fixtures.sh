#!/usr/bin/env bash
# Initialize disposable git history for the tool-orchestration fixtures (node API, git regression, memory).
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
LOCK="$ROOT/.setup.lock"
mkdir -p "$ROOT"
exec 9>"$LOCK"
if command -v flock >/dev/null 2>&1; then
  flock 9
else
  # Git Bash on Windows has no flock(1); mkdir is atomic on POSIX and MSYS.
  LOCK_DIR="$LOCK.d"
  while ! mkdir "$LOCK_DIR" 2>/dev/null; do sleep 0.1; done
  trap 'rmdir "$LOCK_DIR" 2>/dev/null || true' EXIT
fi

init_repo() {
  local dir="$1"
  # Robust reset — concurrent vitest beforeAll hooks may race without the flock above.
  rm -rf "$dir/.git"
  mkdir -p "$dir"
  git -C "$dir" init -q
  git -C "$dir" config user.email "uta-fixture@example.com"
  git -C "$dir" config user.name "UTA Fixture"
  git -C "$dir" add -A
  git -C "$dir" commit -qm "baseline"
}

# Fixture A — baseline then dirty worktree marker
cat > "$ROOT/a-node-api/src/payment.js" <<'PAY'
/** Deliberate functional defect: tax is added twice when rate > 0. */
export function calcPayment(amount, taxRate) {
  if (!Number.isFinite(amount) || !Number.isFinite(taxRate)) throw new Error("invalid input")
  const tax = amount * taxRate
  // BUG: double-applies tax for positive rates
  return taxRate > 0 ? amount + tax + tax : amount
}

export const authRoutes = [
  { method: "GET", path: "/auth/github" },
  // suspicious typo route kept for discovery exercises
  { method: "GET", path: "/auth/gitub" },
]
PAY
init_repo "$ROOT/a-node-api"
echo "// dirty note" >> "$ROOT/a-node-api/src/payment.js"

# Fixture C — passing baseline then regression commit (always rewrite sources)
cat > "$ROOT/c-git-regression/src/total.js" <<'TOT'
/** Baseline-correct payment total. */
export function orderTotal(subtotal, shipping) {
  return subtotal + shipping
}
TOT
cat > "$ROOT/c-git-regression/src/unrelated.js" <<'UNR'
export function greet(name) {
  return `hello ${name}`
}
UNR
init_repo "$ROOT/c-git-regression"
PASS_SHA=$(git -C "$ROOT/c-git-regression" rev-parse HEAD)
cat > "$ROOT/c-git-regression/src/total.js" <<'REG'
/** Regression: shipping applied twice. */
export function orderTotal(subtotal, shipping) {
  return subtotal + shipping + shipping
}
REG
echo "// noise" >> "$ROOT/c-git-regression/src/unrelated.js"
git -C "$ROOT/c-git-regression" add -A
git -C "$ROOT/c-git-regression" commit -qm "introduce payment regression"
REG_SHA=$(git -C "$ROOT/c-git-regression" rev-parse HEAD)
echo "$PASS_SHA" > "$ROOT/c-git-regression/.baseline-sha"
echo "$REG_SHA" > "$ROOT/c-git-regression/.regression-sha"

# Fixture E — two commits for memory stale checks
mkdir -p "$ROOT/e-memory/src"
echo 'export const VERSION = "A"' > "$ROOT/e-memory/src/version.js"
echo '{"name":"uta-fixture-e","private":true,"scripts":{"test":"node -e \"process.exit(0)\""}}' > "$ROOT/e-memory/package.json"
init_repo "$ROOT/e-memory"
echo 'export const VERSION = "B"' > "$ROOT/e-memory/src/version.js"
git -C "$ROOT/e-memory" add -A
git -C "$ROOT/e-memory" commit -qm "bump version to B"

echo "Tool-orchestration fixtures ready"
echo "  A dirty worktree: $ROOT/a-node-api"
echo "  C baseline=$PASS_SHA regression=$REG_SHA"
echo "  E two commits under $ROOT/e-memory"
