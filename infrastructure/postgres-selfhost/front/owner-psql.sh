#!/bin/bash
# psql as the owner of `public`, for SQL a person or a script on the Postgres box runs there (v3 #983 item 2).
# PRIOR ART: ACCESS.md and CUTOVER.md said `sudo -u postgres psql`, then `SET ROLE sl_owner;`. That is not a boundary:
# code sl_owner wrote (a trigger, a function a view calls) can run `RESET ROLE` or `RESET SESSION AUTHORIZATION` and is
# the superuser again, because the session's login is (front/test/run.sh reproduces it). The only boundary is a
# session whose LOGIN is not a superuser. This logs in as the box login, sl_pipeline (front/sql/box-role.sql: every
# session starts as sl_owner), over loopback, with the password front/listener.sh keeps on the box.
#
#   front/owner-psql.sh [psql arguments…]     e.g.  front/owner-psql.sh -c 'refresh materialized view public.explore_stats'
#
# Refuses (exit 2) when the box login is not installed (no password file), or when sl_pipeline is a superuser (then
# something made it one: that is the incident, not a reason to carry on). As root on the box. The password goes to
# psql through a 600 PGPASSFILE that is removed at exit; never on a command line.
# Settings: ETC_SL (/etc/sl-postgres), PGPORT (5432), PSQL_BIN (psql), OWNER_PSQL_HOST (127.0.0.1).
set -euo pipefail
ETC_SL="${ETC_SL:-/etc/sl-postgres}"
PW="$ETC_SL/sl_pipeline.pw"
PSQL_BIN="${PSQL_BIN:-psql}"
HOST="${OWNER_PSQL_HOST:-127.0.0.1}"
PORT="${PGPORT:-5432}"
die() { echo "front/owner-psql.sh: $*" >&2; exit 2; }
[ -s "$PW" ] && [ -r "$PW" ] || die "$PW missing: the box login is not installed (front/listener.sh). Until it is, nobody but the superuser can change code in public, so the superuser may run it (CUTOVER.md names in full)"
pw=$(tr -d '\n' < "$PW")
[[ "$pw" =~ ^[A-Za-z0-9]+$ ]] || die "$PW: unexpected characters (listener.sh writes hex)"
PASSFILE=$(umask 077; mktemp "${TMPDIR:-/tmp}/owner-psql.XXXXXX")
trap 'rm -f "$PASSFILE"' EXIT
printf '%s:%s:postgres:sl_pipeline:%s\n' "$HOST" "$PORT" "$pw" > "$PASSFILE"
unset pw
conn="host=$HOST port=$PORT dbname=postgres user=sl_pipeline sslmode=require"
who=$(PGPASSFILE="$PASSFILE" "$PSQL_BIN" -X -At -v ON_ERROR_STOP=1 "$conn" \
      -c "select session_user || ' ' || current_user || ' ' || (select rolsuper from pg_roles where rolname = session_user)") \
  || die "cannot log in as sl_pipeline on $HOST:$PORT (pg_hba: listener.sh writes a loopback line for it)"
[ "$who" = "sl_pipeline sl_owner false" ] || die "unexpected session '$who' (want: sl_pipeline sl_owner false). If sl_pipeline is a superuser, treat it as an incident: ALTER ROLE sl_pipeline NOSUPERUSER NOLOGIN as postgres, then read ACCESS.md"
PGPASSFILE="$PASSFILE" "$PSQL_BIN" -X "$conn" "$@"
