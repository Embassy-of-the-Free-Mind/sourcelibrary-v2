#!/usr/bin/env bash
# PRIOR ART: scripts/workers/ci-runner/test-alarm.sh (same style: fixtures, fake sender, exit 0 = all as expected);
# nothing tests gpu-queue.sh itself. Runs the real runner with stub flock/timeout/nvidia-smi and a fake sender.
# Checks: 2 failures page individually, the 3rd sets the batch's pending tasks aside with ONE batch alarm, other
# batches are untouched, requeue restores them, and a success resets the streak.
set -u
R=$(cd "$(dirname "$0")" && pwd)/gpu-queue.sh
T=$(mktemp -d); trap 'rm -rf "$T"' EXIT; mkdir "$T/bin"
printf '#!/bin/bash\n[ "$1" = -n ] && exit 0\nshift; exec "$@"\n' > "$T/bin/flock"
printf '#!/bin/bash\nwhile [[ "$1" == --* ]]; do shift; done; shift; exec "$@"\n' > "$T/bin/timeout"
printf '#!/bin/bash\nexit 1\n' > "$T/bin/nvidia-smi"
# stub ntfy lib: records "<priority>|<title>" from the -H headers page() passes
printf '#!/bin/bash\nt=; p=; while [ $# -gt 0 ]; do case "$1" in Title:*) t=${1#Title: };; Priority:*) p=${1#Priority: };; esac; shift; done\necho "$p|$t" >> %s/sent\n' "$T" > "$T/ntfy.sh"
chmod +x "$T"/bin/* "$T/ntfy.sh"
export PATH="$T/bin:$PATH" GPU_QUEUE_DIR=$T/q GPU_QUEUE_OUT=$T/out GPU_QUEUE_NTFY_LIB=$T/ntfy.sh
mkdir -p "$T/q/pending"
for i in 1 2 3 4 5; do printf '#!/bin/bash\nexit 2\n' > "$T/q/pending/zz-batch-5122-c0$i.sh"; done
printf '#!/bin/bash\nexit 0\n' > "$T/q/pending/zz-other-9-c01.sh"
fail=0
check() { if [ "$2" = "$3" ]; then echo "ok   $1"; else echo "FAIL $1: got '$2', expected '$3'"; fail=1; fi; }
run() { "$R" run >/dev/null 2>&1; }
run; run
check "2 failures: 2 individual high pages" "$(grep -c '^high|GPU task FAILED' "$T/sent")" 2
run
check "3rd failure: one batch alarm" "$(grep -c '^high|GPU batch zz-batch-5122- held' "$T/sent")" 1
check "3rd failure: no extra individual page" "$(grep -c '^high|GPU task FAILED' "$T/sent")" 2
check "2 tasks set aside" "$(ls "$T/q/held" | wc -l | tr -d ' ')" 2
check "other batch still pending" "$(ls "$T/q/pending")" "zz-other-9-c01.sh"
run
check "success sends low page" "$(grep -c '^low|GPU task done' "$T/sent")" 1
"$R" requeue zz-batch-5122- >/dev/null
check "requeue restores" "$(ls "$T/q/pending" | wc -l | tr -d ' ')" 2
run; run
check "streak restarted: no second hold after 2 fails" "$(grep -c 'GPU batch zz-batch-5122- held' "$T/sent")" 1
# A recorded skip (exit 75 + OCR-FILLER-SKIP) and a yield (exit 75 + YIELDED) are low pages, never FAILED;
# a bare exit 75 with neither line is still a failure.
rm -f "$T"/q/pending/*.sh; : > "$T/sent"
printf '#!/bin/bash\necho "OCR-FILLER-SKIP nothing staged"\nexit 75\n' > "$T/q/pending/zy-skip-1-c01.sh"
run
check "skip: low page" "$(grep -c '^low|GPU task skipped' "$T/sent")" 1
printf '#!/bin/bash\necho "YIELDED to another task"\nexit 75\n' > "$T/q/pending/zy-yield-1-c01.sh"
run
check "yield: low page" "$(grep -c '^low|GPU task yielded' "$T/sent")" 1
printf '#!/bin/bash\nexit 75\n' > "$T/q/pending/zy-bare-1-c01.sh"
run
check "bare rc 75: still FAILED, high" "$(grep -c '^high|GPU task FAILED rc=75' "$T/sent")" 1
check "skip and yield: no FAILED page" "$(grep -c 'FAILED' "$T/sent")" 1
exit $fail
