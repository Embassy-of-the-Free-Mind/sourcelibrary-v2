#!/usr/bin/env bash
# Install the cron lines a snapshot file holds as STAGED (`#STAGED(#<tag>) <line>`) into this box's live crontab (#1447).
#
# PRIOR ART: scripts/workers/lanes-crontab.mjs — installs infrastructure/lanes.tsv rows (page-work lanes) into a marked
# block; these are not lanes and the table feeds the router board. scripts/workers/sync-crontab.sh — reports drift and
# pages on a committed line that is not live, which is why staged lines are commented until this installs them.
#
#   bash scripts/workers/install-staged-crons.sh --tag=1447                       # check: what would be added (default)
#   bash scripts/workers/install-staged-crons.sh --tag=1447 --apply               # back up the crontab, then add them
#   … --crontab-file=infrastructure/gex45-crontab                                 # another box's snapshot (default: crontab.production)
#
# Adds only lines not already live (byte for byte), so a second run adds nothing. Never removes or edits a live line.
# Refuses a snapshot meant for another box: crontab.production is main's, infrastructure/<box>-crontab is <box>'s.
# Exit: 0 nothing to add (or added and verified), 1 lines waiting (check mode), 2 refused or failed.
# Undo: crontab <the .before file it prints>. After --apply, re-snapshot the file (`crontab -l > <file>`) and PR it.
set -uo pipefail

TAG="" FILE="scripts/workers/crontab.production" APPLY=0
for a in "$@"; do
  case "$a" in
    --tag=*) TAG="${a#--tag=}" ;;
    --crontab-file=*) FILE="${a#--crontab-file=}" ;;
    --apply) APPLY=1 ;;
    *) echo "unknown argument: $a" >&2; exit 2 ;;
  esac
done
[[ "$TAG" =~ ^[0-9]+$ ]] || { echo "need --tag=<issue number>" >&2; exit 2; }
cd "$(dirname "$0")/../.." || exit 2
[ -f "$FILE" ] || { echo "no snapshot at $FILE" >&2; exit 2; }

# Which box is this, and which snapshot belongs to it (names as in scripts/workers/lanes-crontab.mjs HOSTNAME_BOX).
case "$(hostname -s)" in
  clawdbot) BOX=main ;; earthai-live) BOX=cloudlayer ;; earthai-l7a) BOX=l7a ;; gex45-1) BOX=gex45 ;; *) BOX="" ;;
esac
case "$(basename "$FILE")" in
  crontab.production) WANT_BOX=main ;;
  *-crontab) WANT_BOX="$(basename "$FILE" -crontab)" ;;
  *) WANT_BOX="" ;;
esac
if [ -z "$BOX" ] || [ "$BOX" != "$WANT_BOX" ]; then
  echo "refused: $FILE is ${WANT_BOX:-no box}'s snapshot and this host ($(hostname -s)) is ${BOX:-not one of the four boxes}" >&2
  exit 2
fi

PREFIX="#STAGED(#$TAG) "
mapfile -t WANTED < <(grep -F "$PREFIX" "$FILE" | grep "^#STAGED(#$TAG) " | cut -c$((${#PREFIX} + 1))-)
[ "${#WANTED[@]}" -gt 0 ] || { echo "no '$PREFIX' lines in $FILE" >&2; exit 2; }

LIVE="$(crontab -l 2>/dev/null)"
TO_ADD=()
for l in "${WANTED[@]}"; do
  if grep -qxF -- "$l" <<<"$LIVE"; then echo "already live: ${l:0:110}"; else TO_ADD+=("$l"); fi
done
if [ "${#TO_ADD[@]}" -eq 0 ]; then echo "nothing to add (${#WANTED[@]} staged line(s) all live)"; exit 0; fi
for l in "${TO_ADD[@]}"; do echo "would add: ${l:0:110}"; done
if [ "$APPLY" -ne 1 ]; then echo "${#TO_ADD[@]} line(s) waiting; run again with --apply to install"; exit 1; fi

BACKUP_DIR="${CRONTAB_BACKUP_DIR:-/root/backups/crontab}"
mkdir -p "$BACKUP_DIR" || exit 2
BACKUP="$BACKUP_DIR/crontab-$(date -u +%Y%m%dT%H%M%SZ).before"
printf '%s\n' "$LIVE" > "$BACKUP" || { echo "could not write the backup; nothing changed" >&2; exit 2; }
[ -s "$BACKUP" ] || [ -z "$LIVE" ] || { echo "backup is empty; nothing changed" >&2; exit 2; }

NEW="$(mktemp)"
{
  [ -n "$LIVE" ] && printf '%s\n' "$LIVE"
  printf '\n# #%s staged lines from %s, installed %s by install-staged-crons.sh\n' "$TAG" "$FILE" "$(date -u +%FT%TZ)"
  printf '%s\n' "${TO_ADD[@]}"
} > "$NEW"
crontab "$NEW" || { echo "crontab refused the new file; nothing changed (backup $BACKUP)" >&2; rm -f "$NEW"; exit 2; }
rm -f "$NEW"

AFTER="$(crontab -l 2>/dev/null)" MISSING=0
for l in "${WANTED[@]}"; do grep -qxF -- "$l" <<<"$AFTER" || { echo "NOT LIVE after install: ${l:0:110}" >&2; MISSING=1; }; done
if [ "$MISSING" -ne 0 ]; then echo "undo: crontab $BACKUP" >&2; exit 2; fi
echo "installed ${#TO_ADD[@]} line(s); backup $BACKUP (undo: crontab $BACKUP)"
echo "next: re-snapshot $FILE from \`crontab -l\` and PR it, so the staged lines read as live"
exit 0
