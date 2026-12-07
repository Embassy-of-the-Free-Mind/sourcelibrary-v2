#!/bin/bash
# Install self-hosted Postgres 17 + pgvector + pgBackRest + PostgREST on an Ubuntu 24.04 box (v3 #632, stage 0),
# on the box itself, as root. Postgres and PostgREST listen on 127.0.0.1 only.
# PRIOR ART: infrastructure/mongo-selfhost/install-member.sh — same shape (one script, on the box, no
# addresses or secrets in the repo), but for mongod; nothing in the repo installs Postgres.
#
#   bash install.sh                 # the primary: packages, cluster (bulk-load profile), config, roles
#   ROLE=replica bash install.sh    # the replica: packages and config only; its data comes from
#                                   # replica/make-replica.sh (a pgBackRest restore of the primary)
#   bash install.sh --units [name]  # either box: the systemd units only, then daemon-reload; restarts nothing
# Afterwards on the primary: restore/restore-from-restic.sh (run on a box that holds the restic credentials).
set -euo pipefail
ROLE="${ROLE:-primary}"
PG=17
PGRST_V=v16.6
# The pgvector Supabase runs (extversion of `vector`, read 2026-11-21). Built from the tag, not taken from
# PGDG (which ships the newest), with OPTFLAGS="" so the library holds no -march=native code: the primary
# and the replica are different x86 CPU models, and the replica runs the primary's index pages.
PGVECTOR_V=0.8.0
ARCH=$(uname -m)   # aarch64 (cax) or x86_64
case "$ARCH" in
  aarch64) PGRST_SHA=bceeb740e954da0163d9f05fee4355b24af45522ecf9099aacb396400ea8852d; PGRST_ARCH=aarch64 ;;
  x86_64)  PGRST_SHA=335ea29f00145705fb569b1268b9c8e53d062f8f6f9188192e92ea3781d2dca1; PGRST_ARCH=x86-64 ;;
  *) echo "unsupported arch $ARCH" >&2; exit 1 ;;
esac
HERE="$(cd "$(dirname "$0")" && pwd)"

# bash install.sh --units [<name> ...] : only this kit's systemd units (the files steps 2 and 4 install), then
# daemon-reload. No package, no config, no restart of anything, not even of PostgREST: a changed unit's dependencies
# and Restart= hold from the reload on (v3 #1179). The rest of this script restarts Postgres, so a unit change goes in
# this way. Names (postgrest, postgresql-oom, sl-pg-alarms, ...) install only those; none installs all. Each file
# says whether it changed, so a box that drifted from the kit is seen before it is overwritten.
if [ "${1:-}" = --units ]; then
  shift
  all=(postgresql-oom postgrest sl-pg-alarms sl-pg-backup sl-pg-verify sl-pg-ship-logs)
  [ $# -gt 0 ] && all=("$@")
  put_unit() { # put_unit <kit file> <target>
    if cmp -s "$1" "$2"; then echo "  unchanged  $2"; else install -D -m 644 "$1" "$2"; echo "  installed  $2"; fi; }
  for u in "${all[@]}"; do
    case "$u" in
      postgresql-oom) put_unit "$HERE/systemd/postgresql-oom.conf" /etc/systemd/system/postgresql@.service.d/10-sl-oom.conf ;;
      postgrest) put_unit "$HERE/systemd/postgrest.service" /etc/systemd/system/postgrest.service ;;
      sl-pg-alarms|sl-pg-backup|sl-pg-verify|sl-pg-ship-logs)
        put_unit "$HERE/systemd/$u.service" "/etc/systemd/system/$u.service"; put_unit "$HERE/systemd/$u.timer" "/etc/systemd/system/$u.timer" ;;
      *) echo "--units: no unit '$u' in this kit (postgresql-oom postgrest sl-pg-alarms sl-pg-backup sl-pg-verify sl-pg-ship-logs)" >&2; exit 2 ;;
    esac
  done
  systemctl daemon-reload
  echo "systemd reloaded; nothing restarted. postgrest: $(systemctl is-enabled postgrest 2>&1), $(systemctl is-active postgrest 2>&1); $(systemctl show -p Wants -p Requires -p Restart postgrest | tr '\n' ' ')"
  exit 0
fi

# 1. PGDG apt repo (Ubuntu ships PG 16; Supabase runs 17.6, and pg_dump/psql must be >= the server).
apt-get update -q
apt-get install -y -q postgresql-common ca-certificates curl
/usr/share/postgresql-common/pgdg/apt.postgresql.org.sh -y
# never let apt start a default cluster on 0.0.0.0 or restart the database by itself
mkdir -p /etc/postgresql-common/createcluster.d
echo "create_main_cluster = false" > /etc/postgresql-common/createcluster.d/00-sl-no-main.conf
apt-get install -y -q "postgresql-$PG" "postgresql-server-dev-$PG" "postgresql-$PG-cron" pgbackrest zstd \
  build-essential git
[ -d /etc/needrestart/conf.d ] && echo '$nrconf{override_rc}{qr(^postgresql)} = 0;' > /etc/needrestart/conf.d/sl-postgres.conf
have_v=$(sed -nE "s/^default_version = '(.*)'/\1/p" "/usr/share/postgresql/$PG/extension/vector.control" 2>/dev/null || true)
if [ "$have_v" != "$PGVECTOR_V" ]; then
  T=$(mktemp -d)
  git -c advice.detachedHead=false clone -q --depth 1 --branch "v$PGVECTOR_V" https://github.com/pgvector/pgvector.git "$T/pgvector"
  make -s -C "$T/pgvector" OPTFLAGS="" PG_CONFIG="/usr/lib/postgresql/$PG/bin/pg_config" >/dev/null
  make -s -C "$T/pgvector" OPTFLAGS="" PG_CONFIG="/usr/lib/postgresql/$PG/bin/pg_config" install >/dev/null
  rm -rf "$T"
fi

# 2. The cluster: data under /var/lib/postgresql/$PG/main. Text sorts as Supabase's database does: ICU `en-US`,
#    LC_COLLATE/LC_CTYPE `en_US.UTF-8` (v3 #991: a `C.UTF-8` or a libc `en_US.UTF-8` database orders 86-99.9% of
#    a title list differently). initdb gives template1 and `postgres` that locale; live-copy/fresh-schema.sh
#    creates its database from template0 with the same values, whatever the cluster's default.
apt-get install -y -q locales
grep -qix 'en_US.utf8' <(locale -a) || locale-gen en_US.UTF-8
if [ ! -d "/var/lib/postgresql/$PG/main/base" ]; then
  pg_createcluster "$PG" main --start-conf=auto -- --data-checksums --encoding=UTF8 \
    --locale=en_US.UTF-8 --locale-provider=icu --icu-locale=en-US
fi
CONF=/etc/postgresql/$PG/main/conf.d
install -m 644 -o postgres -g postgres "$HERE/conf/10-tuning.conf" "$CONF/10-tuning.conf"
# lock waits and big temp files in the log (v3 #1000); read on a reload, no restart
install -m 644 -o postgres -g postgres "$HERE/conf/40-logging.conf" "$CONF/40-logging.conf"
# Memory by the box's RAM (10-tuning.conf is written for 32 GB): a quarter for shared_buffers, three
# quarters as the planner's cache estimate. Later files in conf.d win.
MEM_GB=$(awk '/MemTotal/{printf "%d", $2/1048576}' /proc/meminfo)
{ echo "# written by install.sh for a box with ${MEM_GB} GB RAM"
  echo "shared_buffers = $(( MEM_GB / 4 ))GB"
  echo "effective_cache_size = $(( MEM_GB * 3 / 4 ))GB"
  echo "max_parallel_maintenance_workers = $(( $(nproc) - 1 ))"; } > "$CONF/15-memory.conf"
# Listen on the private network too when the box is on one: replication only (pg_hba.conf allows nothing
# else from it). The address is read on the box, never written into the repo.
PRIV=$(ip -4 -o addr show | awk '$2!="lo" && $4 ~ /^10\./ {sub("/.*","",$4); print $4; exit}')
echo "listen_addresses = '127.0.0.1${PRIV:+,$PRIV}'" > "$CONF/16-listen.conf"
chown postgres:postgres "$CONF/15-memory.conf" "$CONF/16-listen.conf"
if [ "$ROLE" = primary ]; then
  # the bulk-load profile is on until restore/post-data.sh switches to the steady profile
  if [ ! -f "$CONF/20-steady.conf" ]; then
    install -m 644 -o postgres -g postgres "$HERE/conf/20-load.conf" "$CONF/20-load.conf"
    # The page-vector HNSW (37 GB on Supabase) builds fast only while its graph fits maintenance_work_mem
    # (the 32 GB rehearsal could not: #632). During the load, give it all but 16 GB, and shrink the
    # buffer cache, which an index build does not need.
    { echo "# load only; removed with 20-load.conf"
      echo "shared_buffers = 4GB"
      echo "maintenance_work_mem = $(( MEM_GB - 16 ))GB"; } > "$CONF/21-load-memory.conf"
    chown postgres:postgres "$CONF/21-load-memory.conf"
  fi
else
  install -m 644 -o postgres -g postgres "$HERE/conf/20-steady.conf" "$CONF/20-steady.conf"
fi
mkdir -p /etc/pgbackrest
install -m 640 -o postgres -g postgres "$HERE/conf/pgbackrest.conf" /etc/pgbackrest/pgbackrest.conf
# the package's sample /etc/pgbackrest.conf is read only when /etc/pgbackrest/pgbackrest.conf is absent
# one killed process must not end the whole database (systemd/postgresql-oom.conf says why)
install -D -m 644 "$HERE/systemd/postgresql-oom.conf" /etc/systemd/system/postgresql@.service.d/10-sl-oom.conf
systemctl daemon-reload
systemctl enable --now "postgresql@$PG-main"
systemctl restart "postgresql@$PG-main"
# A replica's own cluster is an empty placeholder until make-replica.sh or restore-drill.sh replaces the data
# directory. The steady profile's archive_command would push the placeholder's WAL to the production repo
# (pgBackRest refuses it on the system-id, sl-pg-2 2026-11-22, but it should not try): archive_mode off in
# postgresql.auto.conf, which lives in the data directory, so the restore takes it away with the placeholder.
if [ "$ROLE" != primary ] && [ "$(sudo -u postgres psql -X -At -d postgres -c "select to_regclass('public.page_translations') is null")" = t ]; then
  sudo -u postgres psql -X -q -d postgres -c "alter system set archive_mode = off"
  systemctl restart "postgresql@$PG-main"
fi
# The parallel HNSW build keeps its graph in dynamic shared memory (/dev/shm), which Ubuntu sizes at half
# the RAM: too small for the page-vector graph on a 64 GB box. tmpfs only uses what is written to it.
mount -o remount,size="$(( MEM_GB - 8 ))G" /dev/shm
# A database that sorts text otherwise than Supabase's (a cluster made before #991, or a restore into one) is
# said here, loudly; it is not changed (that takes a new database and a new copy: live-copy/README.md).
loc=$(sudo -u postgres psql -X -At -d template1 -c "select datlocprovider::text||'|'||coalesce(datlocale,'')||'|'||datcollate from pg_database where datname='postgres'" 2>/dev/null || true)
[ "$loc" = "i|en-US|en_US.UTF-8" ] || echo "WARNING: database postgres has locale '$loc', not ICU en-US / en_US.UTF-8: its text sorts otherwise than Supabase's (v3 #991)" >&2

# 3. The roles a Supabase dump owns objects as or grants to. NOLOGIN stubs: the dump's OWNER/GRANT lines
#    then apply; nobody logs in as them. authenticator is PostgREST's login role (password set below).
#    A replica gets every role from the primary's data, so it skips this and the password below.
[ "$ROLE" = primary ] && sudo -u postgres psql -X -v ON_ERROR_STOP=1 -f "$HERE/conf/roles.sql"

# 4. PostgREST, as a static binary checked against the release's sha256.
if [ ! -x /usr/local/bin/postgrest ]; then
  T=$(mktemp -d); trap 'rm -rf "$T"' EXIT
  curl -fsSL -o "$T/pgrst.tar.xz" "https://github.com/PostgREST/postgrest/releases/download/$PGRST_V/postgrest-$PGRST_V-linux-static-$PGRST_ARCH.tar.xz"
  echo "$PGRST_SHA  $T/pgrst.tar.xz" | sha256sum -c --quiet
  tar -xJf "$T/pgrst.tar.xz" -C /usr/local/bin postgrest
fi
mkdir -p /etc/sl-postgres && chown root:postgres /etc/sl-postgres && chmod 750 /etc/sl-postgres
if [ "$ROLE" = primary ]; then
  [ -s /etc/sl-postgres/authenticator.pw ] || (umask 077; openssl rand -hex 24 > /etc/sl-postgres/authenticator.pw)
  [ -s /etc/sl-postgres/jwt.secret ] || (umask 077; openssl rand -hex 32 > /etc/sl-postgres/jwt.secret)
  # The password never goes on a command line or into a statement the server could log (#978 finding 3): a SCRAM
  # verifier is computed here and sent on stdin by the printf builtin, with statement logging off for the session.
  v=$(python3 -I "$HERE/conf/scram-verifier.py" < /etc/sl-postgres/authenticator.pw)
  printf "set log_statement = 'none';\nset log_min_duration_statement = -1;\nset log_min_error_statement = panic;\nset pg_stat_statements.track_utility = off;\nalter role authenticator with login password '%s';\n" "$v" | \
    sudo -u postgres psql -X -q -v ON_ERROR_STOP=1 >/dev/null
  unset v
else
  # the replica serves the primary's roles, so PostgREST there needs the primary's two files (replica/README)
  for f in authenticator.pw jwt.secret; do
    [ -s "/etc/sl-postgres/$f" ] || { echo "copy /etc/sl-postgres/$f from the primary first" >&2; exit 1; }
  done
fi
umask 077
# Once front/install.sh has written this file (limits, caller check, no anon role: v3 #967), it owns it; a re-run
# of this script must not put the open stage-0 config back.
if grep -q 'v3 #967' /etc/sl-postgres/postgrest.conf 2>/dev/null; then
  echo "postgrest.conf is front/install.sh's (v3 #967): left as it is"
else
cat > /etc/sl-postgres/postgrest.conf <<EOF
db-uri = "postgres://authenticator:$(cat /etc/sl-postgres/authenticator.pw)@127.0.0.1:5432/postgres"
db-schemas = "public,graphql_public"
db-anon-role = "anon"
db-pool = 20
db-extra-search-path = "public,extensions"
jwt-secret = "$(cat /etc/sl-postgres/jwt.secret)"
server-host = "127.0.0.1"
server-port = 3010
EOF
fi
chown root:postgres /etc/sl-postgres/postgrest.conf; chmod 640 /etc/sl-postgres/postgrest.conf
install -m 644 "$HERE/systemd/postgrest.service" /etc/systemd/system/postgrest.service
# The AWS CLI, for logs/ship-logs.sh (v3 #1000): the official zip, checked against the AWS CLI team's signing key
# (conf/aws-cli-team.asc, fingerprint below, from https://docs.aws.amazon.com/cli/latest/userguide/getting-started-install.html).
# pgBackRest has its own S3 client and needs none of this.
if ! command -v aws >/dev/null; then
  AWS_FPR=FB5DB77FD5C118B80511ADA8A6310ACC4672475C
  T=$(mktemp -d)
  curl -fsSL -o "$T/aws.zip" "https://awscli.amazonaws.com/awscli-exe-linux-$ARCH.zip"
  curl -fsSL -o "$T/aws.zip.sig" "https://awscli.amazonaws.com/awscli-exe-linux-$ARCH.zip.sig"
  export GNUPGHOME="$T/gpg"; mkdir -m 700 "$GNUPGHOME"
  gpg -q --import "$HERE/conf/aws-cli-team.asc"
  gpg -q --with-colons --fingerprint | grep -q "^fpr:::::::::$AWS_FPR:" || { echo "AWS CLI key fingerprint mismatch" >&2; exit 1; }
  gpg -q --status-fd 1 --verify "$T/aws.zip.sig" "$T/aws.zip" 2>/dev/null | grep -q "VALIDSIG $AWS_FPR" || { echo "AWS CLI zip: bad signature" >&2; exit 1; }
  unset GNUPGHOME
  NEEDRESTART_MODE=l apt-get install -y -q unzip
  unzip -q "$T/aws.zip" -d "$T" && "$T/aws/install" -i /usr/local/aws-cli -b /usr/local/bin
  rm -rf "$T"
fi
# alarms, backups, verify drill, log copy: installed here, ENABLED by hand once the box holds data (README, stage 1)
for u in sl-pg-alarms sl-pg-backup sl-pg-verify sl-pg-ship-logs; do
  install -m 644 "$HERE/systemd/$u.service" "$HERE/systemd/$u.timer" /etc/systemd/system/
done
systemctl daemon-reload
echo "installed: $(psql --version), $(/usr/local/bin/postgrest --version 2>&1 | head -1), $(pgbackrest version)"
