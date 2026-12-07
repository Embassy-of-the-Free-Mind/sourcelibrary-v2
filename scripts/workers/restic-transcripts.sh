#!/bin/bash
# PRIOR ART: /root/restic-transcripts.sh on main and gex45 (hand-placed 2026-10-29 for #7673, never in the repo).
#   This is that script, made the same on every box, plus the job-disk folders disk-steward.sh step 1g moves
#   transcripts into (restic stores a link as a link, so the moved folders must be named themselves).
#
# Nightly offsite copy of this box's Claude Code session transcripts to the restic repo the Mongo dumps use
# (Hetzner Object Storage, encrypted, deduplicated, compressed). Snapshots tagged `transcripts` are NEVER forgotten
# (restic-backup.sh prunes only --tag mongodump). This copy is the SECOND copy disk-steward.sh step 1i requires before
# it archives a finished job's transcripts to R2 (#367: Derek 2026-11-21, "with the backup kept as the second copy").
# Install: 30 2 * * * /root/sourcelibrary/scripts/workers/restic-transcripts.sh   (needs /root/.config/restic-hetzner.env)
set -uo pipefail
ENV=${RESTIC_TRANSCRIPTS_ENV:-/root/.config/restic-hetzner.env}
LOG=${RESTIC_TRANSCRIPTS_LOG:-/var/log/sourcelibrary/restic-transcripts.log}
[ -f "$ENV" ] || { echo "$(date -u +%FT%TZ) no restic config $ENV: nothing backed up" >&2; exit 2; }
# shellcheck disable=SC1090
source "$ENV"
mkdir -p "$(dirname "$LOG")"
{
  echo "=== $(date -u +%FT%TZ) transcripts backup start ==="
  paths=()
  # Every Claude home on the box: chats (projects), per-edit code checkpoints (file-history), plans and todos.
  for h in /root/.claude /root/.claude-* /home/*/.claude /home/*/.claude-*; do
    for sub in projects file-history plans todos; do [ -d "$h/$sub" ] && paths+=("$h/$sub"); done
    [ -f "$h/history.jsonl" ] && paths+=("$h/history.jsonl")
  done
  # Where step 1g (and the 2026-11 hand moves) put idle transcript folders on a job disk.
  # restic stores a symlink as a link, so every folder the links in projects/ point into must be listed here.
  # cloudlayer: 10,142 links point into /data/scratch/claude-projects-archive, 1,341 into /data/scratch/sl/claude-projects.
  for d in /mnt/HC_Volume_*/claude-projects /mnt/HC_Volume_*/claude-projects-archive /mnt/HC_Volume_*/claude-projects-moved \
           /data/scratch/sl/claude-projects /data/scratch/claude-projects-archive; do
    [ -d "$d" ] && paths+=("$d")
  done
  # The claude-usage ledger (#367): once a transcript is archived, its count lives only here and in R2's copy.
  [ -d "${CLAUDE_USAGE_LEDGER_DIR:-/var/log/sourcelibrary/claude-usage}" ] && paths+=("${CLAUDE_USAGE_LEDGER_DIR:-/var/log/sourcelibrary/claude-usage}")
  restic backup "${paths[@]}" --tag transcripts --host "$(hostname)" || { echo "BACKUP FAILED"; exit 1; }
  restic snapshots --tag transcripts --host "$(hostname)" --compact | tail -3
  echo "=== $(date -u +%FT%TZ) done ==="
} >> "$LOG" 2>&1
