#!/bin/bash
# Step 2 of infrastructure/hetzner-down.md, on the rescue box, as root: the data volume, MongoDB, Postgres.
# restore.sh runs it. Re-running is safe. Everything listens on 127.0.0.1 only. Measured: 2 min.
# PRIOR ART: mongo-selfhost/backup/install-restore-box.sh (same packages and versions; it also needs an alarm topic
# and installs timers, and its nodesource line is arm64 only) and postgres-selfhost/install.sh, which this calls.
set -euo pipefail
export DEBIAN_FRONTEND=noninteractive NEEDRESTART_MODE=l
SRC=/opt/sl-src/infrastructure; OUT=/root/hetzner-down; mkdir -p "$OUT"
stamp() { echo "$(date -u +%FT%TZ) $*" | tee -a "$OUT/timings.log"; }
stamp "install: start"

# 1. the big volume holds both databases: Mongo under /data/mongo, Postgres under /var/lib/postgresql
if ! mountpoint -q /data; then
  DISK=$(lsblk -dn -b -o NAME,SIZE | awk '$2 > 500e9 {print $1; exit}')
  [ -n "$DISK" ] || { echo "no data disk over 500 GB" >&2; exit 1; }
  # only a disk with no filesystem is formatted (-F: no question on a whole disk, and ssh has no terminal to answer)
  blkid "/dev/$DISK" >/dev/null 2>&1 || mkfs.ext4 -q -F "/dev/$DISK"
  mkdir -p /data; mount -o noatime "/dev/$DISK" /data
fi
mkdir -p /data/postgresql /var/lib/postgresql /data/mongo
mountpoint -q /var/lib/postgresql || mount --bind /data/postgresql /var/lib/postgresql

# 2. MongoDB at the members' versions (a dump restores into the same major version), node for oplog-replay.mjs
V=9.0.7; TOOLS=100.20.1
apt-get update -q >/dev/null
apt-get install -y -q gnupg curl ca-certificates >/dev/null
# the key is server-9.asc: server-9.0.asc is a 404
curl -fsSL https://pgp.mongodb.com/server-9.asc | gpg --batch --yes -o /usr/share/keyrings/mongodb-server-9.gpg --dearmor
echo "deb [ arch=amd64,arm64 signed-by=/usr/share/keyrings/mongodb-server-9.gpg ] https://repo.mongodb.org/apt/ubuntu noble/mongodb-org/9.0 multiverse" > /etc/apt/sources.list.d/mongodb-org-9.0.list
curl -fsSL https://deb.nodesource.com/gpgkey/nodesource-repo.gpg.key | gpg --batch --yes -o /usr/share/keyrings/nodesource.gpg --dearmor
printf 'Types: deb\nURIs: https://deb.nodesource.com/node_22.x\nSuites: nodistro\nComponents: main\nArchitectures: %s\nSigned-By: /usr/share/keyrings/nodesource.gpg\n' "$(dpkg --print-architecture)" > /etc/apt/sources.list.d/nodesource.sources
apt-get update -q >/dev/null
apt-get install -y -q "mongodb-org-server=$V" mongodb-mongosh "mongodb-database-tools=$TOOLS" nodejs zstd jq python3 >/dev/null
# the packaged service never runs: mongo-restore.sh starts its own mongod on 127.0.0.1
systemctl disable --now mongod 2>/dev/null || true; systemctl mask mongod >/dev/null 2>&1 || true
mkdir -p /opt/sl-follower; install -m 644 "$SRC/mongo-selfhost/follower/package.json" /opt/sl-follower/package.json
(cd /opt/sl-follower && npm install --omit=dev --no-audit --no-fund -q >/dev/null 2>&1)
stamp "install: mongo done ($(mongod --version | head -1), $(mongorestore --version | head -1), node $(node --version))"

# 3. Postgres 17, pgvector, pg_cron, pgBackRest, PostgREST and the AWS CLI, by the repo's installer. ROLE=replica:
#    packages and config, and an empty placeholder cluster with archive_mode off; the data comes from the restore.
#    It wants PostgREST's two secret files to exist. NEW ones are made here: production's are at Hetzner only and
#    are not needed (runbook step 4: mint new keys on the box with front/keys.py).
mkdir -p /etc/sl-postgres; chmod 750 /etc/sl-postgres
[ -s /etc/sl-postgres/authenticator.pw ] || (umask 077; openssl rand -hex 24 > /etc/sl-postgres/authenticator.pw)
[ -s /etc/sl-postgres/jwt.secret ] || (umask 077; openssl rand -hex 32 > /etc/sl-postgres/jwt.secret)
ROLE=replica bash "$SRC/postgres-selfhost/install.sh" > "$OUT/pg-install.log" 2>&1 || { tail -20 "$OUT/pg-install.log" >&2; exit 1; }
chown postgres:postgres /var/lib/postgresql
stamp "install: postgres done ($(tail -1 "$OUT/pg-install.log"))"
