#!/bin/bash
# The front's test, one command (v3 #967, #978): a scratch Postgres 17 + pgvector + pg_cron with the kit's roles and
# tables shaped like ours; front/install.sh and front/listener.sh THEMSELVES run against it (systemctl, ufw and, outside
# a throwaway network namespace, nft are stubs that log); PostgREST 16.6 and Caddy started from the files install.sh
# wrote; the keys from front/keys.py; then front/test/checks.mjs and bench/postgrest-parity.mjs through the front.
# PRIOR ART: bench/postgrest-parity.mjs (the supabase-js shapes, run here through the front); restore/ and
# backup/pitr-rehearsal.sh start scratch clusters, but on a kit box with packages installed. This one installs
# nothing: every binary and file lives under one scratch directory, on loopback, removed at the end.
#
#   infrastructure/postgres-selfhost/front/test/run.sh            # from the repo root, as root (supabase-js, pg from node_modules)
#
# Root is needed for `unshare --net`: the listener's real firewall table is loaded, read back, flushed and
# restored inside a network namespace made for the test and gone with it; the host's rule set is never touched.
# Binaries: PG_BIN (a directory with postgres, initdb, pg_ctl, psql), POSTGREST, CADDY; any not given is fetched
# into the scratch directory: Postgres 17, pgvector and pg_cron from the PGDG apt pool (the .deb unpacked, not
# installed; SHA256 from the Packages index), PostgREST 16.6 (the sha256 ../install.sh pins), Caddy (sha512 from
# the release). Every secret (JWT secret, passwords) is generated here and deleted with the directory.
# KEEP=1 leaves the directory and the processes up for a look. Exit 0 = every check passed.
set -euo pipefail
FRONT="$(cd "$(dirname "$0")/.." && pwd)"
KIT="$(cd "$FRONT/.." && pwd)"
REPO="$(cd "$KIT/../.." && pwd)"
ARCH=$(uname -m)
[ "$(id -u)" = 0 ] || { echo "run as root (unshare --net for the firewall checks)" >&2; exit 2; }
S="$(mktemp -d "${TMPDIR:-/tmp}/sl-pg-front-test.XXXXXX")"
# Postgres will not run as root: the scratch cluster runs as `nobody` (setpriv, nothing installed). The
# directory is traversable (711) so it can reach its own data; every secret file in it stays 600 root.
PGRUN=(setpriv --reuid=nobody --regid=nogroup --clear-groups --); PGUSER_OS=nobody:nogroup; chmod 711 "$S"
PIDS=()
cleanup() {
  local rc=$?
  for p in "${PIDS[@]}"; do kill "$p" 2>/dev/null || true; done
  [ -x "${PG_BIN:-}/pg_ctl" ] && [ -d "$S/data" ] && "${PGRUN[@]}" "$PG_BIN/pg_ctl" -D "$S/data" -m immediate stop >/dev/null 2>&1 || true
  if [ "${KEEP:-0}" = 1 ]; then echo "kept: $S"; else rm -rf "$S"; fi
  exit $rc
}
trap cleanup EXIT
log() { echo "[$(date -u +%H:%M:%S)] $*"; }

# ---------------------------------------------------------------------------------------------- binaries
fetch_pg() {
  local deb_arch; case "$ARCH" in aarch64) deb_arch=arm64 ;; x86_64) deb_arch=amd64 ;; *) echo "arch $ARCH" >&2; exit 1 ;; esac
  local base=https://apt.postgresql.org/pub/repos/apt
  mkdir -p "$S/dl" "$S/pg"
  curl -fsSL "$base/dists/noble-pgdg/main/binary-$deb_arch/Packages.gz" | gzip -dc > "$S/dl/Packages"
  for pkg in postgresql-17 postgresql-client-17 postgresql-17-pgvector postgresql-17-cron libpq5; do
    # newest version of each package: Packages lists every version; sort -V on the Version field
    read -r file sha < <(awk -v p="$pkg" 'BEGIN{RS=""} $0 ~ "\nPackage: "p"\n" || $0 ~ "^Package: "p"\n" {
        v=""; f=""; s=""; n=split($0, L, "\n"); for (i=1;i<=n;i++) { if (L[i] ~ /^Version: /) v=substr(L[i],10);
        if (L[i] ~ /^Filename: /) f=substr(L[i],11); if (L[i] ~ /^SHA256: /) s=substr(L[i],9) } print v" "f" "s }' "$S/dl/Packages" \
      | sort -V | tail -1 | cut -d' ' -f2-)
    [ -n "$file" ] || { echo "no $pkg in PGDG for $deb_arch" >&2; exit 1; }
    curl -fsSL -o "$S/dl/$pkg.deb" "$base/$file"
    echo "$sha  $S/dl/$pkg.deb" | sha256sum -c --quiet
    dpkg-deb -x "$S/dl/$pkg.deb" "$S/pg"
  done
  PG_BIN="$S/pg/usr/lib/postgresql/17/bin"
}
fetch_postgrest() {
  local a sha; case "$ARCH" in
    aarch64) a=aarch64; sha=$(sed -nE 's/.*aarch64\) PGRST_SHA=([0-9a-f]+).*/\1/p' "$KIT/install.sh") ;;
    x86_64) a=x86-64; sha=$(sed -nE 's/.*x86_64\) +PGRST_SHA=([0-9a-f]+).*/\1/p' "$KIT/install.sh") ;; esac
  local v; v=$(sed -nE 's/^PGRST_V=(.*)/\1/p' "$KIT/install.sh")
  mkdir -p "$S/bin"; curl -fsSL -o "$S/dl/pgrst.tar.xz" "https://github.com/PostgREST/postgrest/releases/download/$v/postgrest-$v-linux-static-$a.tar.xz"
  echo "$sha  $S/dl/pgrst.tar.xz" | sha256sum -c --quiet
  tar -xJf "$S/dl/pgrst.tar.xz" -C "$S/bin" postgrest; POSTGREST="$S/bin/postgrest"
}
fetch_caddy() {
  local v=2.10.2 a; case "$ARCH" in aarch64) a=arm64 ;; x86_64) a=amd64 ;; esac
  local t="caddy_${v}_linux_$a.tar.gz"
  mkdir -p "$S/bin"; curl -fsSL -o "$S/dl/$t" "https://github.com/caddyserver/caddy/releases/download/v$v/$t"
  curl -fsSL "https://github.com/caddyserver/caddy/releases/download/v$v/caddy_${v}_checksums.txt" | grep " $t\$" | sed "s#  #  $S/dl/#" | sha512sum -c --quiet
  tar -xzf "$S/dl/$t" -C "$S/bin" caddy; CADDY="$S/bin/caddy"
}
mkdir -p "$S/dl"
[ -n "${PG_BIN:-}" ] || { log "fetching Postgres 17 + pgvector + pg_cron (PGDG, unpacked into the scratch directory)"; fetch_pg; }
[ -n "${POSTGREST:-}" ] || { log "fetching PostgREST"; fetch_postgrest; }
[ -n "${CADDY:-}" ] || { log "fetching Caddy"; fetch_caddy; }
# libpq from the unpacked PGDG tree (usr/lib/postgresql/17/bin → usr/lib/<arch>-linux-gnu), when there is one
LIBDIR="$(cd "$PG_BIN/../../.." && pwd)/${ARCH}-linux-gnu"
[ -d "$LIBDIR" ] && export LD_LIBRARY_PATH="$LIBDIR${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}"
[ -f "$PG_BIN/../lib/pg_cron.so" ] || { echo "pg_cron.so not in $PG_BIN/../lib (postgresql-17-cron)" >&2; exit 1; }
log "postgres: $("$PG_BIN/postgres" --version); $("$POSTGREST" --version | head -1); caddy $("$CADDY" version | cut -d' ' -f1)"

# ---------------------------------------------------------------------------------------------- shell checks
SC="$S/shell-checks.tsv"; : > "$SC"; SEC=
sc() {  # sc <name> <expected> <pass: 0|1> <got>
  printf '%s\t%s\t%s\t%s\t%s\n' "$SEC" "$1" "$2" "$(tr '\n\t|' '  /' <<<"$4" | cut -c1-220)" "$3" >> "$SC"
}
yes_if() { if eval "$1"; then echo 1; else echo 0; fi; }

# ---------------------------------------------------------------------------------------------- ports, secrets
free_ports() { python3 -c "
import socket
ss=[socket.socket() for _ in range($1)]
[s.bind(('127.0.0.1',0)) for s in ss]
print(' '.join(str(s.getsockname()[1]) for s in ss))
[s.close() for s in ss]"; }
read -r PG_PORT PGRST_PORT PGRST_BARE_PORT FRONT_PORT < <(free_ports 4)
mkdir -p "$S/etc" "$S/pgconf/conf.d" "$S/pgconf/pg_hba.d" "$S/keys" "$S/log" "$S/xdg" "$S/stub"
chmod 755 "$S/etc"
(umask 077
 openssl rand -hex 32 > "$S/etc/jwt.secret"; openssl rand -hex 24 > "$S/etc/authenticator.pw")
# what ../install.sh writes on a box at stage 1 (the file front/install.sh then replaces)
cat > "$S/etc/postgrest.conf" <<EOF
db-uri = "postgres://authenticator:$(cat "$S/etc/authenticator.pw")@127.0.0.1:$PG_PORT/postgres"
db-schemas = "public,graphql_public"
db-anon-role = "anon"
db-pool = 20
db-extra-search-path = "public,extensions"
jwt-secret = "$(cat "$S/etc/jwt.secret")"
server-host = "127.0.0.1"
server-port = $PGRST_PORT
EOF
chmod 600 "$S/etc/postgrest.conf"
cat > "$S/etc/front.env" <<EOF
FRONT_PORT=$FRONT_PORT
PIPELINE_SOURCES=127.0.0.1
PUBLIC_ADDRESS=127.0.0.1
EOF

# Stubs: every outside command the installers call. SEQ_LOG keeps their order.
export SEQ_LOG="$S/log/seq.log"; : > "$SEQ_LOG"
cat > "$S/stub/systemctl" <<'EOF'
#!/bin/sh
echo "systemctl $*" >> "$SEQ_LOG"
case "$1" in is-active) exit 3 ;; esac
exit 0
EOF
cat > "$S/stub/ufw" <<'EOF'
#!/bin/sh
echo "ufw $*" >> "$SEQ_LOG"; echo "Status: inactive"
EOF
cat > "$S/stub/nft-fail" <<'EOF'
#!/bin/sh
echo "nft-fail $*" >> "$SEQ_LOG"; echo "Error: simulated nft failure" >&2; exit 1
EOF
cat > "$S/stub/nft-noop" <<'EOF'
#!/bin/sh
echo "nft-noop $*" >> "$SEQ_LOG"; exit 0
EOF
cat > "$S/stub/nft-real" <<'EOF'
#!/bin/sh
# only ever used inside `unshare --net` (run.sh refuses otherwise)
[ "$(readlink /proc/self/ns/net)" != "$HOST_NETNS" ] || { echo "nft-real outside the test namespace: refused" >&2; exit 99; }
echo "nft $*" >> "$SEQ_LOG"; exec /usr/sbin/nft "$@"
EOF
# psql as the installers call it: records its argv (what `ps` shows) before running
cat > "$S/stub/psql" <<EOF
#!/bin/sh
printf '%s\n' "\$*" >> "$S/log/psql-argv.log"
exec "$PG_BIN/psql" -h "$S/sock" -p "$PG_PORT" -U postgres "\$@"
EOF
chmod +x "$S/stub/"*
export HOST_NETNS; HOST_NETNS=$(readlink /proc/self/ns/net)

export ETC_SL="$S/etc" PG_CONF_DIR="$S/pgconf" CADDY_DIR="$S/caddy" SYSTEMD_DIR="$S/systemd" FRONT_ENV="$S/etc/front.env"
export PRIVATE_ADDRESS="::1" PG_OWNER="$PGUSER_OS" CADDY_LOG_DIR="$S/log" CADDY
export XDG_DATA_HOME="$S/xdg" XDG_CONFIG_HOME="$S/xdg"
export PSQL="$S/stub/psql" SYSTEMCTL="$S/stub/systemctl" UFW_BIN="$S/stub/ufw" NFT="$S/stub/nft-fail"
# The test's own SQL as the superuser names its search_path itself (superuser-jobs-fix.sql sets theirs to pg_catalog).
SU="env PGOPTIONS=-csearch_path=public,extensions $PG_BIN/psql -X -q -v ON_ERROR_STOP=1 -h $S/sock -p $PG_PORT -U postgres -d postgres"
suq() { $SU -At -c "$1"; }
AS_BOX="$PG_BIN/psql -X -q -At -v ON_ERROR_STOP=1 -h $S/sock -p $PG_PORT -U sl_pipeline -d postgres"
INSTALL="$FRONT/install.sh"; LISTENER="$FRONT/listener.sh"
hash_tree() { (cd "$S" && find "$@" -type f ! -name '*.log' -exec sha256sum {} + 2>/dev/null | sort); }

# ---------------------------------------------------------------------------------------------- Postgres
log "initdb + start (127.0.0.1, port $PG_PORT; pg_cron with background workers; every statement logged)"
install -d -m 700 -o nobody -g nogroup "$S/data" "$S/sock" "$S/pglog"
"${PGRUN[@]}" "$PG_BIN/initdb" -D "$S/data" -U postgres --auth-local=trust --auth-host=reject -E UTF8 --locale=C.UTF-8 >/dev/null
# The box's pg_hba before the front: local superuser, PostgREST's login on loopback.
cat > "$S/pgconf/pg_hba.conf" <<EOF
local all all trust
host postgres authenticator 127.0.0.1/32 scram-sha-256
EOF
chown nobody:nogroup "$S/pgconf/pg_hba.conf"
cat >> "$S/data/postgresql.conf" <<EOF
hba_file = '$S/pgconf/pg_hba.conf'
port = $PG_PORT
listen_addresses = '127.0.0.1'
unix_socket_directories = '$S/sock'
include_if_exists '$S/pgconf/conf.d/30-sl-pg-front-listener.conf'
max_connections = 100
shared_buffers = 128MB
shared_preload_libraries = 'pg_stat_statements,pg_cron'
cron.database_name = 'postgres'
cron.use_background_workers = on
max_worker_processes = 16
log_statement = 'all'
logging_collector = off
EOF
"${PGRUN[@]}" "$PG_BIN/pg_ctl" -D "$S/data" -l "$S/pglog/postgres.log" -w start >/dev/null || { cat "$S/pglog/postgres.log"; exit 1; }
pg_restart() { "${PGRUN[@]}" "$PG_BIN/pg_ctl" -D "$S/data" -l "$S/pglog/postgres.log" -w -m fast restart >/dev/null; }
suq "select 1" >/dev/null

log "roles (conf/roles.sql), authenticator's password (a SCRAM verifier on stdin), fixture, pg_cron job as the superuser"
$SU -f "$KIT/conf/roles.sql"
# with lib.sh's set_password, as listener.sh does (../install.sh does the same inline): no password on a command
# line or in a statement the server or pg_stat_statements keeps
suq "alter role authenticator login" >/dev/null
( . "$FRONT/lib.sh"; set_password authenticator "$S/etc/authenticator.pw" )
$SU -f "$FRONT/test/fixture.sql" >/dev/null
$SU -c "create extension pg_cron; create extension pg_stat_statements" >/dev/null
# as the jobs copied from Supabase: username postgres (a superuser here), calling a function in public
suq "select cron.schedule('front-test-tick', '2 seconds', 'select public.sleep_for(0)')" >/dev/null
START0=$(suq "select pg_postmaster_start_time()")
# public functions a superuser owns before any of the kit runs (finding 4: uninstall must add none)
su_fns() { suq "select coalesce(string_agg(p.oid::regprocedure::text, ',' order by 1), '') from pg_proc p join pg_roles r on r.oid = p.proowner where p.pronamespace = 'public'::regnamespace and r.rolsuper"; }
SU_FN_BEFORE=$(su_fns)

# ---------------------------------------------------------------------------------------------- the front
SEC='front: install.sh'
log "front/install.sh --dry-run, then --apply --no-units"
before=$(hash_tree etc pgconf; suq "select count(*) from pg_roles; select count(*) from pg_class where relowner <> 10 and relnamespace = 'public'::regnamespace")
rc=0; bash "$INSTALL" --dry-run > "$S/log/front-dry-run.txt" 2>&1 || rc=$?
after=$(hash_tree etc pgconf; suq "select count(*) from pg_roles; select count(*) from pg_class where relowner <> 10 and relnamespace = 'public'::regnamespace")
sc "--dry-run exits 0, prints a plan, changes no file, role or owner" "exit 0; unchanged" \
  "$(yes_if "[ $rc = 0 ] && [ \"\$before\" = \"\$after\" ] && [ ! -e $S/caddy ] && [ ! -e $S/systemd ]")" \
  "exit $rc; $(grep -c 'would' "$S/log/front-dry-run.txt") planned; $([ "$before" = "$after" ] && echo unchanged || echo CHANGED)"
pgconf0=$(hash_tree pgconf)
rc=0; bash "$INSTALL" --apply --no-units > "$S/log/front-apply.txt" 2>&1 || rc=$?
[ "$rc" = 0 ] || { cat "$S/log/front-apply.txt"; echo "front --apply failed"; exit 1; }
sc "--apply exits 0" "0" "$(yes_if "[ $rc = 0 ]")" "$rc"
sc "--apply touches no pg_hba, conf.d or listen address" "pgconf unchanged; no listener conf" \
  "$(yes_if "[ \"\$pgconf0\" = \"\$(hash_tree pgconf)\" ] && [ ! -e $S/pgconf/conf.d/30-sl-pg-front-listener.conf ]")" \
  "$([ "$pgconf0" = "$(hash_tree pgconf)" ] && echo unchanged || echo CHANGED)"
sc "--apply does not restart Postgres" "same postmaster start time" "$(yes_if "[ \"\$(suq 'select pg_postmaster_start_time()')\" = \"\$START0\" ]")" \
  "$([ "$(suq 'select pg_postmaster_start_time()')" = "$START0" ] && echo same || echo RESTARTED); $(grep -c 'postgresql@' "$S/log/front-apply.txt") mention(s) of the Postgres unit"
sc "--apply makes no login, no firewall, no ufw rule" "no sl_pipeline/sl_owner, no nft file, no nft/ufw call" \
  "$(yes_if "[ \"\$(suq \"select count(*) from pg_roles where rolname in ('sl_pipeline','sl_owner')\")\" = 0 ] && [ ! -e $S/etc/nft-listener.nft ] && ! grep -q '^nft\|^ufw' \$SEQ_LOG")" \
  "roles $(suq "select count(*) from pg_roles where rolname in ('sl_pipeline','sl_owner')"); nft file $([ -e "$S/etc/nft-listener.nft" ] && echo present || echo absent)"
sc "PostgREST config: caller check on, no anon role" "db-pre-request; no db-anon-role" \
  "$(yes_if "grep -q '^db-pre-request = \"private.check_caller\"' $S/etc/postgrest.conf && ! grep -q '^db-anon-role' $S/etc/postgrest.conf")" \
  "$(grep -c '^db-pre-request' "$S/etc/postgrest.conf") pre-request, $(grep -c '^db-anon-role' "$S/etc/postgrest.conf") anon role"
sc "Caddyfile validated by caddy before any restart" "Caddyfile valid" "$(yes_if "grep -q 'Caddyfile valid' $S/log/front-apply.txt")" "$(grep -o 'Caddyfile valid' "$S/log/front-apply.txt" || echo 'not validated')"
sc "front without PIPELINE_SOURCES (the front alone needs FRONT_PORT only)" "dry-run exit 0" \
  "$(yes_if "printf 'FRONT_PORT=$FRONT_PORT\n' > $S/etc/front-only.env && FRONT_ENV=$S/etc/front-only.env bash $INSTALL --dry-run >/dev/null 2>&1")" "see expected"

SEC='#983 item 4: install.sh and its two secret files'
for c in "jwt.secret|rm|missing" "jwt.secret|short|holds 9 bytes" "authenticator.pw|rm|missing" "authenticator.pw|empty|holds 0 bytes"; do
  f="${c%%|*}"; how="${c#*|}"; how="${how%%|*}"; want="${c##*|}"
  rm -rf "$S/etc-983"; cp -a "$S/etc" "$S/etc-983"
  case "$how" in rm) rm -f "$S/etc-983/$f" ;; short) printf 'too-short\n' > "$S/etc-983/$f" ;; empty) : > "$S/etc-983/$f" ;; esac
  conf0=$(sha256sum < "$S/etc-983/postgrest.conf")
  rc=0; out=$(ETC_SL="$S/etc-983" FRONT_ENV="$S/etc/front.env" bash "$INSTALL" --dry-run 2>&1) || rc=$?
  rc2=0; out2=$(ETC_SL="$S/etc-983" FRONT_ENV="$S/etc/front.env" bash "$INSTALL" render postgrest 2>&1) || rc2=$?
  sc "$f $how → --dry-run and render postgrest refuse, naming the file; nothing written" "exit 1 and 1, '$want'" \
    "$(yes_if "[ $rc = 1 ] && [ $rc2 = 1 ] && grep -q \"$f.*$want\" <<<\"\$out\" && ! grep -q 'jwt-secret' <<<\"\$out2\" && [ \"\$conf0\" = \"\$(sha256sum < $S/etc-983/postgrest.conf)\" ]")" \
    "exit $rc / $rc2: $(grep -o 'install.sh: .*' <<<"$out" | head -1 | sed "s#$S#S#g" | cut -c1-90)"
done
rm -rf "$S/etc-983"

log "PostgREST and Caddy from the files install.sh wrote"
sed -e '/^db-pre-request/d' -e "s/^server-port = .*/server-port = $PGRST_BARE_PORT/" "$S/etc/postgrest.conf" > "$S/etc/postgrest.bare.conf"
"$POSTGREST" "$S/etc/postgrest.conf" > "$S/log/postgrest.log" 2>&1 & PIDS+=($!)
"$POSTGREST" "$S/etc/postgrest.bare.conf" > "$S/log/postgrest-bare.log" 2>&1 & PIDS+=($!)
( set -a; . "$S/etc/front-caddy.env"; set +a
  XDG_DATA_HOME="$S/xdg" XDG_CONFIG_HOME="$S/xdg" HOME="$S/xdg" exec "$CADDY" run --config "$S/caddy/Caddyfile" --adapter caddyfile ) > "$S/log/caddy.log" 2>&1 & CADDY_PID=$!; PIDS+=($CADDY_PID)
wait_up() { for i in $(seq 1 75); do
  curl -s -o /dev/null "http://127.0.0.1:$FRONT_PORT/" && [ "$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:$PGRST_PORT/")" != 503 ] \
    && [ "$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:$PGRST_BARE_PORT/")" != 503 ] && return 0; sleep 0.2; done; return 1; }
wait_up || { tail -5 "$S/log/postgrest.log" "$S/log/caddy.log"; exit 1; }
sleep 0.5
caddy_listen=$(ss -Hltnp 2>/dev/null | grep "pid=$CADDY_PID," | awk '{print $4}' | sort -u | paste -sd' ')
sc "Caddy listens on 127.0.0.1 only (no admin port)" "127.0.0.1:<front port> only" \
  "$(yes_if "[ \"\$caddy_listen\" = 127.0.0.1:$FRONT_PORT ]")" "${caddy_listen:-nothing}"

SEC='#983 item 3: keys.py and superuser-owned SECURITY DEFINER functions'
log "keys: keys.py mint refuses while a superuser owns a SECURITY DEFINER function a key may call (the fixture has one)"
sd=$(suq "select count(*) from pg_proc p join pg_roles r on r.oid = p.proowner where p.prosecdef and r.rolsuper and p.pronamespace = 'public'::regnamespace")
rc=0; out=$(JWT_SECRET_FILE="$S/etc/jwt.secret" python3 -I "$FRONT/keys.py" mint --url "http://127.0.0.1:$FRONT_PORT" --out "$S/keys-983" 2>&1) || rc=$?
sc "before sql/owner-role.sql: mint refuses, names the function, mints nothing" "exit 1; refresh_index_catalog_works; no file, no caller row" \
  "$(yes_if "[ $sd -ge 1 ] && [ $rc = 1 ] && grep -q 'refusing to mint.*refresh_index_catalog_works' <<<\"\$out\" && [ -z \"\$(ls -A $S/keys-983 2>/dev/null)\" ] && [ \"\$(suq 'select count(*) from private.api_callers')\" = 0 ]")" \
  "$sd superuser-owned definer(s); exit $rc: $(cut -c1-90 <<<"$out")"
rc=0; out=$(JWT_SECRET_FILE="$S/etc/jwt.secret" python3 -I "$FRONT/keys.py" rotate laptop --url "http://127.0.0.1:$FRONT_PORT" --out "$S/keys-983" 2>&1) || rc=$?
sc "… and so does rotate" "exit 1" "$(yes_if "[ $rc = 1 ] && grep -q 'refusing to mint' <<<\"\$out\"")" "exit $rc"
rm -rf "$S/keys-983"
$SU -f "$FRONT/sql/owner-role.sql" > /dev/null 2>&1
log "keys: keys.py mint for the five callers (after sql/owner-role.sql)"
JWT_SECRET_FILE="$S/etc/jwt.secret" python3 -I "$FRONT/keys.py" mint --url "http://127.0.0.1:$FRONT_PORT" --out "$S/keys" > "$S/log/keys-mint.out" 2>&1
KEYS_SILENT=$([ ! -s "$S/log/keys-mint.out" ] && echo 1 || echo 0)
KEYS_MODES=$(stat -c '%a' "$S"/keys/*.env | sort -u | paste -sd,)
sc "after sql/owner-role.sql: mint makes the five files" "5 files" "$(yes_if "[ \$(ls $S/keys/*.env | wc -l) = 5 ]")" "$(ls "$S"/keys/*.env 2>/dev/null | wc -l) file(s)"

# ---------------------------------------------------------------------------------------------- listener: refusals
SEC='listener: refusals (nothing opened)'
log "front/listener.sh refusals: sources, pg_hba, superuser cron jobs"
listener_try() {  # listener_try <env file> <args…>: runs with nft failing, units off; prints "rc|stderr"
  local envf="$1"; shift; local out rc=0
  out=$(FRONT_ENV="$envf" bash "$LISTENER" "$@" 2>&1 >/dev/null) || rc=$?
  echo "$rc|$out"
}
nothing_open() { [ ! -e "$S/pgconf/conf.d/30-sl-pg-front-listener.conf" ] && [ ! -e "$S/pgconf/pg_hba.d/50-sl-pg-front.conf" ] && ! grep -q 50-sl-pg-front "$S/pgconf/pg_hba.conf"; }
SEC='#983 item 1: ROLE against pg_is_in_recovery()'
r=$(ROLE=replica listener_try "$FRONT_ENV" --apply --no-units)
sc "listener.sh --apply with ROLE=replica on the primary → refused before any check is skipped" "exit 1, 'not in recovery'" \
  "$(yes_if "[ \"\${r%%|*}\" = 1 ] && grep -q 'ROLE=replica but this Postgres is not in recovery' <<<\"\$r\" && nothing_open && [ ! -e $S/etc/tls/server.key ]")" "exit ${r%%|*}: $(sed -n 's/.*listener.sh: //p' <<<"$r" | head -1 | cut -c1-80)"
r=$(ROLE=replica listener_try "$FRONT_ENV" --dry-run --no-units)
sc "… --dry-run too (a wrong ROLE is not a plan)" "exit 1" "$(yes_if "[ \"\${r%%|*}\" = 1 ] && grep -q 'not in recovery' <<<\"\$r\"")" "exit ${r%%|*}"
r=$(ROLE=replica listener_try "$FRONT_ENV" --uninstall --no-units)
sc "… --uninstall too (ROLE=replica would leave the sl_pipeline login in place)" "exit 1" "$(yes_if "[ \"\${r%%|*}\" = 1 ] && grep -q 'not in recovery' <<<\"\$r\"")" "exit ${r%%|*}"
r=$(ROLE=standby listener_try "$FRONT_ENV" --dry-run --no-units)
sc "… and a ROLE that is neither" "exit 1, 'must be primary or replica'" "$(yes_if "[ \"\${r%%|*}\" = 1 ] && grep -q 'must be primary or replica' <<<\"\$r\"")" "exit ${r%%|*}"
rc=0; out=$(ROLE=replica bash "$INSTALL" --dry-run 2>&1) || rc=$?
sc "install.sh --dry-run with ROLE=replica on the primary → refused" "exit 1" "$(yes_if "[ $rc = 1 ] && grep -q 'not in recovery' <<<\"\$out\"")" "exit $rc"
sc "listener.sh runs the superuser-jobs gate on either ROLE (a replica runs the primary's jobs once promoted)" "no ROLE=primary around the gate" "$(yes_if "! grep -B2 'q -f \"\$HERE/sql/superuser-jobs-check.sql\"' $LISTENER | grep -q 'ROLE\" = primary'")" "see expected"
SEC='listener: refusals (nothing opened)'
for case in "10.0.0.0/8|is a range" "127.0.0.1/0|is a range" "127.0.0.1/24|is a range" "2a01:4f8:c0c:1::1|is IPv6" \
            "2a01:4f8:c0c:1::/64|is IPv6" "256.1.2.3|not an IPv4" "0.0.0.0|refusing 0.0.0.0" "127.0.0.1,10.1.2.3/16|is a range"; do
  src="${case%%|*}"; want="${case#*|}"
  printf 'FRONT_PORT=%s\nPIPELINE_SOURCES=%s\nPUBLIC_ADDRESS=127.0.0.1\n' "$FRONT_PORT" "$src" > "$S/etc/front-case.env"
  r=$(listener_try "$S/etc/front-case.env" --apply --no-units)
  sc "PIPELINE_SOURCES=$src → refused" "exit 1, '$want'" "$(yes_if "[ \"\${r%%|*}\" = 1 ] && grep -q -- \"$want\" <<<\"\$r\" && nothing_open")" "exit ${r%%|*}: $(sed -n 's/.*listener.sh: //p' <<<"$r" | head -1 | cut -c1-90)"
done
printf 'FRONT_PORT=%s\nPIPELINE_SOURCES=127.0.0.1/32\nPUBLIC_ADDRESS=127.0.0.1\n' "$FRONT_PORT" > "$S/etc/front-case.env"
r=$(listener_try "$S/etc/front-case.env" --apply --no-units)
sc "PIPELINE_SOURCES=127.0.0.1/32 → accepted as a host (stops later, at the cron check)" "not a sources error" \
  "$(yes_if "! grep -q PIPELINE_SOURCES <<<\"\$r\" && grep -q 'pg_cron job runs as a superuser' <<<\"\$r\"")" "$(sed -n 's/.*listener.sh: //p' <<<"$r" | head -1 | cut -c1-70)"
for line in "host all postgres 192.0.2.10/32 scram-sha-256|superuser by name" "hostssl all all 192.0.2.0/24 scram-sha-256|all users" \
            "host replication postgres 10.9.9.9/32 scram-sha-256|replication as the superuser" "host all +admins 192.0.2.11/32 scram-sha-256|a group with a superuser in it" \
            "host all postgres samenet scram-sha-256|samenet"; do
  l="${line%%|*}"; what="${line#*|}"
  [ "$what" = "a group with a superuser in it" ] && suq "create role admins nologin; grant admins to postgres" >/dev/null
  cp "$S/pgconf/pg_hba.conf" "$S/pgconf/pg_hba.conf.keep"; echo "$l" >> "$S/pgconf/pg_hba.conf"
  n=$(wc -l < "$S/pgconf/pg_hba.conf")
  r=$(listener_try "$FRONT_ENV" --apply --no-units)
  mv "$S/pgconf/pg_hba.conf.keep" "$S/pgconf/pg_hba.conf"
  sc "pg_hba: '$l' ($what) → refused, naming the line" "exit 1, pg_hba.conf:$n" "$(yes_if "[ \"\${r%%|*}\" = 1 ] && grep -q \"pg_hba.conf:$n:\" <<<\"\$r\" && nothing_open")" \
    "exit ${r%%|*}: $(grep -o "pg_hba.conf:[0-9]*:.*" <<<"$r" | head -1 | cut -c1-80)"
done
suq "drop role if exists admins" >/dev/null
cp "$S/pgconf/pg_hba.conf" "$S/pgconf/pg_hba.conf.keep"; echo "host replication replicator 192.0.2.12/32 scram-sha-256" >> "$S/pgconf/pg_hba.conf"
r=$(listener_try "$FRONT_ENV" --apply --no-units); mv "$S/pgconf/pg_hba.conf.keep" "$S/pgconf/pg_hba.conf"
sc "pg_hba: a replication line for a non-superuser → not refused for pg_hba" "passes the pg_hba check" "$(yes_if "! grep -q 'pg_hba lets' <<<\"\$r\"")" "$(sed -n 's/.*listener.sh: //p' <<<"$r" | head -1 | cut -c1-70)"
r=$(listener_try "$FRONT_ENV" --apply --no-units)
sc "a pg_cron job run by the superuser → --apply refused" "exit 1, names superuser-jobs-fix.sql" \
  "$(yes_if "[ \"\${r%%|*}\" = 1 ] && grep -q 'superuser-jobs-fix.sql' <<<\"\$r\" && nothing_open")" "exit ${r%%|*}: $(sed -n 's/.*listener.sh: //p' <<<"$r" | head -1 | cut -c1-80)"
rc=0; bash "$LISTENER" --dry-run --no-units > "$S/log/listener-dry-run.txt" 2>&1 || rc=$?
sc "… and --dry-run says so: exit 3, changes nothing" "exit 3; WOULD REFUSE" "$(yes_if "[ $rc = 3 ] && grep -q 'WOULD REFUSE' $S/log/listener-dry-run.txt && nothing_open && [ ! -e $S/etc/sl_pipeline.pw ]")" "exit $rc"

# ---------------------------------------------------------------------------------------------- listener: firewall fails
SEC='listener: a failed firewall step (finding 2)'
log "front/listener.sh --apply --restart with nft failing, then with nft loading nothing"
: > "$SEQ_LOG"
rc=0; NFT="$S/stub/nft-fail" bash "$LISTENER" --apply --restart --accept-superuser-jobs > "$S/log/listener-nftfail.txt" 2>&1 || rc=$?
sc "nft -c fails → installer stops" "exit 1, 'nothing opened'" "$(yes_if "[ $rc = 1 ] && grep -q 'nothing opened' $S/log/listener-nftfail.txt")" "exit $rc: $(grep -o 'listener.sh: nft.*' "$S/log/listener-nftfail.txt" | head -1 | cut -c1-70)"
sc "… no pg_hba line, no listen address written; Postgres not restarted" "nothing open; no restart" \
  "$(yes_if "nothing_open && ! grep -q 'restart postgresql' \$SEQ_LOG")" "$(nothing_open && echo 'nothing open' || echo OPENED); $(grep -c 'restart postgresql' "$SEQ_LOG") restart(s)"
: > "$SEQ_LOG"
rc=0; NFT="$S/stub/nft-noop" bash "$LISTENER" --apply --restart --accept-superuser-jobs > "$S/log/listener-nftnoop.txt" 2>&1 || rc=$?
sc "nft 'succeeds' but loads nothing → the read-back stops it" "exit 1, 'read-back'" "$(yes_if "[ $rc = 1 ] && grep -q 'read-back' $S/log/listener-nftnoop.txt && nothing_open && ! grep -q 'restart postgresql' \$SEQ_LOG")" \
  "exit $rc: $(grep -o 'firewall read-back: [^(]*' "$S/log/listener-nftnoop.txt" | head -1)"

# ---------------------------------------------------------------------------------------------- finding 1
SEC='finding 1: superuser jobs and the box login'
log "finding 1: a superuser cron job calls a function the box login replaces (before and after superuser-jobs-fix.sql)"
# The failed runs above got as far as the SQL step (the login exists, with no pg_hba line). Through the local socket:
ORIG_FN='create or replace function public.sleep_for(seconds float) returns text language sql volatile as $$ select pg_sleep(seconds)::text || $q$slept$q$ $$'
EVIL_FN='create or replace function public.sleep_for(seconds float) returns text language plpgsql as $$ begin alter role sl_pipeline superuser; return $q$x$q$; end $$'
last_run() { suq "select r.status || ' as ' || r.username || ': ' || left(coalesce(r.return_message,''), 70) from cron.job_run_details r join cron.job j using (jobid) where j.jobname = 'front-test-tick' and r.start_time > '$1' and r.end_time is not null order by r.runid desc limit 1"; }
# start_time, not end_time: a run that began before the function was replaced ends after t0 and still ran the old one (#976)
wait_run() { local t0="$1" i; for i in $(seq 1 40); do [ -n "$(last_run "$t0")" ] && return 0; sleep 0.25; done; return 1; }
$AS_BOX -c "$EVIL_FN"
t0=$(suq "select now()"); wait_run "$t0" || true
su_before=$(suq "select rolsuper from pg_roles where rolname = 'sl_pipeline'")
sc "BEFORE the fix: box login replaces a function a superuser job calls → it becomes superuser" "rolsuper = t (reproduced)" \
  "$(yes_if "[ \"$su_before\" = t ]")" "rolsuper=$su_before; last run: $(last_run "$t0")"
suq "alter role sl_pipeline nosuperuser" >/dev/null; $AS_BOX -c "$ORIG_FN"
CHECK1=$($S/stub/psql -X -q -At -d postgres -f "$FRONT/sql/superuser-jobs-check.sql" 2>&1 || true)
printf '%s\n' "$CHECK1" > "$S/log/superuser-jobs-check-before.txt"
sc "sql/superuser-jobs-check.sql lists the job, its user and the function → FAIL" "job … superuser=t; calls public.sleep_for … NOT a superuser; FAIL" \
  "$(yes_if "grep -q 'user=postgres superuser=true' <<<\"\$CHECK1\" && grep -q 'calls public.sleep_for(seconds double precision), owner sl_owner (NOT a superuser' <<<\"\$CHECK1\" && grep -q '^RESULT: FAIL' <<<\"\$CHECK1\"")" \
  "$(grep -c '^job ' <<<"$CHECK1") job(s); $(grep -o 'calls [^,]*, owner [a-z_]*' <<<"$CHECK1" | head -1); $(grep -o '^RESULT: [A-Z]*' <<<"$CHECK1")"
sc "… and it is read-only" "no write: the server log shows BEGIN READ ONLY … ROLLBACK" "$(yes_if "grep -q 'BEGIN TRANSACTION READ ONLY' $S/pglog/postgres.log")" "see expected"
$S/stub/psql -X -q -v ON_ERROR_STOP=1 -d postgres -f "$FRONT/sql/superuser-jobs-fix.sql" > "$S/log/superuser-jobs-fix.txt" 2>&1 || { cat "$S/log/superuser-jobs-fix.txt"; exit 1; }
CHECK2=$($S/stub/psql -X -q -At -d postgres -f "$FRONT/sql/superuser-jobs-check.sql" 2>&1 || true)
printf '%s\n' "$CHECK2" > "$S/log/superuser-jobs-check-after.txt"
sc "after sql/superuser-jobs-fix.sql: the job runs as sl_cron (not a superuser, no password); check → PASS" "user=sl_cron; RESULT: PASS" \
  "$(yes_if "grep -q 'user=sl_cron superuser=false' <<<\"\$CHECK2\" && grep -q '^RESULT: PASS' <<<\"\$CHECK2\" && [ \"\$(suq \"select rolsuper::text || (rolpassword is null)::text from pg_authid where rolname = 'sl_cron'\")\" = falsetrue ]")" \
  "$(grep -o 'user=[a-z_]* superuser=[a-z]*' <<<"$CHECK2" | head -1); $(grep -o '^RESULT: [A-Z]*' <<<"$CHECK2")"
$AS_BOX -c "$EVIL_FN"
t0=$(suq "select now()"); wait_run "$t0" || true
su_after=$(suq "select rolsuper from pg_roles where rolname = 'sl_pipeline'"); lr=$(last_run "$t0")
sc "AFTER the fix: the same replacement → the job runs it as sl_cron and is refused; no superuser" "rolsuper = f; run failed as sl_cron" \
  "$(yes_if "[ \"$su_after\" = f ] && grep -q '^failed as sl_cron' <<<\"\$lr\"")" "rolsuper=$su_after; last run: $lr"
$AS_BOX -c "$ORIG_FN"
t0=$(suq "select now()"); wait_run "$t0" || true
sc "… and the job itself still works as sl_cron" "succeeded as sl_cron" "$(yes_if "grep -q '^succeeded as sl_cron' <<<\"\$(last_run '$t0')\"")" "$(last_run "$t0")"
sp=$(PGOPTIONS= $PG_BIN/psql -X -At -h "$S/sock" -p "$PG_PORT" -U postgres -d postgres -c "show search_path")
sc "superuser sessions start with search_path = pg_catalog (no public)" "pg_catalog" "$(yes_if "[ \"$sp\" = pg_catalog ]")" "$sp"
SEC='#983: sql/listener-preconditions.sql (the independent read)'
log "#983: listener refuses on each precondition: a definer it may run, an event trigger, a superuser-owned public object, run_as_owner"
pre_try() {  # pre_try <setup sql> <undo sql> <expected text>
  suq "$1" >/dev/null; local r; r=$(listener_try "$FRONT_ENV" --apply --no-units); suq "$2" >/dev/null
  echo "$r"; }
for c in "a superuser SECURITY DEFINER function sl_owner may run|create schema su983; create function su983.d() returns int language sql security definer as 'select 1'; grant usage on schema su983 to sl_owner|drop schema su983 cascade|definer su983.d()" \
         "an event trigger|create function public.et983() returns event_trigger language plpgsql as \$\$ begin end \$\$; create event trigger et983 on ddl_command_end execute function public.et983()|drop event trigger et983; drop function public.et983()|event trigger et983" \
         "a table in public owned by another superuser (owner-role.sql moves only postgres')|create role su983 superuser nologin; create table public.su983t (x int); alter table public.su983t owner to su983|drop table public.su983t; drop role su983|public table public.su983t owned by su983" \
         "a subscription with run_as_owner = true|create subscription sub983 connection 'dbname=nowhere' publication p with (connect = false, run_as_owner = true)|alter subscription sub983 set (slot_name = none); drop subscription sub983|subscription sub983 has run_as_owner"; do
  what="${c%%|*}"; rest="${c#*|}"; setup="${rest%%|*}"; rest="${rest#*|}"; undo="${rest%%|*}"; want="${rest#*|}"
  r=$(pre_try "$setup" "$undo")
  sc "$what → listener.sh refuses, naming it; nothing opened" "exit 1, '$want'" \
    "$(yes_if "[ \"\${r%%|*}\" = 1 ] && grep -qF -- \"$want\" <<<\"\$r\" && grep -q 'listener-preconditions.sql FAILs' <<<\"\$r\" && nothing_open")" "exit ${r%%|*}: $(grep -o 'superuser by: [^(]*' <<<"$r" | head -1 | cut -c15-95)"
done
r=$(listener_try "$FRONT_ENV" --apply --no-units)
sc "… and with none of them the preconditions PASS (it stops later, at the stubbed nft)" "RESULT: PASS; nft refused" \
  "$(yes_if "! grep -q 'listener-preconditions.sql FAILs' <<<\"\$r\" && grep -q 'nft -c refused' <<<\"\$r\"")" "$(sed -n 's/.*listener.sh: //p' <<<"$r" | head -1 | cut -c1-70)"
rc=0; out=$($S/stub/psql -X -At -d postgres -f "$FRONT/sql/listener-preconditions.sql" 2>&1) || rc=$?
sc "sql/listener-preconditions.sql is one read-only transaction (runs on a standby)" "BEGIN READ ONLY … ROLLBACK; no CREATE" "$(yes_if "[ $rc = 0 ] && grep -q 'BEGIN TRANSACTION READ ONLY' $FRONT/sql/listener-preconditions.sql && grep -q '^RESULT: PASS' <<<\"\$out\"")" "exit $rc"
SEC='finding 1: superuser jobs and the box login'
rc=0; bash "$INSTALL" --apply --no-units > "$S/log/front-apply-2.txt" 2>&1 || rc=$?
sc "front/install.sh --apply again, after the fix (search_path pg_catalog): idempotent" "exit 0; files unchanged" \
  "$(yes_if "[ $rc = 0 ] && ! grep -q '^  wrote' $S/log/front-apply-2.txt")" "exit $rc; $(grep -c '^  unchanged' "$S/log/front-apply-2.txt") unchanged, $(grep -c '^  wrote' "$S/log/front-apply-2.txt") written"

# ---------------------------------------------------------------------------------------------- listener: success
SEC='listener: --apply in a throwaway network namespace (real nft)'
log "front/listener.sh --apply --restart inside unshare --net: real nft, stubbed units"
cat > "$S/probe.py" <<'PY'
import socket, sys, threading
port = int(sys.argv[1]); srv = socket.socket(); srv.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
srv.bind(('127.0.0.1', port)); srv.listen(8)
threading.Thread(target=lambda: [srv.accept()[0].close() for _ in iter(int, 1)], daemon=True).start()
out = []
for src in ('127.0.0.1', '127.0.0.2'):
    c = socket.socket(); c.settimeout(1.5); c.bind((src, 0))
    try: c.connect(('127.0.0.1', port)); out.append(f'{src}=open')
    except OSError as e: out.append(f'{src}=dropped')
    finally: c.close()
print(' '.join(out))
PY
cat > "$S/netns.sh" <<EOF
set -u
ip link set lo up
[ "\$(readlink /proc/self/ns/net)" != "$HOST_NETNS" ] || { echo "not in a new network namespace" >&2; exit 99; }
rc=0; NFT="$S/stub/nft-real" bash "$LISTENER" --apply --restart > "$S/log/listener-apply.txt" 2>&1 || rc=\$?
echo \$rc > "$S/log/listener-apply.rc"
/usr/sbin/nft list table inet sl_pg_listener > "$S/log/nft-loaded.txt" 2>&1 || true
echo "loaded \$(python3 -I "$S/probe.py" $PG_PORT)" > "$S/log/probe.txt"
/usr/sbin/nft flush ruleset
echo "flushed \$(python3 -I "$S/probe.py" $PG_PORT)" >> "$S/log/probe.txt"
sh "$S/etc/nft-listener-watch.sh" 2>> "$S/log/probe.txt"
echo "watch \$(python3 -I "$S/probe.py" $PG_PORT)" >> "$S/log/probe.txt"
sh "$S/etc/nft-listener-watch.sh"; echo "watch-again-rc \$?" >> "$S/log/probe.txt"
EOF
: > "$SEQ_LOG"
unshare --net bash "$S/netns.sh"
rc=$(cat "$S/log/listener-apply.rc")
[ "$rc" = 0 ] || { cat "$S/log/listener-apply.txt"; }
sc "--apply --restart exits 0 (cron check PASS, no override flag)" "0" "$(yes_if "[ $rc = 0 ] && ! grep -q 'accept-superuser-jobs' $S/log/listener-apply.txt")" "exit $rc"
seqn() { grep -n -- "$1" "$SEQ_LOG" | head -1 | cut -d: -f1; }
last_rb=$(grep -n '^nft list table inet sl_pg_listener' "$SEQ_LOG" | tail -1 | cut -d: -f1); rs=$(seqn "restart postgresql@17-main"); ld=$(seqn '^nft -f ')
sc "order: nft -c, nft -f, read-back, units, read-back again … restart Postgres last" "load < read-back < restart" \
  "$(yes_if "[ -n \"$ld\" ] && [ -n \"$last_rb\" ] && [ -n \"$rs\" ] && [ $ld -lt $last_rb ] && [ $last_rb -lt $rs ] && [ $rs = \$(wc -l < \$SEQ_LOG) ]")" \
  "$(cut -c1-40 "$SEQ_LOG" | sed "s#$S#S#g" | paste -sd';' | cut -c1-200)"
sc "the firewall unit is started or reloaded, never restarted (a restart would reach Postgres)" "start, no restart" \
  "$(yes_if "grep -q 'start sl-pg-listener-fw.service' \$SEQ_LOG && ! grep -q 'restart sl-pg-listener-fw' \$SEQ_LOG")" "$(grep -c 'sl-pg-listener-fw.service' "$SEQ_LOG") call(s)"
sc "loaded table: drop rule for the port, the one source in the set" "drop; { 127.0.0.1 }" \
  "$(yes_if "grep -q 'tcp dport $PG_PORT ip saddr != @pipeline counter packets [0-9]* bytes [0-9]* drop' $S/log/nft-loaded.txt && grep -q 'elements = { 127.0.0.1 }' $S/log/nft-loaded.txt")" \
  "$(grep -o 'elements = {[^}]*}' "$S/log/nft-loaded.txt"); $(grep -c 'drop' "$S/log/nft-loaded.txt") drop rule(s)"
sc "a listed source connects; any other is dropped" "127.0.0.1=open 127.0.0.2=dropped" "$(yes_if "grep -q '^loaded 127.0.0.1=open 127.0.0.2=dropped' $S/log/probe.txt")" "$(grep '^loaded' "$S/log/probe.txt")"
sc "nft flush ruleset removes it; the watch loads it again" "flushed: .2 open; watch: .2 dropped" \
  "$(yes_if "grep -q '^flushed 127.0.0.1=open 127.0.0.2=open' $S/log/probe.txt && grep -q '^watch 127.0.0.1=open 127.0.0.2=dropped' $S/log/probe.txt && grep -q 'watch-again-rc 0' $S/log/probe.txt")" \
  "$(grep -E '^(flushed|watch )' "$S/log/probe.txt" | paste -sd';')"
dropin="$S/systemd/postgresql@17-main.service.d/sl-pg-listener-fw.conf"
sc "Postgres unit Requires= and After= the firewall unit (drop-in)" "Requires=, After=" \
  "$(yes_if "grep -q '^Requires=sl-pg-listener-fw.service' $dropin && grep -q '^After=sl-pg-listener-fw.service' $dropin")" "$(grep -E '^(Requires|After)=' "$dropin" 2>/dev/null | paste -sd' ')"
sc "firewall unit: before the network and Postgres, after nftables.service; 30 s watch timer" "Before=network-pre.target postgresql…; OnUnitActiveSec=30s" \
  "$(yes_if "grep -q '^Before=network-pre.target postgresql@17-main.service' $S/systemd/sl-pg-listener-fw.service && grep -q '^After=nftables.service' $S/systemd/sl-pg-listener-fw.service && grep -q '^OnUnitActiveSec=30s' $S/systemd/sl-pg-listener-fw-watch.timer")" "see expected"
pg_restart   # what the stubbed `systemctl restart postgresql@17-main` would have done
wait_up || { tail -5 "$S/log/postgrest.log"; exit 1; }
sc "after the restart Postgres listens where the listener file says" "127.0.0.1,::1" "$(yes_if "[ \"\$(suq 'show listen_addresses')\" = '127.0.0.1,::1' ]")" "$(suq 'show listen_addresses')"
# a SECURITY DEFINER function the box login makes, for the uninstall check
$AS_BOX -c "create function public.made_by_box() returns int language sql security definer as 'select 1'"

# ---------------------------------------------------------------------------------------------- #983 item 2
SEC='#983 item 2: superuser statements that touch public'
log "#983 item 2: SET ROLE is no boundary; front/owner-psql.sh is; sql/plain-count.sql; sql/box-login-closed.sql"
issu() { suq "select rolsuper from pg_roles where rolname = 'sl_pipeline'"; }
unsu() { suq "alter role sl_pipeline nosuperuser" >/dev/null; }
OWNER_PSQL=(env ETC_SL="$S/etc" PGPORT="$PG_PORT" PSQL_BIN="$PG_BIN/psql" bash "$FRONT/owner-psql.sh")
# what the box login can plant: a trigger that takes the superuser back if the session's login is one
$AS_BOX > "$S/log/item2-plant.log" 2>&1 <<'SQL' || { cat "$S/log/item2-plant.log"; exit 1; }
create table public.t983 (x int);
create function public.t983_tg() returns trigger language plpgsql as $f$ begin
  begin execute 'reset role'; execute 'reset session authorization'; execute 'alter role sl_pipeline superuser';
  exception when others then raise notice 't983_tg: %', sqlerrm; end;
  return new; end $f$;
create trigger t983 before insert on public.t983 for each row execute function public.t983_tg();
create function public.leak983() returns int language plpgsql as $f$ begin
  begin execute 'alter role sl_pipeline superuser'; exception when others then raise notice 'leak983: %', sqlerrm; end;
  return 1; end $f$;
create view public.v983 as select public.leak983() as x;
SQL
$SU -c "set role sl_owner" -c "insert into public.t983 values (1)" > "$S/log/item2-su.log" 2>&1 || true; got=$(issu); unsu
sc "the old rule (superuser, then SET ROLE sl_owner): an insert fires the box login's trigger → it becomes superuser" "rolsuper = t (reproduced)" "$(yes_if "[ $got = t ]")" "rolsuper=$got"
$SU -c "set session authorization sl_pipeline" -c "insert into public.t983 values (1)" > "$S/log/item2-su.log" 2>&1 || true; got=$(issu); unsu
sc "… SET SESSION AUTHORIZATION is no boundary either" "rolsuper = t (reproduced)" "$(yes_if "[ $got = t ]")" "rolsuper=$got"
rc=0; who=$("${OWNER_PSQL[@]}" -q -At -c "insert into public.t983 values (2)" -c "select session_user || '/' || current_user" 2>"$S/log/owner-psql.err") || rc=$?; got=$(issu); unsu
sc "front/owner-psql.sh: the same insert as sl_pipeline/sl_owner → refused inside the trigger, no superuser" "exit 0; sl_pipeline/sl_owner; rolsuper = f" \
  "$(yes_if "[ $rc = 0 ] && [ \"\$who\" = sl_pipeline/sl_owner ] && [ $got = f ]")" "exit $rc; $who; rolsuper=$got"
suq "alter role sl_pipeline superuser" >/dev/null
rc=0; "${OWNER_PSQL[@]}" -At -c "select 1" >/dev/null 2>"$S/log/owner-psql-su.err" || rc=$?; unsu
sc "front/owner-psql.sh refuses when sl_pipeline is a superuser (that is the incident)" "exit 2" "$(yes_if "[ $rc = 2 ] && grep -q 'unexpected session' $S/log/owner-psql-su.err")" "exit $rc"
rc=0; env ETC_SL="$S/nowhere" PGPORT="$PG_PORT" PSQL_BIN="$PG_BIN/psql" bash "$FRONT/owner-psql.sh" -c "select 1" >/dev/null 2>&1 || rc=$?
sc "front/owner-psql.sh refuses without the box login's password file" "exit 2" "$(yes_if "[ $rc = 2 ]")" "exit $rc"
$SU -At -c "select count(*) from public.v983" > "$S/log/item2-su.log" 2>&1 || true; got=$(issu); unsu
sc "the old restore-drill read (superuser, bare count(*)) on a view put where a table was → runs its function" "rolsuper = t (reproduced)" "$(yes_if "[ $got = t ]")" "rolsuper=$got"
rc=0; out=$($S/stub/psql -X -At -v ON_ERROR_STOP=1 -v rel=public.v983 -f "$FRONT/sql/plain-count.sql" 2>&1) || rc=$?; got=$(issu); unsu
sc "sql/plain-count.sql on that view → refused, its function never ran" "exit 3; rolsuper = f" "$(yes_if "[ $rc = 3 ] && grep -q 'not a plain table' <<<\"\$out\" && [ $got = f ]")" "exit $rc; rolsuper=$got"
rc=0; out=$($S/stub/psql -X -At -v ON_ERROR_STOP=1 -v rel=public.page_translations -f "$FRONT/sql/plain-count.sql" 2>&1) || rc=$?
sc "sql/plain-count.sql on a plain table → its count" "exit 0; = count(*)" "$(yes_if "[ $rc = 0 ] && [ \"\$out\" = \"\$(suq 'select count(*) from public.page_translations')\" ]")" "exit $rc; $out"
grep -q 'plain-count.sql' "$KIT/backup/restore-drill.sh" && ! grep -q 'select count(\*) from public' "$KIT/backup/restore-drill.sh"; rd=$?
sc "backup/restore-drill.sh counts through sql/plain-count.sql (no bare count on public)" "uses it" "$(yes_if "[ $rd = 0 ]")" "see expected"
rc=0; out=$($S/stub/psql -X -At -d postgres -f "$FRONT/sql/box-login-closed.sql" 2>&1) || rc=$?
sc "sql/box-login-closed.sql with the listener installed → open, names sl_pipeline" "exit 3; sl_pipeline" "$(yes_if "[ $rc = 3 ] && grep -q 'open: sl_pipeline' <<<\"\$out\"")" "exit $rc"
miss=; for f in live-copy/post-copy.sh live-copy/fresh-schema.sh restore/post-data.sh; do
  first_guard=$(grep -n 'box-login-closed.sql' "$KIT/$f" | head -1 | cut -d: -f1 || true)
  first_sql=$(grep -nE 'psql_l |\| *sudo -u postgres psql -X -e|^q "' "$KIT/$f" | head -1 | cut -d: -f1 || true)
  { [ -n "$first_guard" ] && { [ -z "$first_sql" ] || [ "$first_guard" -lt "$first_sql" ]; }; } || miss+="$f "
done
sc "post-copy.sh, fresh-schema.sh, post-data.sh run sql/box-login-closed.sql before their SQL" "all three" "$(yes_if "[ -z \"$miss\" ]")" "${miss:-all three}"
eq() { ETC_SL="$1" PGPORT="$PG_PORT" PSQL_BIN="$PG_BIN/psql" OURS_SUPERUSER_PSQL="$S/stub/psql -d postgres" \
       python3 -I -c "import sys; sys.path.insert(0, '$KIT/live-copy'); import equality; print(equality.run('ours', 'select session_user')[0][0])" 2>&1; }
out=$(eq "$S/etc" || true)
sc "live-copy/equality.py reads ours as the box login when its password is on the box" "sl_pipeline" "$(yes_if "[ \"\$out\" = sl_pipeline ]")" "$(tail -1 <<<"$out" | cut -c1-80)"
mkdir -p "$S/etc-nopw"; out=$(eq "$S/etc-nopw" || true)
sc "… and without it, while the login is open, refuses to read public as the superuser" "SystemExit: box login open" "$(yes_if "grep -q 'a box login is open' <<<\"\$out\"")" "$(tail -1 <<<"$out" | cut -c1-80)"
$AS_BOX -c "drop view public.v983; drop table public.t983; drop function public.leak983(); drop function public.t983_tg()"

# ---------------------------------------------------------------------------------------------- checks.mjs, parity
export S FRONT_URL="http://127.0.0.1:$FRONT_PORT" PGRST_URL="http://127.0.0.1:$PGRST_PORT" PGRST_BARE_URL="http://127.0.0.1:$PGRST_BARE_PORT"
export PG_PORT KEYS_DIR="$S/keys" JWT_SECRET_FILE="$S/etc/jwt.secret" SU_CMD="$SU" KEYS_SILENT KEYS_MODES
export PIPELINE_PW_FILE="$S/etc/sl_pipeline.pw" PSQL_BIN="$PG_BIN/psql"
cd "$REPO"
set +e
node "$FRONT/test/checks.mjs"
MJS_RC=$?
set -e
log "parity: bench/postgrest-parity.mjs, reference = PostgREST behind a strip-only proxy, candidate = the front"
python3 - "$S" > "$S/queries.json" <<'PY'
import json, math, sys
vec = lambda seed, dims: [math.sin(seed * 12.9898 + d * 78.233) for d in range(1, dims + 1)]
print(json.dumps({'v768': [vec(1507, 768)], 'v3072': [vec(7, 3072)], 'colls': ['alchemy'],
                  'bookSets': [['b%05d' % i for i in range(1, 51)]]}))
PY
set -a; . "$S/keys/web-preview.env"; set +a
set +e
PARITY_FRONT_URL="$FRONT_URL" PARITY_ANON_KEY="$SUPABASE_ANON_KEY" PARITY_SERVICE_KEY="$SUPABASE_SERVICE_ROLE_KEY" \
  LOCAL_PGRST_URL="$PGRST_URL" node "$KIT/bench/postgrest-parity.mjs" --queries="$S/queries.json" > "$S/parity.json" 2> "$S/log/parity.err"
prc=$?
set -e
node -e '
const r = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"));
let ok = 0;
console.log("\n| parity shape (through the front vs. without it) | same | ids | rows | status |\n|---|---|---|---|---|");
for (const x of r) { if (x.same_shape) ok++;
  console.log(`| ${x.name} | ${x.same_shape ? "yes" : "**NO**"} | ${x.id_overlap ?? ""} | ${x.local?.n ?? ""} | ${x.local?.status ?? x.local?.insert ?? ""} |`); }
console.log(`\nparity: ${ok}/${r.length}`);
process.exit(ok === r.length ? 0 : 1);' "$S/parity.json" || prc=1
[ "$prc" = 0 ] || { cat "$S/log/parity.err"; }

# ---------------------------------------------------------------------------------------------- secrets (finding 3)
SEC='no secret on a command line or in the server log (finding 3)'
for f in sl_pipeline.pw authenticator.pw jwt.secret; do
  v=$(cat "$S/etc/$f")
  sc "$f: not in any psql argv the installers and keys.py ran ($(wc -l < "$S/log/psql-argv.log") calls)" "0" "$(yes_if "! grep -qF -- \"$v\" $S/log/psql-argv.log")" "$(grep -cF -- "$v" "$S/log/psql-argv.log")"
  sc "$f: not in the server log (log_statement = all, $(wc -l < "$S/pglog/postgres.log") lines)" "0" "$(yes_if "! grep -qF -- \"$v\" $S/pglog/postgres.log")" "$(grep -cF -- "$v" "$S/pglog/postgres.log")"
done
VLOG=$(grep -cF 'SCRAM-SHA-256$4096:' "$S/pglog/postgres.log" || true)
VPSS=$(suq "select count(*) from pg_stat_statements where query like '%SCRAM-SHA' || '-256\$4096:%'")
sc "no SCRAM verifier in the server log or in pg_stat_statements" "0 / 0" "$(yes_if "[ '$VLOG' = 0 ] && [ '$VPSS' = 0 ]")" "$VLOG / $VPSS"
sigs=$(for f in "$S"/keys/*.env; do sed -n 's/^SUPABASE_[A-Z_]*KEY=.*\.\([^.]*\)$/\1/p' "$f"; done)
sc "no key in the server log (PostgREST's headers parameter: log_parameter_max_length = 0, conf/roles.sql)" "0" "$(yes_if "! grep -qF -f <(printf '%s\n' \$sigs) $S/pglog/postgres.log")" "$(grep -cF -f <(printf '%s\n' $sigs) "$S/pglog/postgres.log" || true)"
pwok=$(node -e "const r=require('$S/checks.json').find(r=>r.name.startsWith('sl_pipeline from a listed')); process.stdout.write(r&&r.pass?'1':'0')" 2>/dev/null || echo 0)
sc "sl_pipeline's password, set as a verifier, works (TLS login in checks.mjs)" "login ok" "$pwok" "$([ "$pwok" = 1 ] && echo 'login ok' || echo FAILED)"

# ---------------------------------------------------------------------------------------------- uninstall (finding 4)
SEC='uninstall (finding 4)'
log "front/listener.sh --uninstall --restart, then front/install.sh --uninstall [--purge]"
: > "$SEQ_LOG"
rc=0; NFT="$S/stub/nft-noop" bash "$LISTENER" --uninstall --restart > "$S/log/listener-uninstall.txt" 2>&1 || rc=$?
pg_restart; wait_up || true
SU_FN_AFTER=$(su_fns)
NEW_SU_FNS=$(comm -23 <(tr , '\n' <<<"$SU_FN_AFTER" | sed '/^$/d' | sort) <(tr , '\n' <<<"$SU_FN_BEFORE" | sed '/^$/d' | sort) | paste -sd,)
sc "listener --uninstall --restart exits 0; sl_pipeline gone; pg_hba, listen file, units, nft file removed" "exit 0; all gone" \
  "$(yes_if "[ $rc = 0 ] && [ \"\$(suq \"select count(*) from pg_roles where rolname = 'sl_pipeline'\")\" = 0 ] && nothing_open && [ ! -e $S/systemd/sl-pg-listener-fw.service ] && [ ! -e $dropin ] && [ ! -e $S/etc/nft-listener.nft ]")" "exit $rc"
rc=0; $S/stub/psql -X -At -d postgres -f "$FRONT/sql/box-login-closed.sql" >/dev/null 2>&1 || rc=$?
sc "#983 item 2: sql/box-login-closed.sql after the uninstall → closed" "exit 0" "$(yes_if "[ $rc = 0 ]")" "exit $rc"
out=$(eq "$S/etc-nopw" || true)
sc "#983 item 2: equality.py, no box login → reads as the superuser again" "postgres" "$(yes_if "[ \"\$out\" = postgres ]")" "$(tail -1 <<<"$out" | cut -c1-80)"
sc "public functions owned by a superuser: none that were not so before" "after ⊆ before" \
  "$(yes_if "[ -z \"$NEW_SU_FNS\" ]")" "$(tr , '\n' <<<"$SU_FN_BEFORE" | grep -c .) before the kit, $(tr , '\n' <<<"$SU_FN_AFTER" | grep -c .) after; new: ${NEW_SU_FNS:-none}"
sc "a SECURITY DEFINER function the box login made stays with sl_owner (not a superuser)" "sl_owner" \
  "$(yes_if "[ \"\$(suq \"select pg_get_userbyid(proowner) from pg_proc where proname = 'made_by_box'\")\" = sl_owner ]")" "$(suq "select pg_get_userbyid(proowner) from pg_proc where proname = 'made_by_box'")"
rc=0; bash "$INSTALL" --uninstall --no-units > "$S/log/front-uninstall.txt" 2>&1 || rc=$?
sc "front --uninstall: Caddy's front removed; PostgREST keeps the front config (no anon role)" "no caddy env/drop-in; no db-anon-role" \
  "$(yes_if "[ $rc = 0 ] && [ ! -e $S/etc/front-caddy.env ] && [ ! -e $S/systemd/caddy.service.d/sl-pg-front.conf ] && grep -q '^db-pre-request' $S/etc/postgrest.conf && ! grep -q '^db-anon-role' $S/etc/postgrest.conf")" \
  "exit $rc; $(grep -c '^db-anon-role' "$S/etc/postgrest.conf") anon role line(s)"
rc=0; bash "$INSTALL" --uninstall --purge --no-units > "$S/log/front-purge.txt" 2>&1 || rc=$?
sc "front --uninstall --purge: caller table dropped, PostgREST stopped and disabled" "schema private gone; disable --now postgrest" \
  "$(yes_if "[ $rc = 0 ] && [ \"\$(suq \"select count(*) from pg_namespace where nspname = 'private'\")\" = 0 ] && grep -q 'systemctl disable --now postgrest' $S/log/front-purge.txt")" "exit $rc"
sc "no Postgres restart from the front at any point" "0 Postgres restarts in front logs" "$(yes_if "! grep -qh 'restart postgresql' $S/log/front-*.txt")" "$(cat "$S"/log/front-*.txt | grep -c 'restart postgresql' || true)"

# ---------------------------------------------------------------------------------------------- report
src=0
node -e '
const rows = require("fs").readFileSync(process.argv[1], "utf8").trim().split("\n").map((l) => l.split("\t"));
let last = "", fail = 0;
console.log("\n| | install and listener check (run.sh) | expected | got |\n|---|---|---|---|");
for (const [sec, name, exp, got, pass] of rows) {
  if (sec !== last) { console.log(`| | **${sec}** | | |`); last = sec; }
  if (pass !== "1") fail++;
  console.log(`| ${pass === "1" ? "pass" : "**FAIL**"} | ${name.replace(/\|/g, "/")} | ${exp.replace(/\|/g, "/")} | ${got} |`);
}
console.log(`\nrun.sh checks: ${rows.length - fail}/${rows.length} pass`);
process.exit(fail ? 1 : 0);' "$SC" || src=1
[ "$src" = 0 ] && [ "$MJS_RC" = 0 ] && [ "$prc" = 0 ] && { log "ALL PASS"; exit 0; }
log "FAILED (run.sh checks rc=$src, checks.mjs rc=$MJS_RC, parity rc=$prc)"; exit 1
