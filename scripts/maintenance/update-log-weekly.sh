#!/usr/bin/env bash
# update-log-weekly.sh — once a week, start the headless job that writes the public update log's missing entries
# (/updates, src/content/updates/) and merges them. Issue #593; Derek's yes for the scheduled lane 2026-12-09.
#
# PRIOR ART: scripts/maintenance/gex45-idle-alert.sh, whose steward step starts a claude-job from a committed brief
# (scripts/maintenance/gpu-steward-brief.md). That script decides WHETHER to start from a probe; this one starts on a
# calendar, so it keeps only the start, the once-a-week guard and the refusal when the last one is still running.
#
# Runs from cron on cloudlayer, Monday 04:00 UTC (infrastructure/cloudlayer-crontab), so the job's merge lands
# before the 07:00 release; a later merge ships at 13:00. The job's brief is scripts/maintenance/update-log-weekly-brief.md.
#
#   update-log-weekly.sh            start this week's job, unless one ran this ISO week or one is still running
#   update-log-weekly.sh --dry-run  say what it would do; start nothing
#
# Turn it off: touch /data/scratch/sl/update-log-weekly.off   (remove the file to turn it back on)
# It starts at most one job a week (the ISO week is in the state file), and none while an earlier update-log job has
# no done file: a stuck job is reported on #593, never doubled.
set -uo pipefail

SL=${SL:-/data/scratch/sl/sourcelibrary}
JD=${JD:-/data/scratch/sl/claude-jobs}
OFF=${UPDATE_LOG_OFF:-/data/scratch/sl/update-log-weekly.off}
STATE=${UPDATE_LOG_STATE:-/data/scratch/sl/update-log-weekly.state}
BRIEF=${UPDATE_LOG_BRIEF:-$SL/scripts/maintenance/update-log-weekly-brief.md}
CJ=${CLAUDE_JOB:-/root/bin/claude-job.sh}
ISSUE=${ISSUE:-593}
REPO=${REPO:-Embassy-of-the-Free-Mind/sourcelibrary-v3}
DRY=0; [ "${1:-}" = "--dry-run" ] && DRY=1

log() { echo "$(date -u +%FT%TZ) update-log-weekly: $*"; }

[ -f "$OFF" ] && { log "off ($OFF exists); nothing started"; exit 0; }
[ -s "$BRIEF" ] || { log "no brief at $BRIEF; nothing started"; exit 1; }

week=$(date -u +%G-W%V)
if [ "$(cat "$STATE" 2>/dev/null)" = "$week" ]; then log "already started this week ($week)"; exit 0; fi

# An earlier weekly job with no done file is still running, or died and waits on the sweep: never start a second.
# Job names are update-log-YYYY-MM-DD[-suffix]; the job that built this lane (update-log-weekly) does not match.
busy=""
for b in "$JD"/update-log-20[0-9][0-9]-*.brief.txt; do
  [ -e "$b" ] || continue
  n=$(basename "$b" .brief.txt)
  [ -f "$JD/$n.done" ] || busy="$busy $n"
done
if [ -n "$busy" ]; then
  log "REFUSED: earlier job(s) without a done file:$busy"
  if [ "$DRY" = 0 ]; then
    gh issue comment "$ISSUE" --repo "$REPO" --body "**update-log weekly** (\`scripts/maintenance/update-log-weekly.sh\`, $(date -u +%FT%TZ)): this week's job was NOT started, because an earlier one has not finished:${busy}. See \`claude-job.sh status\` on cloudlayer. Next try: next Monday 04:00 UTC, or start it by hand after the stuck job is done." >/dev/null || log "gh comment FAILED"
    echo "$week" > "$STATE"   # one report a week, not one per retry
  fi
  exit 0
fi

name="update-log-$(date -u +%F)"
if [ "$DRY" = 1 ]; then log "[dry-run] would start $name with $BRIEF"; exit 0; fi
out=$("$CJ" start "$name" "$BRIEF" 2>&1); rc=$?
log "start $name rc=$rc ${out//$'\n'/ }"
# A refused start still counts for the week: retrying on every cron tick is how a refusal becomes a storm.
echo "$week" > "$STATE"
if [ $rc -ne 0 ]; then
  gh issue comment "$ISSUE" --repo "$REPO" --body "**update-log weekly**: starting \`$name\` on cloudlayer FAILED (rc=$rc): ${out:0:600}" >/dev/null || log "gh comment FAILED"
  exit 1
fi
