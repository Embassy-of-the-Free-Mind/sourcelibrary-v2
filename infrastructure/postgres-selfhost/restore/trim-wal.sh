#!/bin/bash
# Give back the WAL segments a bulk load pre-allocated (v3 #632), on the box, as root, after post-data.sh.
# PRIOR ART: none — looked in infrastructure/postgres-selfhost/ and infrastructure/mongo-selfhost/; Postgres
# itself only removes segments OLDER than the last checkpoint, never the recycled ones ahead of it.
#
# The load profile (conf/20-load.conf, max_wal_size 64GB) leaves ~60 GB of recycled segments in pg_wal, all
# named AFTER the current position, so no checkpoint removes them until that much WAL has been written
# (58 GB on sl-web-1, 62 GB on sl-pg-1: the box sat at 78% disk). After a CLEAN shutdown, everything the
# server needs starts at the shutdown checkpoint's REDO segment; later segments are empty spares that Postgres
# re-creates on demand. This stops the cluster, checks the shutdown was clean, removes only segments named
# after the REDO segment, and starts it again.
#
#   trim-wal.sh            # dry run: what would go
#   trim-wal.sh --apply
set -euo pipefail
PG=17; DATA=/var/lib/postgresql/$PG/main; BIN=/usr/lib/postgresql/$PG/bin
APPLY=${1:-}
if [ "$APPLY" = --apply ]; then systemctl stop "postgresql@$PG-main"; fi
ctl=$("$BIN/pg_controldata" "$DATA")
state=$(echo "$ctl" | sed -n 's/^Database cluster state: *//p')
redo=$(echo "$ctl" | sed -n "s/^Latest checkpoint's REDO WAL file: *//p")
[ -n "$redo" ] || { echo "no REDO WAL file in pg_controldata" >&2; exit 1; }
if [ "$APPLY" = --apply ] && [ "$state" != "shut down" ]; then
  echo "cluster state is '$state', not 'shut down': refusing; starting it again" >&2
  systemctl start "postgresql@$PG-main"; exit 1; fi
tl=${redo:0:8}
mapfile -t spare < <(ls "$DATA/pg_wal" | grep -E '^[0-9A-F]{24}$' | awk -v r="$redo" -v t="$tl" 'substr($0,1,8)==t && $0 > r')
echo "state: $state; REDO segment $redo; spare segments after it: ${#spare[@]} ($(( ${#spare[@]} * 16 / 1024 )) GB)"
if [ "$APPLY" = --apply ]; then
  for f in "${spare[@]}"; do rm -f "$DATA/pg_wal/$f"; done
  systemctl start "postgresql@$PG-main"
  echo "removed; pg_wal now $(du -sh "$DATA/pg_wal" | cut -f1)"
fi
