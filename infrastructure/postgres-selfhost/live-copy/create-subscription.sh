#!/bin/bash
# CUTOVER.md "Staying current" step 4, on sl-pg-1 as root (v3 #969): the subscription, with the runbook's statement.
# PRIOR ART: none: the first subscription in the kit.
#
#   <main> live-copy/send-url.sh | ssh <sl-pg-1> 'bash /opt/sl-postgres/src/postgres-selfhost/live-copy/create-subscription.sh'
# stdin: Supabase's postgres URL. The connection string goes to psql on ITS stdin, inside a session that logs no
# statement (log_statement, log_min_duration_statement, log_min_error_statement, pg_stat_statements): the password
# lands only in pg_subscription.subconninfo, which only a superuser reads.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
D=/var/lib/sl-postgres/live-copy
IFACE=${IFACE:-eth0}
mkdir -p "$D"
[ -f /etc/sl-postgres/is-primary ] || { echo "not the primary" >&2; exit 2; }
[ -f "$D/schema-done.json" ] || { echo "no schema-done.json: run fresh-schema.sh first" >&2; exit 2; }
n=$(sudo -u postgres psql -X -At -d postgres -c "select count(*) from pg_subscription")
[ "$n" = 0 ] || { echo "a subscription exists already" >&2; exit 2; }

# baseline for the guard: bytes received on the public interface, and the time (copy starts are counted after it)
cat /sys/class/net/$IFACE/statistics/rx_bytes > "$D/rx.last"; echo 0 > "$D/rx.acc"; : > "$D/rx.history"
rm -f "$D/guard-tripped" "$D"/alarm-*.firing
printf '{"at":"%s","rx_bytes_base":%s}\n' "$(date -u +%FT%TZ)" "$(cat "$D/rx.last")" > "$D/copy-start.json"

ci=$(python3 -I "$HERE/url-env.py" conninfo)
{
  cat <<'SQL'
\set ON_ERROR_STOP 1
SET log_statement = 'none';
SET log_min_duration_statement = -1;
SET log_min_error_statement = 'panic';
SET pg_stat_statements.track_utility = off;
SQL
  # dollar-quoted, so the quotes inside the conninfo need no escaping
  printf 'CREATE SUBSCRIPTION sl_from_supabase\n  CONNECTION $ci969$%s$ci969$\n' "$ci"
  cat <<'SQL'
  PUBLICATION sl_move_pk, sl_move_nopk
  WITH (copy_data = true, binary = true, streaming = on, origin = none, disable_on_error = false);
SQL
} | sudo -u postgres psql -X -q -d postgres 2>&1 | sed -E 's/password=[^ ]*/password=***/g'
unset ci
sudo -u postgres psql -X -At -d postgres -c "select subname, subenabled, subbinary, substream, suborigin from pg_subscription"
