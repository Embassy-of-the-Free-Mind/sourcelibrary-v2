#!/bin/bash
# The test of alarms/pair-watch.sh (v3 #1186): the script ITSELF against the stand-in for ntfy (test/fake-ntfy.py),
# with the clock moved by hand (ALARM_NOW and the stand-in's clock file). Heartbeats are posted the way check.sh
# posts them; the phone's Acknowledge button is played by posting exactly what the page's Actions header says.
# PRIOR ART: alarms/test/run.sh — the same stand-in, run_at, msgs and press helpers; it needs a scratch Postgres,
# this does not (pair-watch.sh reads only the control topic), so it is its own file and needs no root.
#
#   infrastructure/postgres-selfhost/alarms/test/pair-watch.sh
#   PAIR_STALE_S=3600 infrastructure/.../pair-watch.sh    # the negative control: the 15-minute rule broken on purpose
#   SCRIPT=/path/to/another/pair-watch.sh infrastructure/.../pair-watch.sh
# KEEP=1 leaves the scratch directory. Exit 0 = every line passed.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
KIT="$(cd "$HERE/../.." && pwd)"
REPO="$(cd "$KIT/../.." && pwd)"
SCRIPT=${SCRIPT:-$KIT/alarms/pair-watch.sh}
S="$(mktemp -d "${TMPDIR:-/tmp}/sl-pg-pair-watch-test.XXXXXX")"
FAKE_PID=""
cleanup() { local rc=$?; [ -n "$FAKE_PID" ] && kill "$FAKE_PID" 2>/dev/null || true
  if [ "${KEEP:-0}" = 1 ]; then echo "kept: $S"; else rm -rf "$S"; fi; exit $rc; }
trap cleanup EXIT

NPORT=$(python3 -I -c 'import socket;s=socket.socket();s.bind(("127.0.0.1",0));print(s.getsockname()[1])')
T0=$(( $(date +%s) / 60 * 60 )); echo "$T0" > "$S/clock"
python3 -I "$HERE/fake-ntfy.py" "$NPORT" "$S/clock" & FAKE_PID=$!
N=http://127.0.0.1:$NPORT
for _ in $(seq 50); do curl -fs "$N/_all" >/dev/null && break; sleep 0.1; done
cat > "$S/ntfy.env" <<EOF
NTFY_URL=$N/shared
NTFY_TOKEN=test-token-not-a-secret
EOF
cat > "$S/page-topic.env" <<EOF
NTFY_PAGE_URL=$N/page
NTFY_CTL_URL=$N/ctl
EOF
cat > "$S/broken.env" <<EOF
NTFY_PAGE_URL=$N/page
NTFY_CTL_URL=http://127.0.0.1:1/ctl
EOF

clock() { echo $(( T0 + $1 * 60 )) > "$S/clock"; }
# beat <minutes after T0> <box>: the heartbeat check.sh leaves on the control topic
beat() { clock "$1"; curl -fs -o /dev/null -H "Priority: 1" -H "Tags: beat" -d "beat $2 $(( T0 + $1 * 60 ))" "$N/ctl"; }
# run_at <minutes after T0> [args]: pair-watch.sh as main, with its own state directory
run_at() { local m=$1; shift; clock "$m"
  ALARM_STATE="$S/state" ALARM_NOW="$(( T0 + m * 60 ))" NTFY_ENV_FILE="$S/ntfy.env" NTFY_LIB="$REPO/scripts/lib/ntfy.sh" \
    PAIR_PAGE_ENV="${ENVF:-$S/page-topic.env}" bash "$SCRIPT" "$@" >> "$S/watch.log" 2>&1 || true; }
msgs() { curl -fs "$N/_all" | python3 -I -c 'import json,sys; ms=json.load(sys.stdin); print(sum(1 for m in ms if eval(sys.argv[1])))' "$1"; }
press() { curl -fs "$N/_all" | python3 -I -c '
import json,sys,urllib.request
ms=[m for m in json.load(sys.stdin) if m["topic"]=="page" and m["title"]==sys.argv[1] and m["actions"]]
a=dict(p.strip().split("=",1) for p in ms[-1]["actions"].split(",")[3:])
req=urllib.request.Request(ms[-1]["actions"].split(",")[2].strip(), data=a["body"].encode(), method=a["method"],
    headers={k[8:]:v for k,v in a.items() if k.startswith("headers.")})
urllib.request.urlopen(req, timeout=5).read()' "$1"; }
T="sl-pg-1 + sl-pg-2: BOTH DATABASE BOXES SILENT"
PG="m[\"topic\"]==\"page\" and m[\"title\"]==\"$T\" and m[\"priority\"]==5"
FAILS=0; LINES=0
line() { LINES=$(( LINES + 1 )); if eval "$2"; then echo "PASS  $1"; else echo "FAIL  $1"; FAILS=$(( FAILS + 1 )); fi; }

# 0. never a heartbeat: not armed, nothing paged
run_at 0
line "not armed: no heartbeat ever seen, no page" '[ "$(msgs "m[\"topic\"]==\"page\"")" = 0 ] && grep -q "not armed" "$S/watch.log"'

# 1. both fresh
beat 1 sl-pg-1; beat 1 sl-pg-2; run_at 2
line "both fresh: armed, no page" '[ -s "$S/state/beat-sl-pg-1" ] && [ -s "$S/state/beat-sl-pg-2" ] && [ "$(msgs "m[\"topic\"]==\"page\"")" = 0 ]'

# 2. one stale: sl-pg-2 goes quiet; its peer pages for it, this check does not
for m in 6 11 16 21; do beat $m sl-pg-1; run_at $(( m + 1 )); done
line "one stale (sl-pg-2 silent 21 min, sl-pg-1 beating): no page" '[ "$(msgs "m[\"topic\"]==\"page\"")" = 0 ]'

# 3. both stale: sl-pg-1 stops after its beat at 21. 15 min later is not yet "more than 15 min"
run_at 36
line "both quiet, newest beat exactly 15 min old: no page yet" '[ "$(msgs "m[\"topic\"]==\"page\"")" = 0 ]'
run_at 37
line "both stale (16 min): one priority-5 page with an Acknowledge button naming both boxes, one line on the shared topic" \
  '[ "$(msgs "$PG and \"Acknowledge\" in m[\"actions\"] and \"sl-pg-1 since\" in m[\"message\"] and \"sl-pg-2 since\" in m[\"message\"]")" = 1 ] && [ "$(msgs "m[\"topic\"]==\"shared\" and \"BOTH DATABASE BOXES SILENT\" in m[\"title\"]")" = 1 ]'

# 4. repeat
run_at 42
line "not before 10 min: still one page 5 min later" '[ "$(msgs "$PG")" = 1 ]'
run_at 47
line "repeat: a second page 10 min after the first, nobody having acknowledged" '[ "$(msgs "$PG")" = 2 ]'

# 5. the phone's button
press "$T" || echo "(no page to press)"
run_at 52; run_at 57; run_at 62; run_at 67
line "acknowledged by the button: an acknowledged line, no page after it (still 2 after 20 min)" \
  '[ "$(msgs "$PG")" = 2 ] && [ "$(msgs "m[\"topic\"]==\"page\" and m[\"title\"]==\"$T: acknowledged\"")" = 1 ] && grep -q "by the page.s Acknowledge button" "$S/state/page-pair-silent.ack"'

# 6. cleared: one heartbeat back
beat 70 sl-pg-2; run_at 72
line "cleared: a cleared line on the page channel and the shared topic; history has the outage; state gone" \
  '[ "$(msgs "m[\"topic\"]==\"page\" and m[\"title\"]==\"$T: cleared\"")" = 1 ] && [ "$(msgs "m[\"topic\"]==\"shared\" and \"heard from again\" in m[\"title\"]")" = 1 ] && grep -q "pair-silent pages=2 acknowledged" "$S/state/page-history.log" && [ ! -e "$S/state/page-pair-silent.since" ]'

# 7. unreadable topic, both boxes long quiet: no page; after 30 min one shared line, only one; then reads again
ENVF="$S/broken.env"
for m in 90 95 100 105 110 115 120 125 130; do run_at $m; done
line "unreadable control topic (both boxes 60 min quiet): no page" '[ "$(msgs "$PG")" = 2 ]'
line "30 min of failed reads: one line on the quiet topic (#1431), said once" \
  '[ "$(msgs "m[\"topic\"]==\"shared-quiet\" and \"cannot read\" in m[\"title\"]")" = 1 ]'
ENVF=""
beat 134 sl-pg-1; run_at 135
line "reads again: one line on the quiet topic, and the pair judged again (a fresh beat, no page)" \
  '[ "$(msgs "m[\"topic\"]==\"shared-quiet\" and \"reads the database heartbeats again\" in m[\"title\"]")" = 1 ] && [ "$(msgs "$PG")" = 2 ]'

# 8. a new outage pages again (the old acknowledgement does not carry over); a hand ack stops it
run_at 151
line "second outage: pages again" '[ "$(msgs "$PG")" = 3 ]'
run_at 152 --ack; run_at 161; run_at 171
line "hand acknowledgement (--ack): recorded as hand, no repeat after it" '[ "$(msgs "$PG")" = 3 ] && grep -q "by hand" "$S/state/page-pair-silent.ack"'
beat 175 sl-pg-1; beat 175 sl-pg-2; run_at 176

# 9. the held test (the real page's switch): TEST in the title, repeats, clears on its own, nothing on the shared topic
TT="sl-pg-1 + sl-pg-2: TEST (on purpose) BOTH DATABASE BOXES SILENT"
run_at 177 --test-page 12
beat 178 sl-pg-1; beat 178 sl-pg-2; run_at 178; run_at 183; run_at 188; run_at 193
line "held test with both boxes beating: TEST page, repeated at 10 min, cleared when its 12 min are over; no shared line" \
  '[ "$(msgs "m[\"topic\"]==\"page\" and m[\"title\"]==\"$TT\" and m[\"priority\"]==5")" = 2 ] && [ "$(msgs "m[\"title\"]==\"$TT: cleared\"")" = 1 ] && [ "$(msgs "m[\"topic\"]==\"shared\" and \"BOTH DATABASE BOXES SILENT\" in m[\"title\"]")" = 2 ]'   # 2: the two real outages above, none for the test

echo "$(( LINES - FAILS ))/$LINES passed ($SCRIPT${PAIR_STALE_S:+, PAIR_STALE_S=$PAIR_STALE_S})"
[ "$FAILS" = 0 ] || { echo "--- pair-watch.sh output (last 30 lines)"; tail -30 "$S/watch.log"; exit 1; }
