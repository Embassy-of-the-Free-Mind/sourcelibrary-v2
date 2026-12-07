#!/bin/bash
# PRIOR ART: none — ci-queue-alarm.sh and disk-alarm.sh are tested by hand with lowered thresholds; this alarm needs a
# clock and two fixtures (GitHub's runner list, the slice's memory.pressure), so the walk is scripted here.
#
# Walks ci-runner-alarm.sh through a runner going offline and back, and a memory stall starting and clearing, with a
# fake clock, a fixture runner list and a fixture pressure file. No runner is touched and GitHub is not asked.
#   scripts/workers/ci-runner/test-alarm.sh          pages go to a fake sender (printed); exit 0 = every step as expected
#   scripts/workers/ci-runner/test-alarm.sh --live   the same walk, pages sent to the real alarm topic, titled "TEST "
set -u
cd "$(dirname "$0")/.."
A=./ci-runner-alarm.sh
T=$(mktemp -d); trap 'rm -rf "$T"' EXIT
export CI_RUNNER_STATE=$T/state CI_RUNNER_FIXTURE=$T/runners CI_RUNNER_PRESSURE_FILE=$T/pressure CI_RUNNER_TITLE_PREFIX="TEST "
if [ "${1:-}" != --live ]; then
  printf '#!/bin/bash\necho "SENT [$3] $2 — $5" >> %s/sent\n' "$T" > "$T/send"; chmod +x "$T/send"; export CI_RUNNER_SEND=$T/send
fi
fail=0; t0=1800000000
runners() { printf '%s\n' "$@" > "$T/runners"; }
pressure() { echo "some avg10=0 avg60=0 avg300=0 total=$1" > "$T/pressure"; echo "full avg10=0 avg60=0 avg300=0 total=$1" >> "$T/pressure"; }
step() {  # $1 minutes after t0, $2 expected number of pages so far, $3 label
  CI_RUNNER_NOW=$((t0 + $1 * 60)) $A > "$T/out" 2>&1
  cat "$T/out" >> "$T/all"
  local n; n=$(grep -c ' paged: ' "$T/all")
  if [ "${n:-0}" = "$2" ]; then echo "ok   +$1 min  $3"; else echo "FAIL +$1 min  $3: $n pages, expected $2"; sed 's/^/     /' "$T/out"; fail=1; fi
}
up="r1 online false"; down="r1 offline false"; other="r2 online true"
# offline: page only past 30 min, once, then once on clearing
runners "$up" "$other";   pressure 0;                    step 0  0 "all online, first pressure reading"
runners "$down" "$other"; pressure 1000000;              step 5  0 "r1 offline 0 min"
                          pressure 2000000;              step 20 0 "r1 offline 15 min"
                          pressure 3000000;              step 36 1 "r1 offline 31 min: pages"
                          pressure 4000000;              step 41 1 "still offline: no repeat"
runners "$up" "$other";   pressure 5000000;              step 46 2 "r1 back: one low page"
# stall: 60 % full stall per 5-min interval = 180 s of each 300 s = 180,000,000 us. The stall counts from the start of
# its first interval (+46), so the third interval above the line (+61) is 15 min.
s=5000000
for m in 51 56; do s=$((s + 180000000)); pressure $s; step $m 2 "stall 60 % at +$m (under 15 min)"; done
s=$((s + 180000000)); pressure $s;                        step 61 3 "stall 60 % for 15 min: pages"
for m in 66 71; do s=$((s + 180000000)); pressure $s; step $m 3 "still stalled at +$m: no repeat"; done
s=$((s + 30000000));  pressure $s;                        step 76 4 "10 %: cleared, one low page"
# a stall that dips below the line inside the 15 min never pages
for m in 81 86; do s=$((s + 180000000)); pressure $s; step $m 4 "stall 60 % at +$m"; done
s=$((s + 30000000)); pressure $s;                         step 91 4 "dip to 10 % resets the clock"
s=$((s + 180000000)); pressure $s;                        step 96 4 "60 % again, 5 min"
# GitHub unreadable: three in a row page UNKNOWN once
export CI_RUNNER_FIXTURE=$T/missing
for m in 101 106; do s=$((s + 1000)); pressure $s; step $m 4 "runner list unreadable at +$m"; done
s=$((s + 1000)); pressure $s;                             step 111 5 "third unreadable: UNKNOWN page"
export CI_RUNNER_FIXTURE=$T/runners; runners "$up" "$other"
s=$((s + 1000)); pressure $s;                             step 116 6 "readable again: one low page"
echo; echo "pages:"; { cat "$T/sent" 2>/dev/null || grep ' paged: ' "$T/all"; } | sed 's/^/  /'
[ $fail = 0 ] && echo "PASS" || echo "FAILED"
exit $fail
