#!/bin/bash
# Prove a restore to a chosen minute with pgBackRest (v3 #632, question 5), on the box, as root.
# PRIOR ART: infrastructure/mongo-selfhost/backup/pitr-restore.sh (PBM, the same proof for Mongo).
#
#   pitr-rehearsal.sh subset T1 T2 …  # make a second cluster "pitr" (127.0.0.1:5433) holding copies of tables T1…
#   pitr-rehearsal.sh full            # stanza-create + check + full backup, timed
#   pitr-rehearsal.sh markers         # three marker rows ~70 s apart, WAL switched after each; prints the times
#   pitr-rehearsal.sh restore T       # stop, delta restore to time T (between markers 2 and 3), start, verify
#
# CLUSTER=main (default) works on the production copy, stanza "sl". CLUSTER=pitr works on the subset cluster,
# stanza "pitr": the stage 0 box has no room for a full backup of the 200+ GB copy on its own disk, so the
# mechanics are proven on a subset and the full-size backup is a stage 1 measurement against its bucket.
# Logs to /var/lib/sl-postgres/pitr-$CLUSTER/. The marker table is sl_rehearsal.pitr_markers (its own schema).
set -euo pipefail
PG=17; CLUSTER="${CLUSTER:-main}"
case "$CLUSTER" in main) PORT=5432; STANZA=sl ;; pitr) PORT=5433; STANZA=pitr ;; *) echo "CLUSTER=main|pitr" >&2; exit 2 ;; esac
D=/var/lib/sl-postgres/pitr-$CLUSTER; mkdir -p "$D"
psqlc() { sudo -u postgres psql -X -At -v ON_ERROR_STOP=1 -p "$PORT" -d postgres "$@"; }
br() { sudo -u postgres pgbackrest --stanza=$STANZA "$@"; }
case "${1:-}" in
  subset)
    shift; [ "$CLUSTER" = pitr ] || { echo "subset needs CLUSTER=pitr" >&2; exit 2; }
    [ $# -ge 1 ] || { echo "name at least one table" >&2; exit 2; }
    if ! pg_lsclusters -h | awk '{print $2}' | grep -qx pitr; then
      pg_createcluster "$PG" pitr --port=5433 -- --data-checksums
      cat > "/etc/postgresql/$PG/pitr/conf.d/10-pitr.conf" <<EOF
listen_addresses = '127.0.0.1'
shared_buffers = 1GB
wal_level = replica
archive_mode = on
archive_command = 'pgbackrest --stanza=pitr archive-push %p'
archive_timeout = 60
EOF
      systemctl start "postgresql@$PG-pitr"
      psqlc -c "create extension if not exists vector; create extension if not exists pg_trgm; create extension if not exists unaccent"
    fi
    for t in "$@"; do
      sudo -u postgres pg_dump -p 5432 -d postgres --no-owner --no-privileges -t "$t" \
        | sudo -u postgres psql -X -q -p 5433 -d postgres -v ON_ERROR_STOP=0 >> "$D/subset.log" 2>&1
    done
    psqlc -c "select pg_size_pretty(pg_database_size('postgres'))" | tee "$D/subset.size" ;;
  full)
    install -d -o postgres -g postgres /var/lib/pgbackrest /var/spool/pgbackrest /var/log/pgbackrest
    br stanza-create; br check
    s=$(date +%s); br --type=full backup > "$D/full.log" 2>&1; e=$(date +%s)
    echo "{\"full_backup_s\": $((e-s)), \"repo_bytes\": $(du -sb /var/lib/pgbackrest | cut -f1), \"db_bytes\": $(psqlc -c 'select pg_database_size(current_database())')}" | tee "$D/full.json"
    br info >> "$D/full.json.info" ;;
  markers)
    psqlc -c "create schema if not exists sl_rehearsal; create table if not exists sl_rehearsal.pitr_markers(n int primary key, at timestamptz default clock_timestamp())"
    for n in 1 2 3; do
      psqlc -c "insert into sl_rehearsal.pitr_markers(n) values ($n)"; psqlc -c "select pg_switch_wal()" >/dev/null
      psqlc -c "select n, at from sl_rehearsal.pitr_markers where n=$n" | tee -a "$D/markers.txt"
      [ "$n" -lt 3 ] && sleep 70
    done
    sleep 15; br check ;;
  restore)
    T="${2:?target time, e.g. '2026-11-20 18:01:30+00'}"
    s=$(date +%s)
    systemctl stop "postgresql@$PG-$CLUSTER"
    br --delta --type=time "--target=$T" --target-action=promote restore > "$D/restore.log" 2>&1
    systemctl start "postgresql@$PG-$CLUSTER"
    until psqlc -c 'select not pg_is_in_recovery()' 2>/dev/null | grep -q t; do sleep 2; done
    e=$(date +%s)
    got=$(psqlc -c "select string_agg(n::text, ',' order by n) from sl_rehearsal.pitr_markers")
    echo "{\"restore_s\": $((e-s)), \"target\": \"$T\", \"markers_after\": \"$got\"}" | tee "$D/restore.json" ;;
  *) echo "usage: [CLUSTER=main|pitr] $0 subset T…|full|markers|restore T" >&2; exit 2 ;;
esac
