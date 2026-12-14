#!/bin/bash
# Step 4 of infrastructure/hetzner-down.md, on the rescue box, as root: restore Postgres from the pgBackRest
# repository (newest backup, then every archived WAL segment), promote, and check. restore.sh starts it detached.
# Needs /etc/sl-postgres/s3.env and /etc/sl-postgres/backup.cipher (restore.sh puts them there from the bundle).
# Writes one line per step to /root/hetzner-down/timings.log, the checks to pg-checks.txt and its exit code to
# pg.done (0 = restored, promoted, checked).
# PRIOR ART: postgres-selfhost/backup/restore-drill.sh `full` — the same restore to a chosen TIME, checked against
# marker rows a live primary wrote; here there is no primary, so it restores to the end of the archive.
set -uo pipefail
OUT=/root/hetzner-down; mkdir -p "$OUT"
stamp() { echo "$(date -u +%FT%TZ) $*" | tee -a "$OUT/timings.log"; }
SRC=/opt/sl-src/infrastructure/postgres-selfhost; PG=17; DATA=/var/lib/postgresql/$PG/main
PGLOG=/var/log/postgresql/postgresql-$PG-main.log
psqlc() { sudo -u postgres psql -X -At -v ON_ERROR_STOP=1 -d postgres "$@"; }
br() { sudo -u postgres pgbackrest --stanza=sl "$@"; }
done_() { echo "$1" > "$OUT/pg.done"; stamp "pg: exit $1"; exit "$1"; }
rm -f "$OUT/pg.done"
stamp "pg: start"
# never on a box that serves: this replaces the data directory
[ -f /etc/sl-postgres/is-primary ] && { stamp "pg: this box is a primary (/etc/sl-postgres/is-primary): refusing"; done_ 12; }
bash "$SRC/backup/setup-repo.sh" > "$OUT/pg-setup-repo.log" 2>&1 || { stamp "pg: setup-repo.sh failed: $(tail -2 "$OUT/pg-setup-repo.log" | tr '\n' ' ')"; done_ 10; }
# the first read of the bucket: a refused key or a wrong passphrase stops here, before anything is replaced
br info --output=json > "$OUT/pg-info.json" 2> "$OUT/pg-info.err" || { stamp "pg: the repository cannot be read: $(head -c 300 "$OUT/pg-info.err")"; done_ 11; }
stamp "pg: repository readable: $(python3 -c 'import json,datetime as d;j=json.load(open("'"$OUT"'/pg-info.json"))[0];b=j["backup"];f=lambda t:d.datetime.fromtimestamp(t,d.timezone.utc).strftime("%FT%TZ");print(len(b),"backups; newest",b[-1]["label"],b[-1]["type"],"ended",f(b[-1]["timestamp"]["stop"]))')"
systemctl stop "postgresql@$PG-main"
mkdir -p "$DATA" && chown postgres:postgres "$DATA" && chmod 700 "$DATA"
stamp "pg: restore of the files start"
# --archive-mode=off: a copy must never push its WAL into the production repository (the read-only key could not,
# but the copy must not try). No --target-action: pgBackRest refuses it together with the default type.
br --delta --archive-mode=off --process-max=16 restore > "$OUT/pg-restore.log" 2>&1 || { stamp "pg: restore FAILED: $(tail -3 "$OUT/pg-restore.log" | tr '\n' ' ' | cut -c1-300)"; done_ 13; }
stamp "pg: restore of the files done ($(du -sh "$DATA" | cut -f1))"
# A copy follows nothing and launches nothing: no logical workers (the restored catalog may hold subscriptions),
# no pg_cron jobs, no upstream.
printf "\n# hetzner-down: a rescue copy follows nothing and launches no jobs\nmax_logical_replication_workers = 0\ncron.launch_active_jobs = off\nprimary_conninfo = ''\nprimary_slot_name = ''\n" >> "$DATA/postgresql.auto.conf"
systemctl start "postgresql@$PG-main"
# WAL replay to the end of the archive, then Postgres promotes itself. Measured 2026-12-09: 19 h of WAL (1,105
# segments) in 283 s. The wait allows 2 h.
for _ in $(seq 1 1440); do [ "$(psqlc -c 'select pg_is_in_recovery()' 2>/dev/null)" = f ] && break; sleep 5; done
[ "$(psqlc -c 'select pg_is_in_recovery()' 2>/dev/null)" = f ] || { stamp "pg: still replaying WAL after 2 h (tail $PGLOG)"; done_ 14; }
stamp "pg: promoted"
# local catalog change only; never DROP a subscription (that reaches for the publisher's slot)
for s in $(psqlc -c "select quote_ident(subname) from pg_subscription where subenabled" 2>/dev/null); do psqlc -c "alter subscription $s disable" >/dev/null; done
{
  echo "timeline=$(psqlc -c 'select timeline_id from pg_control_checkpoint()')"
  echo "last_replayed_transaction=$(grep -h 'last completed transaction was at log time' "$PGLOG" | tail -1 | sed 's/.*log time //')"
  echo "archive_mode=$(psqlc -c 'show archive_mode') cron.launch_active_jobs=$(psqlc -c 'show cron.launch_active_jobs') max_logical_replication_workers=$(psqlc -c 'show max_logical_replication_workers')"
  echo "subscriptions=$(psqlc -c 'select count(*) from pg_subscription') enabled=$(psqlc -c 'select count(*) from pg_subscription where subenabled')"
  echo "listen_addresses=$(psqlc -c 'show listen_addresses')"
  # plain-count.sql refuses anything but a plain table, so this superuser session runs no code from the copy
  echo "page_translations=$(psqlc -v rel=public.page_translations -f "$SRC/front/sql/plain-count.sql" 2>&1 | tail -1)"
  echo "bph_works=$(psqlc -v rel=public.bph_works -f "$SRC/front/sql/plain-count.sql" 2>&1 | tail -1)"
  echo "public_tables=$(psqlc -c "select count(*) from pg_tables where schemaname='public'")"
  echo "invalid_indexes=$(psqlc -c 'select count(*) from pg_index where not indisvalid')"
  echo "database_size=$(psqlc -c "select pg_size_pretty(pg_database_size('postgres'))")"
} > "$OUT/pg-checks.txt" 2>&1
cat "$OUT/pg-checks.txt"
# restored means: out of recovery, the main table counted, no logical worker able to start
if [[ "$(sed -n 's/^page_translations=//p' "$OUT/pg-checks.txt")" =~ ^[0-9]+$ ]] && grep -q 'max_logical_replication_workers=0' "$OUT/pg-checks.txt"; then done_ 0; else done_ 15; fi
