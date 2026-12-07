#!/usr/bin/env bash
# v3#1397 part A: Haiku's own rate on the weekly meter. Haiku-only calls (the #1358 categorizer, 25 pictures a call,
# categorize step only, never --apply) on an idle login, until the meter has moved 2 whole points from START or
# MAXCALLS calls are made. Every call's list cost goes to calls.jsonl; capacity-1380/meter.mjs (already running into
# RUN/meter.jsonl) dates each whole-point step.
# PRIOR ART: scripts/eval/capacity-1380/writers.sh (the same categorizer stage, 60 pictures, too few calls to move it).
#   bash scripts/eval/haiku-uses-1397/part-a.sh RUN OUTDIR START_PERCENT [MAXCALLS=3000] [CONC=6]
set -u
RUN=$1; OUTD=$2; START=$3; MAX=${4:-3000}; CONC=${5:-6}
ROOT=$(cd "$(dirname "$0")/../../.." && pwd); cd "$ROOT"
STOP=$RUN/part-a.stop; rm -f "$STOP"
( while [ ! -f "$RUN/part-a.done" ]; do
    p=$(grep '"percent"' "$RUN/meter.jsonl" | tail -1 | sed -E 's/.*"percent":([0-9.]+).*/\1/')
    n=$(wc -l < "$OUTD/calls.jsonl" 2>/dev/null || echo 0)
    if [ -n "$p" ] && [ "${p%.*}" -ge $((START + 2)) ]; then echo "meter $p >= $((START + 2))" > "$STOP"; fi
    if [ "$n" -ge "$MAX" ]; then echo "calls $n >= $MAX" > "$STOP"; fi
    sleep 15
  done ) &
echo "{\"stage\":\"part-a\",\"start\":\"$(date -u +%FT%TZ)\",\"meter_start\":$START}" >> "$RUN/stages.jsonl"
DERIVE_STOP_FILE=$STOP DERIVE_CALL_LOG=$OUTD/calls.jsonl DERIVE_WEEKLY_MAX=60 \
  node --env-file=/root/sourcelibrary/.env.production.local scripts/maintenance/derive-picture-topics.mjs categorize \
  --ids-file=$OUTD/ids.json --dir=$OUTD --model=haiku --per-call=25 --concurrency=$CONC
rc=$?
echo "{\"stage\":\"part-a\",\"end\":\"$(date -u +%FT%TZ)\",\"rc\":$rc,\"why\":\"$(cat $STOP 2>/dev/null)\"}" >> "$RUN/stages.jsonl"
touch "$RUN/part-a.done"
