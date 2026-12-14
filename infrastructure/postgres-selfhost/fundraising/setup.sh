#!/usr/bin/env bash
# The fundraising database and its own PostgREST on a box of this kit (v3 #2227). Run as root on the box, from this
# directory. PRIOR ART: ../install.sh + ../front/install.sh build the library's; this one shares the Postgres, the
# Caddy and the tunnel, and nothing else: own database, roles, signing secret, caller table, process and port.
#   setup.sh base       primary: roles, the empty database, helpers, secrets (made once, kept)   [re-runnable]
#   setup.sh grants     primary: after load.sh: row policies, grants, the sign-in table          [re-runnable]
#   setup.sh service    both boxes: config and unit; started and enabled on the primary only
#   setup.sh remove     stop the service and delete the unit; the database stays
# Never restarts Postgres, the library's PostgREST or Caddy. The Caddy route is in ../front/Caddyfile.
# Failover: after the promote in ../README.md, `setup.sh service` on the new primary (secrets copied there already).
set -euo pipefail
umask 077
here=$(dirname "$(readlink -f "$0")"); E=/etc/sl-postgres/fundraising
q() { sudo -u postgres env PGOPTIONS="-c client_min_messages=warning" psql -X -q -At -v ON_ERROR_STOP=1 "$@"; }
primary() { [ "$(q -d postgres -c 'select pg_is_in_recovery()')" = f ]; }
case "${1:-}" in
  base)
    primary || { echo "not the primary"; exit 1; }
    install -d -m 700 "$E"
    for f in authenticator.pw jwt.secret; do [ -s "$E/$f" ] || openssl rand -hex 32 > "$E/$f"; done
    q -d postgres -f - < "$here/roles.sql"
    v=$(python3 -I "$here/../conf/scram-verifier.py" < "$E/authenticator.pw")
    printf "SET log_statement='none';\nSET log_min_duration_statement=-1;\nSET log_min_error_statement='panic';\nALTER ROLE fundraising_authenticator PASSWORD '%s';\n" "$v" | q -d postgres -f -
    [ "$(q -d postgres -c "select count(*) from pg_database where datname='fundraising'")" = 1 ] \
      || q -d postgres -c 'CREATE DATABASE fundraising OWNER fundraising_owner TEMPLATE template0'
    q -d fundraising -f - < "$here/database.sql"; echo "base ok" ;;
  grants)
    primary || { echo "not the primary"; exit 1; }
    q -d fundraising -f - < "$here/grants.sql"; echo "grants ok" ;;
  service)
    [ -s "$E/jwt.secret" ] && [ -s "$E/authenticator.pw" ] || { echo "secrets missing in $E (copy them from the primary)"; exit 1; }
    # application_name: ../alarms/check.sh counts sessions named PostgREST% to tell that the LIBRARY's one is connected
    cat > "$E/postgrest.conf" <<C
db-uri = "postgres://fundraising_authenticator:$(cat "$E/authenticator.pw")@127.0.0.1:5432/fundraising?application_name=fundraising-rest"
db-schemas = "public,blacksea"
db-pool = 8
db-max-rows = 1000
db-pre-request = "private.check_caller"
openapi-mode = "disabled"
jwt-secret = "$(cat "$E/jwt.secret")"
server-host = "127.0.0.1"
server-port = 3011
C
    install -m 644 "$here/postgrest-fundraising.service" /etc/systemd/system/
    systemctl daemon-reload
    if primary; then systemctl enable -q postgrest-fundraising; systemctl restart postgrest-fundraising; echo "service started"
    else echo "service installed, not started (standby)"; fi ;;
  remove)
    systemctl disable --now postgrest-fundraising || true
    rm -f /etc/systemd/system/postgrest-fundraising.service; systemctl daemon-reload ;;
  *) sed -n '2,13p' "$0"; exit 2 ;;
esac
