#!/usr/bin/env bash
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
  rm -rf "$dir/.git"
  mkdir -p "$dir"
  git -C "$dir" init -q
  git -C "$dir" config user.email "uta-fixture@example.com"
  git -C "$dir" config user.name "UTA Fixture"
  git -C "$dir" add -A
  git -C "$dir" commit -qm "baseline"
}

# A — payment defect + dirty tree
mkdir -p "$ROOT/a-node-api/src"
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
  { method: "GET", path: "/auth/gitub" },
]
PAY
init_repo "$ROOT/a-node-api"
echo "// dirty note" >> "$ROOT/a-node-api/src/payment.js"

# C — pass then regress
mkdir -p "$ROOT/c-git-regression/src"
cat > "$ROOT/c-git-regression/src/total.js" <<'TOT'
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

# E healthy
init_repo "$ROOT/e-healthy"
init_repo "$ROOT/d-browser"
init_repo "$ROOT/b-python"

echo "Failure-investigation fixtures ready"
echo "  C baseline=$PASS_SHA regression=$REG_SHA"
