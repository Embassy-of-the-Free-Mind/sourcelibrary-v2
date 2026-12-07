#!/bin/bash
# CUTOVER.md "Staying current" step 1, on sl-pg-1 as root (v3 #969): throw away the old copy and load Supabase's
# schema without data, keys only, ready for the subscription.
# PRIOR ART: restore/restore-from-restic.sh + split-restore.py (load from the weekly dump: data included, so a
# slot cannot start at its point); this one dumps the schema live from Supabase (a read) and holds post-data back.
#
#   <main> live-copy/send-url.sh | ssh <sl-pg-1> 'CONFIRM_DROP=yes bash /opt/sl-postgres/src/postgres-selfhost/live-copy/fresh-schema.sh'
# stdin: one line, Supabase's postgres URL (port is forced to 5432 direct). The password stays in this process's
# environment: never a file, never a command line.
# Writes /var/lib/sl-postgres/live-copy/: pre.sql, post-all.sql, keys.sql, held.sql, hnsw.sql, skipped.sql,
# cron-job.tsv, schema.log, schema-done.json.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
KIT="$HERE/.."
D=/var/lib/sl-postgres/live-copy
PG=17
BIN=/usr/lib/postgresql/$PG/bin
CONF=/etc/postgresql/$PG/main/conf.d
mkdir -p "$D"; chown root:postgres "$D"; chmod 750 "$D"   # postgres reads the dumps (no secret is written here)
log() { echo "$(date -u +%FT%TZ) $*" | tee -a "$D/schema.log"; }
# #983 item 2: this step runs code in `public` as the superuser; refuse while a box login could have changed that code
sudo -u postgres psql -X -At -d postgres -f "$KIT/front/sql/box-login-closed.sql" >/dev/null \
  || { echo "box login open: close it for this step (front/sql/box-login-closed.sql, header)" >&2; exit 2; }
psql_l() { sudo -u postgres psql -X -v ON_ERROR_STOP=1 "$@"; }
# The database sorts text as Supabase's does (v3 #991). Supabase's database is ICU (`datlocprovider = i`), ICU
# locale `en-US`, LC_COLLATE/LC_CTYPE `en_US.UTF-8`. Measured 2026-11-25 on four whole-table orderings
# (books_catalog by title and sort_title, bph_works by title and author): ICU `en-US` gave Supabase's list
# exactly; libc `en_US.UTF-8` differed in 86-99.9% of positions, as did the cluster's `C.UTF-8`. So the database
# is created from template0 with these, whatever the cluster's default, and both sides are checked.
DB_PROVIDER=icu DB_ICU_LOCALE=en-US DB_LOCALE=en_US.UTF-8
DB_WANT="i|en-US|$DB_LOCALE|$DB_LOCALE"   # datlocprovider|datlocale|datcollate|datctype

[ -f /etc/sl-postgres/is-primary ] || { echo "not the primary" >&2; exit 2; }
[ "${CONFIRM_DROP:-}" = yes ] || { echo "set CONFIRM_DROP=yes: this drops the database 'postgres'" >&2; exit 2; }
if [ "$(psql_l -d postgres -XAtc "select count(*) from pg_subscription" 2>/dev/null || echo 0)" != 0 ]; then
  echo "a subscription exists: refusing to drop (drop it by the runbook first)" >&2; exit 2; fi

eval "$(python3 -I "$HERE/url-env.py" env)"
export PGAPPNAME=sl-live-copy-schema

# the publisher's locale must still be the one this script creates, or the copy would sort differently again
pub_loc=$("$BIN/psql" -X -At -v ON_ERROR_STOP=1 -c "select datlocprovider::text||'|'||coalesce(datlocale,'')||'|'||datcollate||'|'||datctype from pg_database where datname = current_database()" 2>/dev/null | tail -1)
[ "$pub_loc" = "$DB_WANT" ] || { log "publisher's database locale is '$pub_loc', this script creates '$DB_WANT': stop before dropping anything (v3 #991)"; exit 3; }
locale -a | grep -qix 'en_US.utf8' || { log "the OS has no en_US.UTF-8 locale (locale-gen en_US.UTF-8): stop"; exit 3; }
log "publisher locale $pub_loc: matches"

log "dump schema from the publisher (read only)"
"$BIN/pg_dump" --schema-only --section=pre-data --no-password > "$D/pre.sql" 2> >(grep -viE 'collation|^DETAIL|^HINT' >&2)
"$BIN/pg_dump" --schema-only --section=post-data --no-password > "$D/post-all.sql" 2> >(grep -viE 'collation|^DETAIL|^HINT' >&2)
# pg_cron's jobs are extension config: a schema-only dump leaves cron.job empty. Copy the definitions, all OFF.
"$BIN/psql" -X -At -v ON_ERROR_STOP=1 -c "\copy (select jobid, schedule, command, nodename, nodeport, database, username, false, jobname from cron.job order by jobid) to '$D/cron-job.tsv'" 2> >(grep -viE 'collation|^DETAIL|^HINT' >&2)
npub=$(grep -cE '^CREATE TABLE public\.' "$D/pre.sql" || true)
log "pre.sql $(wc -c < "$D/pre.sql") bytes, $npub public tables; post-all.sql $(wc -c < "$D/post-all.sql") bytes; $(wc -l < "$D/cron-job.tsv") cron jobs"
[ "$npub" -ge 89 ] || { log "expected 89 public tables in the dump, got $npub: stop"; exit 3; }
unset PGPASSWORD PGHOST PGUSER PGDATABASE PGPORT PGSSLMODE PGOPTIONS

python3 -I "$HERE/split-post.py" "$D/post-all.sql" "$D" | tee -a "$D/schema.log"

log "stop PostgREST and the backup timer (nothing serves from this box during the copy)"
systemctl stop postgrest || true
systemctl disable --now sl-pg-backup.timer || true
rm -f /var/lib/sl-pg-alarms/backup-expected   # armed again by finish (post-copy.sh); a backup of the copy is #968's
log "drop the old copy: $(psql_l -d postgres -XAtc "select pg_size_pretty(pg_database_size('postgres'))") (locale $(psql_l -d template1 -XAtc "select datlocprovider::text||'|'||coalesce(datlocale,'')||'|'||datcollate from pg_database where datname='postgres'"))"
psql_l -d template1 -c "DROP DATABASE postgres WITH (FORCE)"
psql_l -d template1 -c "CREATE DATABASE postgres TEMPLATE template0 ENCODING 'UTF8' LOCALE_PROVIDER $DB_PROVIDER ICU_LOCALE '$DB_ICU_LOCALE' LOCALE '$DB_LOCALE'"
got_loc=$(psql_l -d template1 -XAtc "select datlocprovider::text||'|'||coalesce(datlocale,'')||'|'||datcollate||'|'||datctype from pg_database where datname='postgres'")
[ "$got_loc" = "$DB_WANT" ] || { log "the new database's locale is '$got_loc', not '$DB_WANT': STOP, nothing is loaded into it (v3 #991)"; exit 5; }
log "new database postgres: locale $got_loc"
log "load roles, pre-fixups, pre-data (ON_ERROR_STOP=0: Supabase-only objects fail, as in the restore)"
rm -f "$D/pre-errors.log" "$D/keys-errors.log"
psql_l -d postgres -q -f "$KIT/conf/roles.sql" > /dev/null 2>&1
sudo -u postgres psql -X -q -v ON_ERROR_STOP=0 -d postgres -f "$KIT/restore/pre-fixups.sql" > /dev/null 2>> "$D/pre-errors.log" || true
sudo -u postgres psql -X -q -v ON_ERROR_STOP=0 -d postgres -f "$D/pre.sql" > /dev/null 2>> "$D/pre-errors.log" || true
log "pre-data errors: $(grep -cE "ERROR|could not|No such file|Permission denied" "$D/pre-errors.log" || true)"
log "keys (primary keys and unique constraints)"
sudo -u postgres psql -X -q -v ON_ERROR_STOP=0 -d postgres -f "$D/keys.sql" > /dev/null 2> "$D/keys-errors.log" || true
log "keys errors: $(grep -cE "ERROR|could not|No such file|Permission denied" "$D/keys-errors.log" || true)"
# cron jobs back, inactive (CUTOVER window step 4 turns them on by id)
sudo -u postgres psql -X -q -v ON_ERROR_STOP=1 -d postgres <<SQL
\copy cron.job (jobid, schedule, command, nodename, nodeport, database, username, active, jobname) from '$D/cron-job.tsv'
select setval('cron.jobid_seq', (select max(jobid) from cron.job));
SQL

read -r t pk nopk active <<< "$(psql_l -d postgres -XAt -F' ' -c "
  select count(*), count(*) filter (where exists (select 1 from pg_index i where i.indrelid=c.oid and i.indisprimary)),
         count(*) filter (where not exists (select 1 from pg_index i where i.indrelid=c.oid and i.indisprimary)),
         (select count(*) from cron.job where active)
    from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and c.relkind='r'")"
log "public tables $t (with primary key $pk, without $nopk); active cron jobs $active"

# subscriber settings (CUTOVER step 1): take a restart
install -m 644 -o postgres -g postgres "$KIT/conf/30-subscriber.conf" "$CONF/30-subscriber.conf"
systemctl restart "postgresql@$PG-main"
sleep 3
psql_l -d postgres -XAtc "select name||'='||setting from pg_settings where name in ('max_logical_replication_workers','max_sync_workers_per_subscription')" | tee -a "$D/schema.log"
printf '{"at":"%s","locale":"%s","tables":%s,"pk":%s,"nopk":%s,"pre_errors":%s,"keys_errors":%s}\n' "$(date -u +%FT%TZ)" "$got_loc" "$t" "$pk" "$nopk" \
  "$(grep -cE "ERROR|could not|No such file|Permission denied" "$D/pre-errors.log" || true)" "$(grep -cE "ERROR|could not|No such file|Permission denied" "$D/keys-errors.log" || true)" > "$D/schema-done.json"
cat "$D/schema-done.json"
[ "$t" = 89 ] && [ "$pk" = 85 ] && [ "$nopk" = 4 ] && [ "$active" = 0 ] || { log "table counts are not 89/85/4 with 0 active cron jobs: stop"; exit 4; }
