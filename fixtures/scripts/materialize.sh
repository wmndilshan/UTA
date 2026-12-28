#!/usr/bin/env bash
# Materialize a disposable copy of a workspace fixture suite (tool-orchestration |
# failure-investigation) in a temp dir, run its setup script there, and print the copy's path
# on stdout. The caller owns cleanup.
#
# The setup scripts rewrite sources and re-init nested git repos, so they must never run
# against the checked-in fixtures: that leaves the worktree dirty after every test run and
# lets parallel test files race on the shared directories.
set -euo pipefail

SUITE="${1:?usage: materialize.sh <tool-orchestration|failure-investigation>}"
HERE="$(cd "$(dirname "$0")" && pwd)"
SRC="$HERE/../workspaces/$SUITE"
[ -f "$SRC/scripts/setup-git-fixtures.sh" ] || { echo "unknown fixture suite: $SUITE" >&2; exit 2; }

DEST="$(mktemp -d "${TMPDIR:-/tmp}/uta-fixture-${SUITE}-XXXXXX")"

# The copy is handed over by printing its path on the last line, so a run that fails before
# that has to take the copy back: the caller never learns the path and cannot clean it up.
on_exit() {
  status=$?
  if [ "$status" -ne 0 ]; then rm -rf "$DEST"; fi
}
trap on_exit EXIT

cp -R "$SRC/." "$DEST/"
# Drop state left by earlier in-place runs; the setup script recreates all of it.
find "$DEST" -name .git -type d -prune -exec rm -rf '{}' +
find "$DEST" \( -name .baseline-sha -o -name .regression-sha -o -name .setup.lock \) -type f -delete
bash "$DEST/scripts/setup-git-fixtures.sh" >/dev/null

# Hand the caller a path its runtime can open: on Git Bash/MSYS, pwd -P yields /tmp/... which
# Node resolves against the current drive (D:\tmp\...). cygpath -m gives C:/... usable by both.
if command -v cygpath >/dev/null 2>&1; then
  cygpath -m "$(cd "$DEST" && pwd -P)"
else
  (cd "$DEST" && pwd -P)
fi
