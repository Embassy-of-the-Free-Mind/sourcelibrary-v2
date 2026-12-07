#!/bin/bash
# Pause / resume the BULK rewriters of Supabase tables in this box's root crontab (v3 #969, CUTOVER.md "Staying
# current" step 3). Only the bulk ones: a table copy keeps its own slot on Supabase until it has caught up, and
# Supabase drops a slot 3 GB behind; ordinary pipeline writing (~0.4 GB/h) fits, a bulk rewrite does not.
# PRIOR ART: infrastructure/mongo-selfhost/cutover/writers.sh pauses EVERY writer for a switch window; this pauses
# only the bulk ones, for hours, and leaves the pipeline running.
#
#   rewriters.sh pause     save the crontab (/root/crontab.pre-969.<time>), prefix each matching line with
#                          "# paused-for-969 ", print what it paused and any matching process still running
#   rewriters.sh resume    remove that prefix again (and only that)
#   rewriters.sh status    the paused lines, and matching processes
# A running process is never ended: a line paused while its process runs is reported as RUNNING.
set -euo pipefail
MARK='# paused-for-969 '
PAT=${REWRITER_PATTERN:-'build-ngrams|embed-gemini[.]mjs[^#]*--full|sync-books-catalog[.]mjs[^#]*--full|VACUUM FULL|vacuumdb[^#]*(-f |--full)|pg_repack'}
cmd=${1:-status}
cur=$(crontab -l 2>/dev/null || true)
# a claude session's argv can quote the pattern (its brief does): not a rewriter
paused() { local p; p=$(crontab -l 2>/dev/null | grep -F "$MARK" | cut -c1-240 || true); echo "${p:-  (none)}"; }
running() { pgrep -af -- "$PAT" | grep -vE "pgrep|rewriters[.]sh|claude" || true; }
case "$cmd" in
  pause)
    cp_to=/root/crontab.pre-969.$(date -u +%Y%m%dT%H%M%SZ); printf '%s\n' "$cur" > "$cp_to"
    new=$(printf '%s\n' "$cur" | awk -v pat="$PAT" -v mark="$MARK" '!/^[[:space:]]*#/ && $0 ~ pat {print mark $0; next} {print}')
    if [ "$new" != "$cur" ]; then printf '%s\n' "$new" | crontab -; fi
    echo "saved: $cp_to"
    echo "paused:"; paused
    echo "running now:"; running | sed 's/^/  RUNNING /' ;;
  resume)
    new=$(printf '%s\n' "$cur" | sed "s|^$MARK||")
    if [ "$new" != "$cur" ]; then printf '%s\n' "$new" | crontab -; fi
    echo "resumed; still marked: $(crontab -l | grep -cF "$MARK" || true)" ;;
  status)
    echo "paused:"; paused
    echo "running now:"; running | sed 's/^/  RUNNING /' ;;
  *) echo "usage: rewriters.sh pause|resume|status" >&2; exit 2 ;;
esac
