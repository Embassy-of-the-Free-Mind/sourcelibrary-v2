#!/bin/bash
# Install the HTTPS front of our Postgres on a box of this kit (v3 #967, split by #978): Caddy on loopback for
# cloudflared, PostgREST's limits and per-request caller check, the role timeouts, the read-key hardening.
# It does NOT open anything to the network, touch listen_addresses, pg_hba, a firewall or the box login, and it
# does not restart Postgres: only PostgREST and Caddy. The SQL listener for the job boxes is front/listener.sh,
# a separate step with its own checks. Access rules: ACCESS.md.
# PRIOR ART: ../install.sh builds the box (Postgres, PostgREST on loopback); web-box/setup.sh installs Caddy the
# same way. Neither fronts PostgREST.
#
#   front/install.sh --dry-run      print what would change; change nothing (the default when no flag is given)
#   front/install.sh --apply        make the changes; restarts PostgREST and Caddy, never Postgres
#   front/install.sh --uninstall    remove Caddy's front; KEEPS PostgREST's front config (no anon role): putting
#                                   back the stage-0 config would reopen an anonymous role (#978 finding 4)
#   front/install.sh --uninstall --purge   … and drop the caller table, and stop + disable PostgREST (its config
#                                   calls private.check_caller, so it could only refuse every request)
#   front/install.sh render <postgrest|caddy-env>   print one generated file (the test uses it)
#   --no-units      write files and SQL, but do not call systemctl or install Caddy (the test; a box without systemd)
#
# Reads /etc/sl-postgres/front.env (root, 600). No address, port or secret lives in the repo:
#   FRONT_PORT         loopback port Caddy listens on; cloudflared's ingress points at http://127.0.0.1:<it>
# (front.env's PIPELINE_SOURCES, PUBLIC_ADDRESS and DB_HOST belong to front/listener.sh; this script ignores them.)
#
# Refuses before writing anything when /etc/sl-postgres/jwt.secret or authenticator.pw is missing or short (#983 item 4),
# or when ROLE disagrees with pg_is_in_recovery() (lib.sh check_role, #983 item 1).
# Every step is idempotent. The primary only: a replica gets the SQL by streaming, and runs this with
# ROLE=replica to get the files (PostgREST config, Caddy).
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
KIT="$(cd "$HERE/.." && pwd)"
# shellcheck source=lib.sh
. "$HERE/lib.sh"

MODE=dry; PURGE=0; WHAT=
while [ $# -gt 0 ]; do
  case "$1" in
    --dry-run) MODE=dry ;;
    --apply) MODE=apply ;;
    --uninstall) MODE=uninstall ;;
    --purge) PURGE=1 ;;
    --no-units) NO_UNITS=1 ;;
    --restart) die "--restart is front/listener.sh's: the front never restarts Postgres" ;;
    render) MODE=render; WHAT="${2:-}"; shift ;;
    -h|--help) sed -n '2,26p' "$0"; exit 0 ;;
    *) echo "unknown argument: $1" >&2; exit 2 ;;
  esac
  shift
done

read_front_env
: "${FRONT_PORT:?FRONT_PORT not set in $FRONT_ENV}"
[[ "$FRONT_PORT" =~ ^[0-9]+$ ]] || die "FRONT_PORT is not a number"
read_postgrest_conf

# #983 item 4: PostgREST's config is built from two files. A `$(cat …)` of a missing file is an empty string, not an
# error (the substitution's status is lost inside the heredoc), so a missing secret used to write `jwt-secret = ""`
# or an empty password and carry on. Refuse first, in every mode, before anything is written or restarted.
need_secret() {  # need_secret <file> <min bytes> <what>
  [ -f "$1" ] && [ -r "$1" ] || die "$1 missing or unreadable ($3): nothing written"
  local n; n=$(tr -d '\n' < "$1" | wc -c)
  [ "$n" -ge "$2" ] || die "$1 holds $n bytes ($3 needs at least $2): nothing written"
}
need_secrets() {
  need_secret "$ETC_SL/jwt.secret" 32 "the JWT secret; PostgREST refuses one under 32"
  need_secret "$ETC_SL/authenticator.pw" 16 "PostgREST's login password"
}

# ---------------------------------------------------------------------------------------------- generated files
render_postgrest() {
  cat <<EOF
$MARK
# Limits match what Supabase applied (CUTOVER.md "Limits to match Supabase"); ACCESS.md says why each.
db-uri = "postgres://authenticator:$(cat "$ETC_SL/authenticator.pw")@$DB_URI_HOSTPORT/postgres"
db-schemas = "public"
# no db-anon-role: a request without a valid key is refused (401), never run as anon
db-pool = 40
db-max-rows = 1000
db-pre-request = "private.check_caller"
db-extra-search-path = "public,extensions"
openapi-mode = "disabled"
jwt-secret = "$(cat "$ETC_SL/jwt.secret")"
server-host = "$PGRST_HOST"
server-port = $PGRST_PORT
EOF
}
render_caddy_env() {
  cat <<EOF
SL_PGFRONT_PORT=$FRONT_PORT
SL_PGFRONT_UPSTREAM=$PGRST_HOST:$PGRST_PORT
SL_PGFRONT_LOG=$CADDY_LOG_DIR/sl-pg-front.log
EOF
}
CADDY_DROPIN="[Service]
EnvironmentFile=$ETC_SL/front-caddy.env
ExecStart=
# not \`caddy run --environ\`: that prints the environment to the journal at every start (#917)
ExecStart=/usr/bin/caddy run --config $CADDY_DIR/Caddyfile"

if [ "$MODE" = render ]; then
  case "$WHAT" in
    postgrest) need_secrets; render_postgrest ;; caddy-env) render_caddy_env ;;
    hba|listener|nft) die "render $WHAT moved to front/listener.sh (#978)" ;;
    *) die "render what? postgrest|caddy-env" ;;
  esac
  exit 0
fi

echo "front/install.sh: mode=$MODE role=$ROLE box=$(hostname -s)"
echo "  the HTTPS front only: Caddy on 127.0.0.1, PostgREST's config, the caller check. No listener, no firewall, no Postgres restart."

if [ "$MODE" = uninstall ]; then
  if [ -f "$SYSTEMD_DIR/caddy.service.d/sl-pg-front.conf" ] || [ -f "$ETC_SL/front-caddy.env" ]; then
    sysd disable --now caddy 2>/dev/null || true
    rm -f "$SYSTEMD_DIR/caddy.service.d/sl-pg-front.conf" "$ETC_SL/front-caddy.env"
    restore_file "$CADDY_DIR/Caddyfile"
    say "removed Caddy's front (cloudflared now has nothing to reach)"
  fi
  # The front's PostgREST config stays: no anon role, the caller check. The .pre-front copy (stage 0: anon role,
  # OpenAPI, no limits) is kept beside it for a human, never put back by a script.
  [ -f "$PGRST_CONF.pre-front" ] && say "kept       $PGRST_CONF (the stage-0 copy $PGRST_CONF.pre-front has an anon role: not restored)"
  if [ "$ROLE" = primary ] && [ "$PURGE" = 1 ]; then
    sysd disable --now postgrest 2>/dev/null || true
    say "stopped and disabled postgrest (its config calls private.check_caller)"
    q -c 'DROP SCHEMA IF EXISTS private CASCADE'; say "dropped schema private (callers)"
  fi
  sysd daemon-reload 2>/dev/null || true
  if [ "$PURGE" = 0 ]; then sysd try-restart postgrest 2>/dev/null || true; fi
  echo "uninstalled the front. The SQL listener, if installed, is front/listener.sh --uninstall."
  exit 0
fi

# 1. Preflight: what is there now.
echo "1. preflight"
need_secrets
if [ "$NO_UNITS" = 1 ]; then say "caddy: units skipped (--no-units)"
elif command -v "$CADDY" >/dev/null; then say "caddy: $($CADDY version | cut -d' ' -f1)"
else say "caddy: not installed (would install from Caddy's apt repo, as web-box/setup.sh)"; fi
check_role
if [ "$ROLE" = primary ]; then
  say "role settings now: $(q -c "select string_agg(r.rolname || ' ' || array_to_string(s.setconfig, ','), '; ') from pg_db_role_setting s join pg_roles r on r.oid = s.setrole where r.rolname in ('anon','authenticated','authenticator','service_role')")"
  # Two queries, not one CASE: the subquery on the table is planned even when to_regclass says it is absent, and
  # errors (found on sl-pg-1's first install, #976).
  if [ "$(q -c "select to_regclass('private.api_callers') is null")" = t ]; then say "caller table: absent"
  else say "caller table: $(q -c 'select count(*) from private.api_callers') rows"; fi
  say "public SECURITY DEFINER functions owned by a superuser (a read or write key runs them with superuser rights; ACCESS.md): $(q -c "select count(*) from pg_proc p join pg_roles r on r.oid = p.proowner where p.pronamespace = 'public'::regnamespace and p.prosecdef and r.rolsuper")"
fi

# 2. SQL (primary only; a replica receives it by streaming).
echo "2. SQL: role timeouts (conf/roles.sql), caller table and check (sql/callers.sql), read-key hardening (sql/read-key-hardening.sql)"
if [ "$ROLE" = primary ]; then
  if [ "$MODE" = dry ]; then
    say "would apply conf/roles.sql, sql/callers.sql, sql/read-key-hardening.sql"
    say "views/matviews the read key may write today (hardening revokes): $(q -c "select count(*) from pg_class c where c.relnamespace='public'::regnamespace and c.relkind in ('v','m') and (has_table_privilege('anon', c.oid, 'INSERT') or has_table_privilege('anon', c.oid, 'UPDATE') or has_table_privilege('anon', c.oid, 'DELETE'))")"
  else
    q -f "$KIT/conf/roles.sql"
    q -f "$HERE/sql/callers.sql"
    q -f "$HERE/sql/read-key-hardening.sql"
    say "applied"
  fi
fi

# 3. PostgREST: limits, no anon role, the per-request check.
echo "3. PostgREST config"
put_file "$PGRST_CONF" 640 "root:${PG_OWNER#*:}" "$(render_postgrest)"

# 4. Caddy, the proxy cloudflared talks to. Binds 127.0.0.1 only (Caddyfile `bind`).
echo "4. Caddy (loopback only)"
put_file "$ETC_SL/front-caddy.env" 640 root:caddy "$(render_caddy_env)"
put_file "$CADDY_DIR/Caddyfile" 644 root:root "$(cat "$HERE/Caddyfile")"
put_file "$SYSTEMD_DIR/caddy.service.d/sl-pg-front.conf" 644 root:root "$CADDY_DROPIN"
if [ "$MODE" = apply ]; then
  if [ "$NO_UNITS" = 0 ] && ! command -v "$CADDY" >/dev/null; then
    curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | gpg --dearmor --yes -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
    curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' > /etc/apt/sources.list.d/caddy-stable.list
    apt-get update -q
    # our Caddyfile is already in place, so the package's first start serves it (loopback), never its :80 default
    DEBIAN_FRONTEND=noninteractive apt-get install -y -q -o Dpkg::Options::=--force-confold caddy
  fi
  install -d -o caddy -g caddy "$CADDY_LOG_DIR" 2>/dev/null || install -d "$CADDY_LOG_DIR"
  chgrp caddy "$ETC_SL/front-caddy.env" 2>/dev/null || true
  if command -v "$CADDY" >/dev/null; then
    ( set -a; . "$ETC_SL/front-caddy.env"; set +a; $CADDY validate --config "$CADDY_DIR/Caddyfile" --adapter caddyfile >/dev/null 2>&1 ) \
      || die "Caddyfile does not validate: nothing restarted"
    say "Caddyfile valid"
  fi
  sysd daemon-reload
  sysd enable caddy >/dev/null 2>&1
  sysd restart caddy
  say "caddy (re)started"
  if [ "$NO_UNITS" = 1 ] || $SYSTEMCTL is-active --quiet postgrest; then sysd restart postgrest; say "postgrest restarted with the new config"
  else say "postgrest is not running; it starts with the new config"; fi
fi

echo
if [ "$MODE" = dry ]; then
  echo "dry run: ${#CHANGED[@]} file(s) would change; nothing was written. Run with --apply."
else
  echo "applied. Postgres was not restarted and does not need to be."
  echo "next: keys.py mint (ACCESS.md, Keys); cloudflared ingress → http://127.0.0.1:<FRONT_PORT>"
fi
