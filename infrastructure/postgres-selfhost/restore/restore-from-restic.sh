#!/bin/bash
# Restore the weekly Supabase backup (scripts/workers/backup-supabase.sh, restic tag `supabase`) into the
# Postgres on a box built by install.sh (v3 #632). Run on a box that holds the restic credentials; the
# box being restored needs none: the dump is streamed to it over ssh, zstd-compressed.
# PRIOR ART: the RESTORE note in scripts/workers/backup-supabase.sh (one psql, ON_ERROR_STOP=0) — it loses
# bph_works (see pre-fixups.sql) and builds the indexes inside the same pass, so they cannot be timed.
#
#   restore-from-restic.sh <ssh-target> [snapshot-id]       # default: the newest `supabase` snapshot
#   ALL=1 restore-from-restic.sh …   # the production copy: every table's rows, personal data included
#                                    # (stage 1). Without ALL=1 the personal-data rows are left out (scratch box).
# Phase 1 (this script): fresh `postgres` database, pre-fixups.sql, schema + rows (split-restore.py).
# Phase 2: restore/post-data.sh on the box (indexes, constraints, policies, grants), then the steady profile.
set -euo pipefail
TARGET="${1:?ssh target}"; SNAP="${2:-latest}"
SRC=/opt/sl-postgres/src/postgres-selfhost
OUT="${OUT:-/var/lib/sl-postgres/restore}"
# shellcheck disable=SC1091
source "${RESTIC_ENV_FILE:-/root/.config/restic-hetzner.env}"
# restic >= 0.17 fetches blobs in parallel for dump: measured 47 MB/s (0.20.0) against 8-18 MB/s (0.16.4,
# Ubuntu 24.04's package) on 2026-11-20, i.e. about 75 minutes instead of 3-7 hours for the 208 GB dump.
RESTIC="${RESTIC:-restic}"
SSH=(ssh -o BatchMode=yes -o ServerAliveInterval=30 -o ServerAliveCountMax=20 "$TARGET")
"${SSH[@]}" "set -e; mkdir -p $OUT; rm -f $OUT/*.json $OUT/*.jsonl $OUT/*.log $OUT/post.sql
  sudo -u postgres psql -X -q -d template1 -c 'drop database if exists postgres with (force)' -c \"create database postgres template template0 encoding 'UTF8' locale_provider icu icu_locale 'en-US' locale 'en_US.UTF-8'\"
  sudo -u postgres psql -X -q -v ON_ERROR_STOP=1 -d postgres -f $SRC/restore/pre-fixups.sql
  date -u +%FT%TZ > $OUT/started"
"$RESTIC" dump --tag supabase "$SNAP" supabase.sql | zstd -q -1 -T2 \
  | "${SSH[@]}" "unzstd -q | python3 -I $SRC/restore/split-restore.py --out $OUT ${ALL:+--all}"
"${SSH[@]}" "cat $OUT/done.json"
