#!/bin/bash
# Pause and resume a box's bulk Mongo writers for the Atlas cutover (#346 stage 2, CUTOVER.md).
# PRIOR ART: scripts/maintenance/lane-stops.mjs (one lane's STOP file; a cutover needs every lane at once and
#   back exactly as it was), scripts/lib/pause.mjs (processing_control.paused_phases: lives IN the database being
#   moved, and crons/archivers/jobs outside the pipeline do not read it). Neither restores a crontab.
#
#   writers.sh status            crontab state + every process holding a Mongo connection (port 27017)
#   writers.sh pause [--dry-run] save the crontab, comment every line that can write Mongo, list the holders
#   writers.sh resume            put the saved crontab back byte for byte (sha256 checked)
#
# Which cron lines pause: those naming sourcelibrary, node, mongo, a watchdog, or `claude-job.sh sweep` (it would
# resume a job that writes). Everything else (backups, quota meters, box mesh) keeps running. PAUSE_ALL=1 pauses all.
# Long-running holders are LISTED, never killed here: a process keeps the connection it opened, so after the env
# file changes each one must be restarted (TERM it; its watchdog or cron relaunches it on resume). Saved state:
# /root/.sl-db/cutover/ (crontab.saved, crontab.sha256, holders-at-pause.txt). Prints no secret, no address.
set -euo pipefail
D=/root/.sl-db/cutover; MARK='#CUTOVER-PAUSED# '
mkdir -p "$D"; chmod 700 "$D"
PAT='sourcelibrary|node |node$|mongo|watchdog|claude-job.sh sweep'
[ "${PAUSE_ALL:-0}" = 1 ] && PAT='.'

holders() {
  ss -tnpH state established '( dport = :27017 )' 2>/dev/null | grep -o 'pid=[0-9]*' | cut -d= -f2 | sort -u | while read -r p; do
    printf '%s\t%s\t%s\n' "$p" "$(ps -o etime= -p "$p" | tr -d ' ')" "$(ps -o args= -p "$p" | cut -c1-160)"
  done | grep -v docker-proxy || true
}

CUR=$(crontab -l 2>/dev/null || true)
paused_n() { grep -c "^$MARK" <<<"$CUR" || true; }
case "${1:-status}" in
status)
  if [ "$(paused_n)" -gt 0 ]; then echo "crontab: PAUSED ($(paused_n) lines), saved $(stat -c %y "$D/crontab.saved" | cut -c1-19)"
  else echo "crontab: running ($(grep -v '^\s*#' <<<"$CUR" | grep -c .) active lines)"; fi
  echo "processes holding a Mongo connection:"; holders | sed 's/^/  /'
  ;;
pause)
  [ "$(paused_n)" -gt 0 ] && { echo "already paused; resume first" >&2; exit 1; }
  new=$(printf '%s\n' "$CUR" | awk -v m="$MARK" -v pat="$PAT" '
    /^[[:space:]]*#/ || /^[[:space:]]*$/ || /^[A-Za-z_]+=/ { print; next }
    $0 ~ pat { print m $0; next } { print }')
  n=$(printf '%s\n' "$new" | grep -c "^$MARK" || true)
  if [ "${2:-}" = --dry-run ]; then echo "would pause $n cron lines:"; printf '%s\n' "$new" | grep "^$MARK" | cut -c1-120 | sed 's/^/  /'; echo "holders:"; holders | sed 's/^/  /'; exit 0; fi
  printf '%s\n' "$CUR" > "$D/crontab.saved"; sha256sum < "$D/crontab.saved" > "$D/crontab.sha256"; chmod 600 "$D"/*
  printf '%s\n' "$new" | crontab -
  holders > "$D/holders-at-pause.txt"
  echo "[$(date -u +%FT%TZ)] paused $n cron lines; $(wc -l < "$D/holders-at-pause.txt") processes still hold a Mongo connection (stop them by hand, list in $D/holders-at-pause.txt)"
  holders | sed 's/^/  /'
  ;;
resume)
  [ -f "$D/crontab.saved" ] || { echo "nothing saved" >&2; exit 1; }
  crontab "$D/crontab.saved"
  if crontab -l | sha256sum | cmp -s - "$D/crontab.sha256"; then echo "[$(date -u +%FT%TZ)] resumed: crontab identical to the one saved at pause"
  else echo "RESUME MISMATCH: crontab differs from the saved copy ($D/crontab.saved)" >&2; exit 1; fi
  mv "$D/crontab.saved" "$D/crontab.saved.$(date -u +%Y%m%dT%H%M%SZ)"
  ;;
*) echo "usage: writers.sh status|pause [--dry-run]|resume" >&2; exit 64 ;;
esac
