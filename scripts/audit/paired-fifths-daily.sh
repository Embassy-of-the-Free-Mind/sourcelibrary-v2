#!/usr/bin/env bash
# PRIOR ART: scripts/audit/spare-paired-fifths.mjs (draw / run / pool: the round itself, unchanged here) and
# scripts/workers/spare-lane.py (starts that round only in an account's last 48 h, so it almost never ran). Neither
# runs it on a calendar; this is the cron driver that does (v3#381), nothing more.
#
# The daily paired-fifths lane (v3#381, Derek 2026-11-15): every day, 40 served books get the paired-fifths book
# check (24 uniform by language x print/manuscript cell, emptiest cell this month first; 16 from book-check-priority),
# Opus via `claude -p` on this box's subscription login. Verdicts are book_checks rows; the Monday loop
# (scripts/eval/error-zoo/labels.mjs → repair-queue.mjs) turns serious OCR findings on served pages into repair rows.
# Nothing here writes page text.
#
#   paired-fifths-daily.sh day    draw (kept if today's exists) and run today's round: one run dir per UTC day,
#                                 resumable; at most PF_DAILY_MAX_CALLS (200) calls a day across every resume;
#                                 the pace guard stops it at weekly ROUTE_JUDGE_WEEKLY_MAX (85%) or 5-hour 95%.
#   paired-fifths-daily.sh week   pool the seven days before today (Monday..Sunday) into ONE comment on v3#381,
#                                 once (a marker file per week).
#
# Cron: infrastructure/cloudlayer-crontab; registered in scripts/lib/lanes.mjs CRON_ROWS (cloudlayer-paired-fifths-*).
#
# The weekly quality-sample round (v3#550) is this same `day` run on l7a with other settings: PF_DAILY_PREFIX=qs-weekly
# (its own run ids), PF_DAILY_UNIFORM=80, PF_DAILY_RISK=0, PF_DAILY_MAX_CALLS=400, and PF_DAILY_CONTROLS=10, which
# after the round judges ten planted controls (scripts/audit/quality-sample-controls.mjs; recorded on the round, never
# as book_checks rows). Same draw and method, so its rows pool with this lane's and the spare lane's.
# Cron: infrastructure/l7a-crontab (l7a-quality-sample-weekly).
#
# The repaired-627 stratum (v3#627, Derek's notes 2026-11-20): in the pf-daily lane only, up to PF_DAILY_RECHECK (20)
# pages the wrong-leaf repair lane wrote in the last 7 days are re-checked before/after (scripts/audit/repair-recheck.mjs:
# 20 a route cell until it settles, then 5 a week; a page scored worse is put back). Its slots come OUT of the risk
# stratum: two calls a page, so ceil(calls / 5) fewer risk books and the same daily call cap. `week` posts the per-cell
# better / same / worse table on v3#627.
set -uo pipefail

SL=${PF_DAILY_SL:-/data/scratch/sl/sourcelibrary}
BASE=${PF_DAILY_BASE:-/data/scratch/sl/paired-fifths-daily}
CAP=${PF_DAILY_MAX_CALLS:-200}
UNIFORM=${PF_DAILY_UNIFORM:-24}
RISK=${PF_DAILY_RISK:-16}
# Allocation (v3#550 requirement 4): hybrid (default since 2026-11-20: floor + Neyman; equal books per cell gave a
# design effect of 4.1 on the library-wide rate) or fewest.
ALLOC=${PF_DAILY_ALLOC:-hybrid}
PREFIX=${PF_DAILY_PREFIX:-pf-daily}
CONTROLS=${PF_DAILY_CONTROLS:-0}
RECHECK=${PF_DAILY_RECHECK:-20}
[ "$PREFIX" = pf-daily ] || RECHECK=0
ISSUE=${PF_DAILY_ISSUE:-381}
REPO=${PF_DAILY_REPO:-Embassy-of-the-Free-Mind/sourcelibrary-v3}
# The lane-judge pace guard's own default. Not the spare lane's 99% drain: this lane runs every day, not at week's end.
export ROUTE_JUDGE_WEEKLY_MAX=${ROUTE_JUDGE_WEEKLY_MAX:-85}
NODE=(node --no-warnings "--env-file=$SL/.env.production.local" scripts/audit/spare-paired-fifths.mjs)

mkdir -p "$BASE"
cd "$SL" || exit 1
stamp() { date -u +%Y-%m-%dT%H:%M:%SZ; }

case "${1:-}" in
  day)
    exec 9>"$BASE/.lock"
    flock -n 9 || { echo "$(stamp) day: a round is already running here; skipped"; exit 0; }
    RUN="$BASE/$PREFIX-$(date -u +%Y%m%d)"
    if [ -f "$BASE/STOP" ]; then
      # STOP pauses the QA round (Derek 2026-11-28, v3#930), not the re-check of pages a repair already wrote: that
      # check guards our own writes (a page scored worse is put back), so it keeps running, at most RECHECK pages and
      # two Opus calls each, until $BASE/STOP-RECHECK exists too.
      echo "$(stamp) day: $BASE/STOP exists ($(head -c 200 "$BASE/STOP")); QA round skipped"
      if [ "$RECHECK" -gt 0 ] && [ ! -f "$BASE/STOP-RECHECK" ]; then
        mkdir -p "$RUN"
        RC_OUT=$(node --no-warnings "--env-file=$SL/.env.production.local" scripts/audit/repair-recheck.mjs draw --run="$RUN/recheck" --max="$RECHECK") || RC_OUT='{"pages":0}'
        RC_PAGES=$(printf '%s' "$RC_OUT" | tail -n 1 | sed -n 's/.*"pages":\([0-9]*\).*/\1/p'); RC_PAGES=${RC_PAGES:-0}
        echo "$(stamp) day: repaired-627 stratum only: $RC_PAGES page(s)"
        if [ "$RC_PAGES" -gt 0 ]; then
          node --no-warnings "--env-file=$SL/.env.production.local" scripts/audit/repair-recheck.mjs run --run="$RUN/recheck" --max-calls="$((RC_PAGES * 2))" --apply >> "$RUN/run.log" 2>&1
          echo "$(stamp) day: recheck exit $? ($(grep -o 'repair-recheck: .*' "$RUN/run.log" | tail -n 1 | head -c 300))"
        fi
      fi
      exit 0
    fi
    echo "$(stamp) day: $RUN (cap $CAP calls, weekly max $ROUTE_JUDGE_WEEKLY_MAX%)"
    RC_CALLS=0
    if [ "$RECHECK" -gt 0 ]; then
      # Drawn once a day with the round (kept on a resume): its calls come out of the risk stratum and the cap.
      if [ ! -f "$RUN/recheck/recheck.jsonl" ] && [ -f "$RUN/draw.json" ]; then mkdir -p "$RUN/recheck"; : > "$RUN/recheck/recheck.jsonl"; fi
      RC_OUT=$(node --no-warnings "--env-file=$SL/.env.production.local" scripts/audit/repair-recheck.mjs draw --run="$RUN/recheck" --max="$RECHECK") || RC_OUT='{"pages":0}'
      RC_PAGES=$(printf '%s' "$RC_OUT" | tail -n 1 | sed -n 's/.*"pages":\([0-9]*\).*/\1/p'); RC_PAGES=${RC_PAGES:-0}
      RC_CALLS=$((RC_PAGES * 2))
      RISK=$(( RISK - (RC_CALLS + 4) / 5 )); [ "$RISK" -lt 0 ] && RISK=0
      echo "$(stamp) day: repaired-627 stratum: $RC_PAGES page(s), $RC_CALLS call(s) out of the risk stratum (risk now $RISK books)"
    fi
    "${NODE[@]}" draw --run "$RUN" --uniform "$UNIFORM" --risk "$RISK" --alloc "$ALLOC" || { echo "$(stamp) day: draw failed"; exit 1; }
    "${NODE[@]}" run --run "$RUN" --concurrency 5 --max-calls "$((CAP - RC_CALLS))" >> "$RUN/run.log" 2>&1
    rc=$?
    tail -n 4 "$RUN/run.log" | sed 's/^/    /'
    echo "$(stamp) day: run exit $rc"
    if [ "$RC_CALLS" -gt 0 ]; then
      node --no-warnings "--env-file=$SL/.env.production.local" scripts/audit/repair-recheck.mjs run --run="$RUN/recheck" --max-calls="$RC_CALLS" --apply >> "$RUN/run.log" 2>&1
      echo "$(stamp) day: recheck exit $? ($(grep -o 'repair-recheck: .*' "$RUN/run.log" | tail -n 1 | head -c 300))"
    fi
    if [ "$CONTROLS" -gt 0 ]; then
      node --no-warnings "--env-file=$SL/.env.production.local" scripts/audit/quality-sample-controls.mjs --run "$RUN" --n "$CONTROLS" --apply >> "$RUN/run.log" 2>&1
      echo "$(stamp) day: controls exit $? ($(grep -o 'controls [^ ]*: .*' "$RUN/run.log" | tail -n 1))"
    fi
    ;;
  week)
    # The week that ended yesterday: Monday..Sunday when cron runs this on Monday.
    WEEK=$(date -u -d '7 days ago' +%Y%m%d)
    MARK="$BASE/posted-$WEEK"
    [ -f "$MARK" ] && { echo "$(stamp) week $WEEK: already posted ($(cat "$MARK"))"; exit 0; }
    runs=()
    for i in 7 6 5 4 3 2 1; do d="$BASE/pf-daily-$(date -u -d "$i days ago" +%Y%m%d)"; [ -f "$d/draw.json" ] && runs+=("$d"); done
    [ ${#runs[@]} -eq 0 ] && { echo "$(stamp) week $WEEK: no daily round ran; nothing to post"; exit 0; }
    out=$("${NODE[@]}" pool --title "Daily paired-fifths lane" --label "week from $WEEK, cloudlayer" --post --issue "$ISSUE" --repo "$REPO" "${runs[@]}") || { echo "$(stamp) week $WEEK: pool failed"; exit 1; }
    url=$(printf '%s\n' "$out" | grep -o 'https://github.com/[^ ]*' | tail -n 1)
    echo "${url:-posted} $(stamp)" > "$MARK"
    echo "$(stamp) week $WEEK: ${#runs[@]} round(s) pooled → ${url:-posted}"
    if [ "$RECHECK" -gt 0 ] && [ ! -f "$BASE/posted-recheck-$WEEK" ]; then
      node --no-warnings "--env-file=$SL/.env.production.local" scripts/audit/repair-recheck.mjs report --post --issue=627 --repo="$REPO" > "$BASE/posted-recheck-$WEEK.log" 2>&1 \
        && date -u +%FT%TZ > "$BASE/posted-recheck-$WEEK"
      echo "$(stamp) week $WEEK: repair re-check table → v3#627 (exit $?)"
    fi
    ;;
  *)
    echo "usage: paired-fifths-daily.sh day | week" >&2; exit 2 ;;
esac
