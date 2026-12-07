#!/usr/bin/env bash
# PRIOR ART: write-page-class.mjs (writes ONE predictions file by hand); /root/bin/gpu-queue.sh (runs the GPU chunks
# but by rule never writes Mongo). Nothing wrote finished chunks unattended, so a corpus run would end with predictions
# on disk and no field. This is the nightly writer for the #5122 corpus sample (Derek, Decision Deck 2026-11-21).
#
# For each chunk dir under $ROOT with a predictions.jsonl and no WRITTEN marker, oldest first: one dry run (logged),
# then --apply, then WRITTEN. ONE chunk at a time, never in parallel (the database is mid-move, #346 / #703), at most
# $MAX chunks per night. A failed write leaves no marker, so the next night retries it (the writer is idempotent:
# it writes only where page_class is absent or from the same run).
#
# Cron on gex45 (infrastructure/gex45-crontab):
#   40 3 * * * flock -n /tmp/page-class-write.lock /root/sourcelibrary/scripts/maintenance/page-class-5122/write-finished-chunks.sh >> /var/log/sourcelibrary/page-class-write.log 2>&1
# Pause: touch $ROOT/PAUSE.  Undo a chunk: write-page-class.mjs <predictions.jsonl> --revert --apply
set -uo pipefail
ROOT=${ROOT:-/root/jobs/page-class-5122/chunks}
MAX=${MAX:-6}
SL=${SL:-/root/sourcelibrary}
W="$SL/scripts/maintenance/page-class-5122/write-page-class.mjs"
[ -f "$ROOT/PAUSE" ] && { echo "$(date -u +%FT%TZ) paused ($ROOT/PAUSE)"; exit 0; }
cd "$SL" || exit 2
n=0
for d in $(ls -1d "$ROOT"/manifest-c*/ 2>/dev/null | sort); do
  d=${d%/}
  [ -s "$d/predictions.jsonl" ] || continue
  [ -f "$d/WRITTEN" ] && continue
  [ "$n" -ge "$MAX" ] && break
  echo "$(date -u +%FT%TZ) $d"
  node --no-warnings --env-file=.env.production.local "$W" "$d/predictions.jsonl" > "$d/write-dry.log" 2>&1 || { echo "  dry run failed"; tail -5 "$d/write-dry.log"; continue; }
  if node --no-warnings --env-file=.env.production.local "$W" "$d/predictions.jsonl" --apply > "$d/write.log" 2>&1; then
    date -u +%FT%TZ > "$d/WRITTEN"; n=$((n + 1)); grep -E '"(modified|to-write|sweep_log_rows)"' "$d/write.log" | tr -d ' \n'; echo
  else
    echo "  write failed"; tail -5 "$d/write.log"
  fi
done
echo "$(date -u +%FT%TZ) wrote $n chunk(s)"
