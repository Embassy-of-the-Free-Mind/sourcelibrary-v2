#!/bin/bash
# The SQL listener for the four job boxes, and their login (v3 #967; split from front/install.sh by #978).
# A separate, explicit step: front/install.sh (the HTTPS front) never runs it. Access rules: ACCESS.md.
# PRIOR ART: mongo-selfhost/listener/setup-member.sh opens the Mongo listener to the same four boxes; this was
# step 4 of front/install.sh before the review of PR #972.
#
#   front/listener.sh --dry-run     the checks and the plan; change nothing (the default). Exit 3 if a check refuses.
#   front/listener.sh --apply       box login, TLS, firewall (loaded and read back), units, then pg_hba and the
#                                   listen address. Postgres reads listen_addresses at a restart only:
#   front/listener.sh --apply --restart   … and restart Postgres at the end, after the firewall is read back again
#   front/listener.sh --uninstall [--restart]   close it: pg_hba line and listen address out, the sl_pipeline login
#                                   dropped (sl_owner keeps what it owns). The firewall stays until Postgres has
#                                   been restarted off the public address, so give --restart (or run it again after).
#   front/listener.sh render <hba|listener|nft|fw-unit|watch-unit|watch-timer|pg-dropin>   print one generated file
#   --no-units                      do not call systemctl (the test's refusal paths; a box without systemd)
#   --accept-superuser-jobs         install although sql/superuser-jobs-check.sql FAILs. Only with the reason on the
#                                   issue: while a superuser runs a job, the box login is superuser-equivalent.
#
# Refuses to open the port when: PIPELINE_SOURCES holds anything but single IPv4 hosts; the server's pg_hba (with
# its includes) has a line that would let a superuser in over TCP from anything but loopback, or a line in error;
# a pg_cron job runs as a superuser (sql/superuser-jobs-check.sql, on either role); sql/listener-preconditions.sql
# FAILs (a superuser definer the login may run, an event trigger, a superuser-owned object in public, a
# run_as_owner subscription); ROLE disagrees with
# pg_is_in_recovery() (primary = not in recovery, replica = in recovery; lib.sh check_role, #983 item 1).
#
# Reads /etc/sl-postgres/front.env (root, 600):
#   PIPELINE_SOURCES   the job boxes' public IPv4 addresses, comma-separated (main, gex45, l7a, cloudlayer); one
#                      host each (a bare address or /32). IPv6 is refused: the listener binds this box's IPv4 only.
#   PUBLIC_ADDRESS     optional: this box's public IPv4 for the listener (default: the first global non-10.x one)
#   DB_HOST            optional: the name or address the boxes put in SUPABASE_DB_URL; when set, the URL is
#                      written to /etc/sl-postgres/pipeline-db.url (600) for keys.py mint --db-url-file
# Generates on first --apply, mode 600, never printed: /etc/sl-postgres/sl_pipeline.pw, the TLS key and certificate.
#
# What keeps the port closed, in order: the Hetzner firewall (outside the box; the install job sets it); nft table
# inet sl_pg_listener (drops every source not listed, before ufw or anything else); pg_hba (only sl_pipeline,
# only from the listed hosts, TLS + SCRAM). The Postgres unit Requires= the firewall unit, so Postgres does not
# start without the table. If another tool flushes the whole rule set (`nft flush ruleset`, a restart of
# nftables.service), the watch timer loads the table again within 30 s; until then pg_hba and the Hetzner
# firewall still hold.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
KIT="$(cd "$HERE/.." && pwd)"
# shellcheck source=lib.sh
. "$HERE/lib.sh"

MODE=dry; RESTART=0; WHAT=; ACCEPT_SU_JOBS=0
while [ $# -gt 0 ]; do
  case "$1" in
    --dry-run) MODE=dry ;;
    --apply) MODE=apply ;;
    --uninstall) MODE=uninstall ;;
    --restart) RESTART=1 ;;
    --no-units) NO_UNITS=1 ;;
    --accept-superuser-jobs) ACCEPT_SU_JOBS=1 ;;
    render) MODE=render; WHAT="${2:-}"; shift ;;
    -h|--help) sed -n '2,39p' "$0"; exit 0 ;;
    *) echo "unknown argument: $1" >&2; exit 2 ;;
  esac
  shift
done

read_front_env
read_postgrest_conf
: "${PIPELINE_SOURCES:?PIPELINE_SOURCES not set in $FRONT_ENV}"

# ---------------------------------------------------------------------------------------- sources (finding 5)
ipv4_host() {  # a dotted IPv4 address with every octet 0..255
  local IFS=. o; [[ "$1" =~ ^[0-9]{1,3}(\.[0-9]{1,3}){3}$ ]] || return 1
  for o in $1; do [ "$((10#$o))" -le 255 ] || return 1; done
}
SOURCES=
for s in $(echo "$PIPELINE_SOURCES" | tr ',' ' '); do
  case "$s" in
    *:*) die "PIPELINE_SOURCES: $s is IPv6; refused: the listener binds this box's IPv4 address only, so a box reaches it over IPv4 (give its IPv4 address)" ;;
    */32) s="${s%/32}" ;;
    */*) die "PIPELINE_SOURCES: $s is a range; refused: one host per entry (a bare address or /32), so a typo cannot open the port to a network" ;;
  esac
  ipv4_host "$s" || die "PIPELINE_SOURCES: not an IPv4 address: $s"
  [ "$s" = 0.0.0.0 ] && die "PIPELINE_SOURCES: refusing 0.0.0.0"
  SOURCES+="$s"$'\n'
done
SOURCES=$(printf '%s' "$SOURCES" | sort -u)
[ -n "$SOURCES" ] || die "PIPELINE_SOURCES is empty"
[ "$(wc -l <<<"$SOURCES")" -le 8 ] || die "PIPELINE_SOURCES: more than 8 hosts; the listener is for the job boxes only"
PUBLIC_ADDRESS="${PUBLIC_ADDRESS:-$(ip -4 -o addr show scope global 2>/dev/null | awk '$4 !~ /^10\./ {sub("/.*","",$4); print $4; exit}')}"
ipv4_host "${PUBLIC_ADDRESS:-x}" && [ "$PUBLIC_ADDRESS" != 0.0.0.0 ] || die "no public IPv4 address (set PUBLIC_ADDRESS)"
PRIV="${PRIVATE_ADDRESS-$(ip -4 -o addr show 2>/dev/null | awk '$2!="lo" && $4 ~ /^10\./ {sub("/.*","",$4); print $4; exit}' || true)}"

# ---------------------------------------------------------------------------------------------- generated files
FW_UNIT_NAME=sl-pg-listener-fw.service
WATCH_NAME=sl-pg-listener-fw-watch
NFT_FILE="$ETC_SL/nft-listener.nft"
WATCH_SCRIPT="$ETC_SL/nft-listener-watch.sh"
PG_DROPIN="$SYSTEMD_DIR/$PG_UNIT.d/sl-pg-listener-fw.conf"
render_hba() {
  echo "$MARK"
  echo "# The job boxes' SQL listener: TLS, password (SCRAM), the sl_pipeline login only, database postgres only."
  echo "# Anything not matched here or above is refused (pg_hba has no default allow)."
  while read -r s; do printf 'hostssl postgres sl_pipeline %s/32 scram-sha-256\n' "$s"; done <<<"$SOURCES"
  echo "# The same login from this box itself, for front/owner-psql.sh (SQL in public as the owner, not the superuser; #983)."
  echo "hostssl postgres sl_pipeline 127.0.0.1/32 scram-sha-256"
}
render_listener() {
  local addrs; addrs=$(printf '%s\n' 127.0.0.1 ${PRIV:+"$PRIV"} "$PUBLIC_ADDRESS" | awk '!seen[$0]++' | paste -sd,)
  cat <<EOF
$MARK
# Listen on the public address too (the job boxes); loopback and the private network as before (16-listen.conf).
# Postgres has one port for every address, so the listener is the server's own port; the firewall table
# (sl-pg-listener-fw) and pg_hba (pg_hba.d/50-sl-pg-front.conf) keep it to the job boxes.
listen_addresses = '$addrs'
ssl = on
ssl_cert_file = '$ETC_SL/tls/server.crt'
ssl_key_file = '$ETC_SL/tls/server.key'
ssl_min_protocol_version = 'TLSv1.2'
password_encryption = 'scram-sha-256'
EOF
}
render_nft() {
  local set; set=$(paste -sd, <<<"$SOURCES")
  cat <<EOF
$MARK
# Only the job boxes reach Postgres on the public address. Its own table, so nothing else in the ruleset is touched;
# it only drops, it never accepts (a host firewall that drops first, e.g. ufw, needs its own allow: listener.sh adds it).
table inet sl_pg_listener
delete table inet sl_pg_listener
table inet sl_pg_listener {
	set pipeline {
		type ipv4_addr
		elements = { $set }
	}
	chain input {
		type filter hook input priority filter - 10; policy accept;
		ip daddr $PUBLIC_ADDRESS tcp dport $PG_PORT ip saddr != @pipeline counter drop
	}
}
EOF
}
render_watch_script() {
  cat <<EOF
#!/bin/sh
$MARK
# Run every 30 s by $WATCH_NAME.timer: if anything removed the table (nft flush ruleset, a restart of
# nftables.service), load it again. Silent when the table is there.
/usr/sbin/nft list table inet sl_pg_listener >/dev/null 2>&1 && exit 0
echo "sl_pg_listener table missing: loading it again" >&2
exec /usr/sbin/nft -f $NFT_FILE
EOF
}
render_fw_unit() {
  cat <<EOF
$MARK
[Unit]
Description=Firewall table for the Postgres listener: job boxes only (v3 #967, #978)
# Loaded before the network and before Postgres; $PG_UNIT Requires= this unit (drop-in), so Postgres does not
# start if the table cannot be loaded. After nftables.service, whose /etc/nftables.conf may flush the rule set.
DefaultDependencies=no
Wants=network-pre.target
Before=network-pre.target $PG_UNIT
After=nftables.service
[Service]
Type=oneshot
RemainAfterExit=yes
ExecStart=/usr/sbin/nft -f $NFT_FILE
ExecReload=/usr/sbin/nft -f $NFT_FILE
ExecStop=/usr/sbin/nft delete table inet sl_pg_listener
[Install]
WantedBy=multi-user.target
EOF
}
render_watch_unit() {
  cat <<EOF
$MARK
[Unit]
Description=Reload the Postgres listener's firewall table if it was flushed (v3 #978)
[Service]
Type=oneshot
ExecStart=/bin/sh $WATCH_SCRIPT
EOF
}
render_watch_timer() {
  cat <<EOF
$MARK
[Unit]
Description=Every 30 s: is the Postgres listener's firewall table still loaded? (v3 #978)
[Timer]
OnBootSec=30s
OnUnitActiveSec=30s
AccuracySec=1s
[Install]
WantedBy=timers.target
EOF
}
render_pg_dropin() {
  cat <<EOF
$MARK
# Postgres listens on the public address only with the firewall table loaded.
[Unit]
Requires=$FW_UNIT_NAME
After=$FW_UNIT_NAME
EOF
}

if [ "$MODE" = render ]; then
  case "$WHAT" in
    hba) render_hba ;; listener) render_listener ;; nft) render_nft ;; fw-unit) render_fw_unit ;;
    watch-unit) render_watch_unit ;; watch-timer) render_watch_timer ;; watch-script) render_watch_script ;;
    pg-dropin) render_pg_dropin ;;
    *) die "render what? hba|listener|nft|fw-unit|watch-unit|watch-timer|watch-script|pg-dropin" ;;
  esac
  exit 0
fi

# Read the loaded table back; die unless it holds the drop rule for this port and every listed source.
readback() {
  local out set
  out=$($NFT list table inet sl_pg_listener 2>&1) || die "firewall read-back: table inet sl_pg_listener is not loaded ($out). Nothing opened."
  grep -q 'hook input' <<<"$out" || die "firewall read-back: no input hook in the loaded table. Nothing opened."
  grep -Eq "ip daddr $PUBLIC_ADDRESS tcp dport $PG_PORT ip saddr != @pipeline .*drop" <<<"$out" \
    || die "firewall read-back: no drop rule for port $PG_PORT on the public address. Nothing opened."
  set=$(awk '/set pipeline/,/}/' <<<"$out" | tr -s ' \t,{}=\n' ' ')
  while read -r s; do
    grep -qw -- "$s" <<<"$set" || die "firewall read-back: source $s is not in the loaded set. Nothing opened."
  done <<<"$SOURCES"
  say "firewall read back: drop rule for port $PG_PORT, $(wc -l <<<"$SOURCES") source(s) in the set"
}

echo "front/listener.sh: mode=$MODE role=$ROLE box=$(hostname -s)"
echo "  SQL listener for $(wc -l <<<"$SOURCES") host(s) on this box's public address"

# ------------------------------------------------------------------------------------------------ uninstall
if [ "$MODE" = uninstall ]; then
  check_role   # ROLE=replica on the primary would leave the sl_pipeline login in place
  restore_file "$PG_CONF_DIR/conf.d/30-sl-pg-front-listener.conf"
  restore_file "$PG_CONF_DIR/pg_hba.d/50-sl-pg-front.conf"
  if grep -q '^include_if_exists .*50-sl-pg-front.conf' "$PG_CONF_DIR/pg_hba.conf" 2>/dev/null; then
    sed -i '/sl-pg-front (v3 #967)/d; /^include_if_exists .*50-sl-pg-front.conf/d' "$PG_CONF_DIR/pg_hba.conf"
    say "removed the include line from pg_hba.conf"
  fi
  q -c 'select pg_reload_conf()' >/dev/null; say "pg_hba reloaded: no new sl_pipeline connection is accepted"
  rm -f "$ETC_SL/pipeline-db.url"
  if [ "$ROLE" = primary ]; then
    # sl_owner keeps everything it owns (a non-superuser, NOLOGIN): nothing is handed to the superuser (finding 4).
    q <<'SQL' >/dev/null
SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE usename = 'sl_pipeline';
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'sl_pipeline') THEN
    ALTER ROLE sl_pipeline NOLOGIN;
    REASSIGN OWNED BY sl_pipeline TO sl_owner;
    DROP OWNED BY sl_pipeline;
    DROP ROLE sl_pipeline;
  END IF;
END $$;
SQL
    say "sl_pipeline dropped; sl_owner (not a superuser, no login) keeps what it owns"
  fi
  if [ "$RESTART" = 1 ]; then
    sysd restart "$PG_UNIT" || die "Postgres restart failed: the firewall and its units are left in place"
    say "restarted $PG_UNIT: it no longer listens on the public address"
    rm -f "$PG_DROPIN"; rmdir "$(dirname "$PG_DROPIN")" 2>/dev/null || true
    sysd daemon-reload || true
    sysd disable --now "$WATCH_NAME.timer" 2>/dev/null || true
    sysd disable --now "$FW_UNIT_NAME" 2>/dev/null || true
    $NFT delete table inet sl_pg_listener 2>/dev/null || true
    rm -f "$SYSTEMD_DIR/$FW_UNIT_NAME" "$SYSTEMD_DIR/$WATCH_NAME.service" "$SYSTEMD_DIR/$WATCH_NAME.timer" "$NFT_FILE" "$WATCH_SCRIPT"
    if [ "$NO_UNITS" = 0 ] && command -v "$UFW_BIN" >/dev/null && $UFW_BIN status 2>/dev/null | grep -q 'sl-pg-listener'; then
      $UFW_BIN status numbered | awk -F'[][]' '/sl-pg-listener/ {print $2}' | sort -rn | while read -r n; do $UFW_BIN --force delete "$n" >/dev/null; done
      say "ufw: removed the listener's allow rules"
    fi
    sysd daemon-reload || true
    echo "uninstalled the listener."
  else
    echo "pg_hba and the listen address are out; Postgres still listens on the public address until it restarts,"
    echo "so the firewall table and its units stay. Run: front/listener.sh --uninstall --restart"
  fi
  exit 0
fi

# ------------------------------------------------------------------------------------------------ 1. preflight
echo "1. preflight"
BLOCK=()
refuse() { if [ "$MODE" = dry ]; then BLOCK+=("$*"); say "WOULD REFUSE: $*"; else die "$*"; fi; }
command -v "$NFT" >/dev/null || refuse "nft not found"
check_role
# Finding 6: a superuser login over TCP from anything but loopback, in the server's own pg_hba (includes too).
HBA_BAD=$(q <<'SQL'
WITH r AS (SELECT * FROM pg_hba_file_rules),
su AS (SELECT rolname FROM pg_roles WHERE rolsuper)
SELECT format('%s:%s: %s %s %s %s %s', r.file_name, r.line_number, r.type, array_to_string(r.database, ','),
              array_to_string(r.user_name, ','), coalesce(r.address, ''), coalesce(r.netmask, ''),
              coalesce(r.auth_method, '') || coalesce(' (error: ' || r.error || ')', ''))
  FROM r
 WHERE r.error IS NOT NULL
    OR (r.type LIKE 'host%' AND r.auth_method <> 'reject'
        AND NOT (   (r.address ~ '^[0-9.]+$' AND r.netmask ~ '^[0-9.]+$'
                     AND (r.address::inet & r.netmask::inet) <<= '127.0.0.0/8'::inet AND r.netmask::inet >= '255.0.0.0'::inet)
                 OR (r.address = '::1' AND r.netmask = 'ffff:ffff:ffff:ffff:ffff:ffff:ffff:ffff'))
        AND EXISTS (SELECT 1 FROM unnest(r.user_name) u
                     WHERE u = 'all' OR u LIKE '/%'
                        OR u IN (SELECT rolname FROM su)
                        OR (u LIKE '+%' AND EXISTS (SELECT 1 FROM pg_roles s JOIN pg_roles g ON g.rolname = substr(u, 2)
                                                     WHERE s.rolsuper AND pg_has_role(s.oid, g.oid, 'MEMBER')))));
SQL
)
if [ -n "$HBA_BAD" ]; then
  refuse "pg_hba lets a superuser in over TCP from beyond loopback, or has a line in error; read and fix it first:
$(sed 's/^/      /' <<<"$HBA_BAD")"
else say "pg_hba: no superuser login over TCP beyond loopback, no line in error"; fi
# Finding 1: scheduled jobs run by a superuser. On both roles (#983 item 1): the check is one read-only transaction,
# a replica holds the primary's cron.job by streaming, and runs those jobs the moment it is promoted.
CRON_OUT=$(q -f "$HERE/sql/superuser-jobs-check.sql") || die "sql/superuser-jobs-check.sql failed"
sed 's/^/      /' <<<"$CRON_OUT"
if ! grep -q '^RESULT: PASS' <<<"$CRON_OUT"; then
  if [ "$ACCEPT_SU_JOBS" = 1 ]; then
    say "WARNING: --accept-superuser-jobs: a superuser runs scheduled jobs, so the box login is superuser-equivalent (ACCESS.md)"
  else
    refuse "a pg_cron job runs as a superuser: the box login could reach superuser through it. Run front/sql/superuser-jobs-fix.sql (ACCESS.md, \"The box login\"), or pass --accept-superuser-jobs with the reason on the issue"
  fi
fi
UFW=0
if [ "$NO_UNITS" = 0 ] && command -v "$UFW_BIN" >/dev/null && $UFW_BIN status 2>/dev/null | grep -q '^Status: active'; then UFW=1; fi
say "ufw active: $UFW"

# ------------------------------------------------------------------------------------------------ 2. SQL
echo "2. SQL: owner of public (sql/owner-role.sql), box login (sql/box-role.sql), its password (SCRAM verifier on stdin)"
if [ "$ROLE" = primary ]; then
  if [ "$MODE" = dry ]; then
    say "would move to sl_owner: $(q -c "select (select count(*) from pg_class c where c.relnamespace='public'::regnamespace and c.relowner='postgres'::regrole and c.relkind in ('r','p','v','m','f')) || ' relations, ' || (select count(*) from pg_proc p where p.pronamespace='public'::regnamespace and p.proowner='postgres'::regrole and not exists (select 1 from pg_depend d where d.classid='pg_proc'::regclass and d.objid=p.oid and d.deptype='e')) || ' functions'")"
    say "sl_pipeline: $(q -c "select coalesce((select 'exists, login=' || rolcanlogin from pg_roles where rolname='sl_pipeline'), 'absent')")"
    [ -s "$ETC_SL/sl_pipeline.pw" ] || say "would generate $ETC_SL/sl_pipeline.pw (600) and set it as sl_pipeline's password"
  else
    out=$(q -f "$HERE/sql/owner-role.sql" 2>&1) || die "sql/owner-role.sql failed: $out"
    say "$(grep -o 'owner-role: .*' <<<"$out" || echo 'owner-role: applied')"
    q -f "$HERE/sql/box-role.sql"
    [ -s "$ETC_SL/sl_pipeline.pw" ] || (umask 077; openssl rand -hex 24 > "$ETC_SL/sl_pipeline.pw")
    set_password sl_pipeline "$ETC_SL/sl_pipeline.pw"
    say "applied; sl_pipeline's password set from $ETC_SL/sl_pipeline.pw (as a SCRAM verifier)"
  fi
fi

# The rest of the login's way to the superuser (#983, the independent read): definers it may call, event triggers,
# superuser-owned objects in public, a run_as_owner subscription. After owner-role.sql (which moves public's objects),
# on either role; in a dry run only once sl_owner exists (before that, apply makes it first).
if [ "$MODE" = apply ] || [ "$(q -c "select to_regrole('sl_owner') is not null")" = t ]; then
  PRE_OUT=$(q -f "$HERE/sql/listener-preconditions.sql") || die "sql/listener-preconditions.sql failed"
  sed 's/^/      /' <<<"$PRE_OUT"
  grep -q '^RESULT: PASS' <<<"$PRE_OUT" \
    || refuse "sql/listener-preconditions.sql FAILs: the box login could reach the superuser by: $(grep '^  ' <<<"$PRE_OUT" | sed 's/^ *//' | paste -sd';' | sed 's/;/; /g') (ACCESS.md, \"The box login\"; no override)"
else say "sql/listener-preconditions.sql: runs after sql/owner-role.sql (sl_owner does not exist yet)"; fi

# ------------------------------------------------------------------------------------------------ 3. TLS
echo "3. TLS"
if [ ! -s "$ETC_SL/tls/server.key" ]; then
  if [ "$MODE" = dry ]; then say "would generate a self-signed certificate in $ETC_SL/tls/ (pg-client.mjs encrypts and does not verify)"
  else
    install -d -m 750 "$ETC_SL/tls"; chown "root:${PG_OWNER#*:}" "$ETC_SL/tls" 2>/dev/null || true
    (umask 077; openssl req -x509 -newkey rsa:2048 -nodes -days 3650 -subj "/CN=sl-pg-listener-$(hostname -s)" \
      -keyout "$ETC_SL/tls/server.key" -out "$ETC_SL/tls/server.crt" 2>/dev/null) || die "openssl failed"
    chown "$PG_OWNER" "$ETC_SL/tls/server.key" "$ETC_SL/tls/server.crt" || die "chown $PG_OWNER on the TLS files failed"
    chmod 600 "$ETC_SL/tls/server.key"; chmod 644 "$ETC_SL/tls/server.crt"; say "generated $ETC_SL/tls/server.{key,crt}"
  fi
else say "TLS key present"; fi

# ------------------------------------------------------------------------------------------------ 4. firewall
# Finding 2: every step fails closed, and the loaded table is read back, before pg_hba or the listen address
# are written. Nothing below step 4 runs if the table is not loaded and correct.
echo "4. firewall: nft table, its unit (Postgres Requires= it), the 30 s watch"
put_file "$NFT_FILE" 600 root:root "$(render_nft)"
put_file "$WATCH_SCRIPT" 700 root:root "$(render_watch_script)"
put_file "$SYSTEMD_DIR/$FW_UNIT_NAME" 644 root:root "$(render_fw_unit)"
put_file "$SYSTEMD_DIR/$WATCH_NAME.service" 644 root:root "$(render_watch_unit)"
put_file "$SYSTEMD_DIR/$WATCH_NAME.timer" 644 root:root "$(render_watch_timer)"
put_file "$PG_DROPIN" 644 root:root "$(render_pg_dropin)"
if [ "$MODE" = apply ]; then
  $NFT -c -f "$NFT_FILE" || die "nft -c refused $NFT_FILE: nothing opened"
  $NFT -f "$NFT_FILE" || die "nft -f failed: nothing opened"
  readback
  sysd daemon-reload || die "systemctl daemon-reload failed: nothing opened"
  sysd enable "$FW_UNIT_NAME" "$WATCH_NAME.timer" || die "enabling $FW_UNIT_NAME failed: nothing opened"
  # never `restart` the firewall unit: a restart propagates to Postgres through Requires=
  if [ "$NO_UNITS" = 0 ] && $SYSTEMCTL is-active --quiet "$FW_UNIT_NAME"; then sysd reload "$FW_UNIT_NAME" || die "reload $FW_UNIT_NAME failed"
  else sysd start "$FW_UNIT_NAME" || die "start $FW_UNIT_NAME failed: nothing opened"; fi
  sysd start "$WATCH_NAME.timer" || die "start $WATCH_NAME.timer failed: nothing opened"
  readback
  if [ "$UFW" = 1 ]; then
    while read -r s; do
      $UFW_BIN allow from "$s" to "$PUBLIC_ADDRESS" port "$PG_PORT" proto tcp comment 'sl-pg-listener' >/dev/null || die "ufw allow for $s failed"
    done <<<"$SOURCES"
    say "ufw: allowed the sources to the listener"
  fi
elif [ "$UFW" = 1 ]; then say "would add ufw allow rules (comment sl-pg-listener) for each source"; fi

# ------------------------------------------------------------------------------------------------ 5. pg_hba, listen
echo "5. pg_hba and the listen address (only now: the firewall is loaded and read back)"
put_file "$PG_CONF_DIR/pg_hba.d/50-sl-pg-front.conf" 640 "$PG_OWNER" "$(render_hba)"
if ! grep -q '^include_if_exists .*50-sl-pg-front.conf' "$PG_CONF_DIR/pg_hba.conf" 2>/dev/null; then
  if [ "$MODE" = dry ]; then say "would append to pg_hba.conf: include_if_exists $PG_CONF_DIR/pg_hba.d/50-sl-pg-front.conf"
  else printf '%s\ninclude_if_exists %s\n' "$MARK" "$PG_CONF_DIR/pg_hba.d/50-sl-pg-front.conf" >> "$PG_CONF_DIR/pg_hba.conf"; say "appended the include to pg_hba.conf"; fi
  CHANGED+=(pg_hba.conf)
fi
put_file "$PG_CONF_DIR/conf.d/30-sl-pg-front-listener.conf" 644 "$PG_OWNER" "$(render_listener)"
if [ -n "${DB_HOST:-}" ] && [ "$MODE" = apply ] && [ "$ROLE" = primary ]; then
  put_file "$ETC_SL/pipeline-db.url" 600 root:root "postgresql://sl_pipeline:$(cat "$ETC_SL/sl_pipeline.pw")@$DB_HOST:$PG_PORT/postgres?sslmode=require"
fi
if [ "$MODE" = apply ]; then
  # The reload applies ssl = on (a hostssl line is "in error" while ssl is off) and the new pg_hba; Postgres
  # keeps the old pg_hba if the new one has an error, and we stop before any restart.
  q -c 'select pg_reload_conf()' >/dev/null; sleep 1
  bad=$(q -c "select string_agg(file_name || ':' || line_number || ': ' || error, '; ') from pg_hba_file_rules where error is not null")
  [ -z "$bad" ] || die "pg_hba has a line in error after the change (Postgres kept the old one; not restarted): $bad"
  say "pg_hba reloaded, no line in error"
fi

echo
if [ "$MODE" = dry ]; then
  echo "dry run: ${#CHANGED[@]} file(s) would change; nothing was written."
  if [ "${#BLOCK[@]}" -gt 0 ]; then echo "--apply would REFUSE (${#BLOCK[@]} reason(s) above)."; exit 3; fi
  echo "Run with --apply."
else
  readback
  if [ "$RESTART" = 1 ]; then
    sysd restart "$PG_UNIT" || die "restart of $PG_UNIT failed"
    echo "applied and restarted $PG_UNIT: it listens on the public address, behind the table read back above."
  else
    echo "applied. Postgres listens on the public address after a restart: front/listener.sh --apply --restart"
  fi
  echo "next: the Hetzner firewall rule (the four hosts, this port); keys.py mint --db-url-file $ETC_SL/pipeline-db.url"
fi
