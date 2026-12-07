#!/bin/bash
# Restore drills for the pgBackRest repository (v3 #632), as root.
# PRIOR ART: backup/pitr-rehearsal.sh (stage 0: the same proof on a 2.4 GB subset cluster, repo on the box's
# own disk) and infrastructure/mongo-selfhost/backup/restore-test.sh (state file + page on failure).
#
#   restore-drill.sh markers          # PRIMARY: three marker rows ~70 s apart, WAL switched after each;
#                                     # prints their times. Pick a minute between marker 2 and 3.
#   restore-drill.sh full '<time>'    # A BOX THAT IS NOT SERVING (the replica before it follows, or a spare
#                                     # x86 box): stop its cluster, restore the newest backup + WAL to <time>,
#                                     # promote with archive_mode off and no logical workers (its
#                                     # subscriptions disabled), check the markers, time it.
#   restore-drill.sh verify           # monthly timer on the replica: pgbackrest verify reads and checks every
#                                     # file in the repository (no room on a 320 GB replica for a second copy)
# Writes /var/lib/sl-postgres/restore-drill.json {at, kind, ok, seconds, note}; alarms/check.sh pages when
# ok is false or the drill is more than 35 days old. Never run `full` on the primary: it replaces the data.
set -uo pipefail
PG=17; DATA=/var/lib/postgresql/$PG/main
STATE=/var/lib/sl-postgres; mkdir -p "$STATE"
OUT=$STATE/restore-drill.json
psqlc() { sudo -u postgres psql -X -At -v ON_ERROR_STOP=1 -d postgres "$@"; }
br() { sudo -u postgres pgbackrest --stanza=sl "$@"; }
record() { # record <kind> <ok true|false> <seconds> <note>
  python3 -c 'import json,sys; json.dump({"at":sys.argv[1],"kind":sys.argv[2],"ok":sys.argv[3]=="true","seconds":int(sys.argv[4]),"note":sys.argv[5]}, open(sys.argv[6],"w"))' \
    "$(date -u +%FT%TZ)" "$1" "$2" "$3" "$4" "$OUT"; cat "$OUT"; echo; }
case "${1:-}" in
  markers)
    [ "$(psqlc -c 'select pg_is_in_recovery()')" = f ] || { echo "markers go on the primary" >&2; exit 2; }
    psqlc -q -c "create schema if not exists sl_ops" \
          -c "create table if not exists sl_ops.restore_markers (n int, label text, at timestamptz default clock_timestamp())"
    label="drill-$(date -u +%Y%m%dT%H%M)"
    for n in 1 2 3; do
      psqlc -c "insert into sl_ops.restore_markers (n, label) values ($n, '$label') returning n, label, at" -c "select pg_switch_wal()" | head -1
      [ "$n" -lt 3 ] && sleep 70
    done
    # make sure the segment holding marker 3 reaches the bucket before anyone restores past it
    sleep 5; psqlc -c "select pg_switch_wal()" >/dev/null; echo "label=$label" ;;
  full)
    T="${2:?target time, e.g. '2026-11-21 23:41:00+00'}"; LABEL="${3:-}"
    # The file alone refuses, whether or not Postgres answers: a primary whose Postgres is stopped is still
    # the primary, and this would restore over its data (as replica/make-replica.sh refuses).
    [ -f /etc/sl-postgres/is-primary ] && {
      echo "this box is the primary (/etc/sl-postgres/is-primary): refusing" >&2; exit 2; }
    t0=$(date +%s)
    systemctl stop "postgresql@$PG-main"
    mkdir -p "$DATA" && chown postgres:postgres "$DATA" && chmod 700 "$DATA"
    # --archive-mode=off: a restored copy must never push its own WAL (a new timeline) into the production repo
    if ! br --delta --type=time --target="$T" --target-action=promote --archive-mode=off --process-max=16 restore \
         > "$STATE/restore-drill.log" 2>&1; then
      record full false $(( $(date +%s) - t0 )) "pgbackrest restore failed: tail $STATE/restore-drill.log"; exit 1; fi
    t1=$(date +%s)
    # The restored copy carries the primary's subscription to Supabase, ENABLED, with its connection string
    # (v3 #1148). Promoted, it would start an apply worker that tries to take Supabase's slot. No logical
    # workers at all on a drill copy; the restored primary_conninfo/primary_slot_name (left by an old
    # switchback) are cleared so the copy cannot look like a replica of anything.
    printf "\n# restore-drill.sh: a drill copy never follows anything\nmax_logical_replication_workers = 0\nprimary_conninfo = ''\nprimary_slot_name = ''\n" \
      >> "$DATA/postgresql.auto.conf"
    systemctl start "postgresql@$PG-main"
    for _ in $(seq 1 720); do [ "$(psqlc -c 'select pg_is_in_recovery()' 2>/dev/null)" = f ] && break; sleep 5; done
    t2=$(date +%s)
    # Local catalog change only (DISABLE never contacts the publisher); never DROP: that would drop Supabase's slot.
    for s in $(psqlc -c "select quote_ident(subname) from pg_subscription where subenabled" 2>/dev/null); do
      psqlc -c "alter subscription $s disable" >/dev/null; done
    got=$(psqlc -c "select coalesce(string_agg(n::text, ',' order by n), '') from sl_ops.restore_markers ${LABEL:+where label = '$LABEL'}" 2>&1)
    # pinned (#983 item 2): refuses to read it unless it is a plain table, so the drill's superuser runs no code from it
    rows=$(psqlc -v rel=public.page_translations -f "$(dirname "$0")/../front/sql/plain-count.sql" 2>&1)
    note="target $T; files restored in $(( t1 - t0 )) s, WAL replay + promote $(( t2 - t1 )) s; markers present: ${got:-none}; page_translations rows: $rows"
    if [ "$(psqlc -c 'select pg_is_in_recovery()' 2>/dev/null)" = f ] && [ -n "$rows" ] && [[ "$rows" =~ ^[0-9]+$ ]]; then
      record full true $(( t2 - t0 )) "$note"; else record full false $(( t2 - t0 )) "$note"; exit 1; fi ;;
  verify)
    t0=$(date +%s)
    if br --process-max=8 verify > "$STATE/verify.log" 2>&1; then
      record verify true $(( $(date +%s) - t0 )) "pgbackrest verify: every file in the repository read and checked ($(grep -c 'checksum' "$STATE/verify.log" || true) notes)"
    else record verify false $(( $(date +%s) - t0 )) "pgbackrest verify failed: $(tail -3 "$STATE/verify.log" | tr '\n' ' ' | cut -c1-180)"; exit 1; fi ;;
  *) sed -n '2,16p' "$0"; exit 2 ;;
esac
