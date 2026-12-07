#!/bin/bash
# Phase 2 of a restore (v3 #632), on the box, as root: run the dump's post-data section (indexes,
# constraints, triggers, policies, grants, materialized-view refreshes) with every statement timed, then
# ANALYZE, then leave the bulk-load profile for the steady one (WAL archiving to pgBackRest).
# PRIOR ART: infrastructure/mongo-selfhost/backup/build-indexes.js (index builds after a mongorestore).
#
#   post-data.sh [restore-dir]      # default /var/lib/sl-postgres/restore (where split-restore.py wrote)
# Writes: post.log (psql echo + timing + errors), post-timings.tsv (ms, statement head), post-errors.txt.
set -uo pipefail
OUT="${1:-/var/lib/sl-postgres/restore}"
PG=17
CONF=/etc/postgresql/$PG/main/conf.d
HERE="$(cd "$(dirname "$0")" && pwd)"
[ -s "$OUT/post.sql" ] || { echo "no $OUT/post.sql" >&2; exit 1; }
# #983 item 2: this step runs code in `public` as the superuser; refuse while a box login could have changed that code
sudo -u postgres psql -X -At -d postgres -f "$HERE/../front/sql/box-login-closed.sql" >/dev/null \
  || { echo "box login open: close it for this step (front/sql/box-login-closed.sql, header)" >&2; exit 2; }
date -u +%FT%TZ > "$OUT/post.started"
{ echo '\timing on'; cat "$OUT/post.sql"; } | sudo -u postgres psql -X -e -v ON_ERROR_STOP=0 -d postgres > "$OUT/post.log" 2>&1
date -u +%FT%TZ > "$OUT/post.finished"
# statement heads followed by "Time: N ms"
awk '/^(CREATE|ALTER|GRANT|REVOKE|REFRESH|COMMENT|SELECT|SET|SECURITY)/{h=substr($0,1,160)} /^Time: /{print $2 "\t" h}' "$OUT/post.log" \
  | sort -rn > "$OUT/post-timings.tsv"
grep -E '^(psql:|ERROR)' "$OUT/post.log" | grep ERROR > "$OUT/post-errors.txt" || true

sudo -u postgres vacuumdb --analyze-only --jobs=8 -d postgres > "$OUT/analyze.log" 2>&1
date -u +%FT%TZ > "$OUT/analyze.finished"

# steady profile: WAL archived to pgBackRest; takes a restart
rm -f "$CONF/20-load.conf" "$CONF/21-load-memory.conf"
install -m 644 -o postgres -g postgres "$HERE/../conf/20-steady.conf" "$CONF/20-steady.conf"
# the restart, plus giving back the ~60 GB of WAL segments the load profile pre-allocated (trim-wal.sh)
bash "$HERE/trim-wal.sh" --apply || systemctl restart "postgresql@$PG-main"
echo "post-data: $(wc -l < "$OUT/post-errors.txt") errors; slowest:"; head -5 "$OUT/post-timings.tsv"
