#!/usr/bin/env bash
# Runs evaluation trials sequentially, each inside its own isolated network namespace (loopback
# only: no paid call and no external request is possible), with UTA's default budgets.
#
#   eval/defect-benchmark/harness/run-batch.sh <trials-per-case> [caseId ...]
set -euo pipefail
cd "$(dirname "$0")/../../.."

trials="${1:?usage: run-batch.sh <trials-per-case> [caseId ...]}"
shift
if [ "$#" -eq 0 ]; then set -- web-lendlog-defective web-lendlog-healthy; fi

for case_id in "$@"; do
  for trial in $(seq 1 "$trials"); do
    unshare -n -r bash -c 'ip link set lo up && exec node --liftoff-only --import tsx eval/defect-benchmark/harness/run-trial.ts "$1" "$2"' _ "$case_id" "$trial"
  done
done
