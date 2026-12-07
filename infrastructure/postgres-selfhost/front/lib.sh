# Shared by front/install.sh (the HTTPS front) and front/listener.sh (the SQL listener for the job boxes), v3 #967/#978.
# PRIOR ART: none — this is the part the two scripts had in one file before the split (#978); sourced, not run.
#
# Every outside command goes through a variable so the test can run the real scripts on a scratch set-up without
# touching the host: PSQL, SYSTEMCTL, NFT, UFW_BIN, CADDY, PG_OWNER (owner:group of Postgres' files).
PG=17
ROLE="${ROLE:-primary}"
ETC_SL="${ETC_SL:-/etc/sl-postgres}"
PG_CONF_DIR="${PG_CONF_DIR:-/etc/postgresql/$PG/main}"
CADDY_DIR="${CADDY_DIR:-/etc/caddy}"
SYSTEMD_DIR="${SYSTEMD_DIR:-/etc/systemd/system}"
PSQL="${PSQL:-sudo -u postgres psql}"
SYSTEMCTL="${SYSTEMCTL:-systemctl}"
NFT="${NFT:-nft}"
UFW_BIN="${UFW_BIN:-ufw}"
CADDY="${CADDY:-caddy}"
PG_OWNER="${PG_OWNER:-postgres:postgres}"
CADDY_LOG_DIR="${CADDY_LOG_DIR:-/var/log/caddy}"
FRONT_ENV="${FRONT_ENV:-$ETC_SL/front.env}"
PG_UNIT="postgresql@$PG-main.service"
MARK="# sl-pg-front (v3 #967): managed by infrastructure/postgres-selfhost/front/$(basename "$0")"
NO_UNITS="${NO_UNITS:-0}"

die() { echo "front/$(basename "$0"): $*" >&2; exit 1; }
say() { echo "  $*"; }
q() { $PSQL -X -q -At -v ON_ERROR_STOP=1 -d postgres "$@"; }
# ROLE is a claim; Postgres knows the answer (#983 item 1). A wrong ROLE skipped checks that only the primary ran, so
# it is a hard stop in every mode, dry run included: primary = not in recovery, replica = in recovery.
check_role() {
  local rec; rec=$(q -c 'select pg_is_in_recovery()') || die "cannot ask Postgres whether it is in recovery"
  case "$ROLE:$rec" in
    primary:f|replica:t) say "ROLE=$ROLE matches this Postgres (pg_is_in_recovery = $rec)" ;;
    primary:t) die "ROLE=primary but this Postgres is in recovery: run with ROLE=replica" ;;
    replica:f) die "ROLE=replica but this Postgres is not in recovery (it is the primary): run with ROLE=primary" ;;
    *) die "ROLE must be primary or replica (got '$ROLE', pg_is_in_recovery = '$rec')" ;;
  esac
}
# systemctl, or a printed line when units are skipped (--no-units: the test, or a box without systemd)
sysd() { if [ "$NO_UNITS" = 1 ]; then say "skipped (--no-units): systemctl $*"; else $SYSTEMCTL "$@"; fi; }

read_front_env() {
  [ -r "$FRONT_ENV" ] || die "$FRONT_ENV missing (see the header of $(basename "$0"))"
  # shellcheck disable=SC1090
  . "$FRONT_ENV"
}

# PostgREST's own address and Postgres' port, from the config ../install.sh wrote.
read_postgrest_conf() {
  PGRST_CONF="$ETC_SL/postgrest.conf"
  PGRST_HOST=$(sed -nE 's/^server-host *= *"([^"]+)".*/\1/p' "$PGRST_CONF" 2>/dev/null || true)
  PGRST_PORT=$(sed -nE 's/^server-port *= *([0-9]+).*/\1/p' "$PGRST_CONF" 2>/dev/null || true)
  DB_URI_HOSTPORT=$(sed -nE 's#^db-uri *= *"postgres://authenticator:[^@]*@([^/]+)/.*#\1#p' "$PGRST_CONF" 2>/dev/null || true)
  [ -n "$PGRST_HOST" ] && [ -n "$PGRST_PORT" ] && [ -n "$DB_URI_HOSTPORT" ] || die "$PGRST_CONF: cannot read server-host, server-port and db-uri (run ../install.sh first)"
  PG_PORT="${DB_URI_HOSTPORT##*:}"
}

CHANGED=()
mask() { sed -E 's#(postgres(ql)?://[^:]*:)[^@]*@#\1***@#; s#^(jwt-secret *= *").*"#\1***"#'; }
put_file() {  # put_file <path> <mode> <owner:group> <content>
  local path="$1" mode="$2" own="$3" content="$4"
  if [ -f "$path" ] && [ "$(cat "$path")" = "$content" ]; then say "unchanged  $path"; return 0; fi
  if [ "$MODE" = dry ]; then
    say "would write $path ($mode $own)"
    diff <( [ -f "$path" ] && mask <"$path" ) <(mask <<<"$content") | sed 's/^/      /' | head -40 || true
  else
    [ -f "$path" ] && [ ! -f "$path.pre-front" ] && cp -p "$path" "$path.pre-front"
    install -d "$(dirname "$path")"
    (umask 077; printf '%s\n' "$content" > "$path.tmp")
    chmod "$mode" "$path.tmp"; chown "$own" "$path.tmp" 2>/dev/null || true
    mv "$path.tmp" "$path"; say "wrote      $path"
  fi
  CHANGED+=("$path")
}
restore_file() {  # put back the .pre-front copy, or remove a file these scripts created
  local path="$1"
  if [ -f "$path.pre-front" ]; then mv "$path.pre-front" "$path"; say "restored   $path"
  elif [ -f "$path" ] && grep -q 'v3 #967' "$path"; then rm -f "$path"; say "removed    $path"; fi
}

# Set a role's password without the password ever being on a command line or in a statement the server can log:
# the SCRAM verifier is computed here (conf/scram-verifier.py reads the password on stdin) and sent on psql's
# stdin, in a session that has statement logging off. A verifier is not the password (a log of it would still be
# an offline-guessing target, hence the logging off as well). Usage: set_password <role> <password file>
set_password() {
  local role="$1" file="$2" v
  [[ "$role" =~ ^[a-z_][a-z0-9_]*$ ]] || die "set_password: bad role name $role"
  v=$(python3 -I "$KIT/conf/scram-verifier.py" < "$file") || die "scram-verifier.py failed"
  [[ "$v" =~ ^SCRAM-SHA-256\$4096:[A-Za-z0-9+/=]+\$[A-Za-z0-9+/=]+:[A-Za-z0-9+/=]+$ ]] || die "scram-verifier.py: unexpected output"
  # printf is a bash builtin: the verifier does not appear in the process list either
  # (pg_stat_statements keeps utility statements' text too; the SET is a harmless placeholder when it is not loaded)
  printf "set log_statement = 'none';\nset log_min_duration_statement = -1;\nset log_min_error_statement = panic;\nset pg_stat_statements.track_utility = off;\nalter role %s with password '%s';\n" "$role" "$v" | q >/dev/null
}
