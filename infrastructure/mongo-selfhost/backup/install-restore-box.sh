#!/bin/bash
# Set up a box that is NOT a replica-set member to run the restore test (#346; README "Restore test"), on the box
# itself, as root. Since 2026-11-22 that box is sl-web-4: with the search indexes built, sl-db-1 has no room for a
# second copy of the database beside its own. Re-running is safe (it reinstalls the scripts and the timer).
# PRIOR ART: install-member.sh — builds a member (mongod as a service, keyfile, mongot, PBM, the set's passwords).
# This box needs none of that: only the binaries the test runs by hand on a loopback port, the bucket key and the
# alarm topic. No password of the live set is put on it.
#
# Before running, put on the box (copied from sl-db-1, streamed over ssh, never printed):
#   /etc/sl-mongo/s3.env          the backup bucket's key (scoped to that bucket)
#   /etc/sl-mongo/ntfy.env        the alarm topic and its token
#   /var/tmp/sl-mongo-selfhost.tgz   this directory (infrastructure/mongo-selfhost), tarred
#   /var/tmp/ntfy.sh                 scripts/lib/ntfy.sh
#   /var/tmp/aws-cli.tgz             /usr/local/aws-cli from a member (optional; else install the AWS CLI yourself)
set -euo pipefail
V=9.0.7          # the version the members run: a dump restores into the same major version
TOOLS=100.20.1   # mongorestore as on the members
for f in /etc/sl-mongo/s3.env /etc/sl-mongo/ntfy.env /var/tmp/sl-mongo-selfhost.tgz /var/tmp/ntfy.sh; do
  [ -s "$f" ] || { echo "missing $f" >&2; exit 1; }; done
chmod 750 /etc/sl-mongo; chmod 600 /etc/sl-mongo/*.env

# 1. packages: the server binary, shell, tools, node (oplog-replay.mjs), held at the members' versions
export DEBIAN_FRONTEND=noninteractive
curl -fsSL https://pgp.mongodb.com/server-9.asc | gpg --batch --yes -o /usr/share/keyrings/mongodb-server-9.gpg --dearmor
echo "deb [ arch=amd64,arm64 signed-by=/usr/share/keyrings/mongodb-server-9.gpg ] https://repo.mongodb.org/apt/ubuntu noble/mongodb-org/9.0 multiverse" > /etc/apt/sources.list.d/mongodb-org-9.0.list
[ -s /usr/share/keyrings/nodesource.gpg ] || curl -fsSL https://deb.nodesource.com/gpgkey/nodesource-repo.gpg.key | gpg --batch --yes -o /usr/share/keyrings/nodesource.gpg --dearmor
printf 'Types: deb\nURIs: https://deb.nodesource.com/node_22.x\nSuites: nodistro\nComponents: main\nArchitectures: arm64\nSigned-By: /usr/share/keyrings/nodesource.gpg\n' > /etc/apt/sources.list.d/nodesource.sources
apt-get update -q
apt-get install -y -q mongodb-org-server=$V mongodb-mongosh mongodb-database-tools=$TOOLS nodejs zstd jq python3
apt-mark hold mongodb-org-server mongodb-database-tools >/dev/null
# the packaged mongod service never runs here: the test starts its own scratch mongod on 127.0.0.1:27217
systemctl disable --now mongod 2>/dev/null || true; systemctl mask mongod >/dev/null
if [ -s /var/tmp/aws-cli.tgz ] && [ ! -x /usr/local/bin/aws ]; then
  tar -xzf /var/tmp/aws-cli.tgz -C /usr/local; ln -sf /usr/local/aws-cli/v2/current/bin/aws /usr/local/bin/aws
fi
command -v aws >/dev/null || { echo "no aws CLI: copy /usr/local/aws-cli from a member to /var/tmp/aws-cli.tgz" >&2; exit 1; }

# 2. the scripts, and the driver oplog-replay.mjs loads (/opt/sl-follower, as on the members; no follower runs here)
SRC=/opt/sl-mongo/src; rm -rf "$SRC"; mkdir -p "$SRC"; tar -xzf /var/tmp/sl-mongo-selfhost.tgz -C "$SRC"
rm -rf /opt/sl-mongo/backup; cp -r "$SRC/backup" /opt/sl-mongo/backup; chmod 755 /opt/sl-mongo/backup/*.sh
install -m 755 /var/tmp/ntfy.sh /opt/sl-mongo/ntfy.sh
mkdir -p /opt/sl-follower; install -m 644 "$SRC/follower/package.json" /opt/sl-follower/package.json
(cd /opt/sl-follower && npm install --omit=dev --no-audit --no-fund -q >/dev/null)

# 3. the timers: restore test (Wed+Sun 03:30 UTC, as it ran on sl-db-1) and the quarterly point-in-time drill (v3 #942)
install -m 644 "$SRC/systemd/sl-restore-test.service" "$SRC/systemd/sl-restore-test.timer" \
  "$SRC/systemd/sl-pitr-drill.service" "$SRC/systemd/sl-pitr-drill.timer" /etc/systemd/system/
systemctl daemon-reload; systemctl enable --now sl-restore-test.timer sl-pitr-drill.timer >/dev/null
echo "restore box ready: $(mongod --version | head -1), $(mongorestore --version | head -1), node $(node --version)"
systemctl list-timers sl-restore-test.timer sl-pitr-drill.timer --no-pager | head -3
