#!/bin/bash
# Steps 2 to 4 of infrastructure/hetzner-down.md, from the laptop, after rent.sh: ship this repo's restore kit and
# three credentials from the recovery bundle to the rescue box, install the database software, and start both
# restores there, detached (they keep running if the laptop sleeps or the ssh drops).
#   BUNDLE=... WORK=... SL_DB_BACKUP_BUCKET=... SL_PG_BACKUP_BUCKET=... bash restore.sh
# The two bucket names are in the private ops repo (security/recovery/hetzner-down-credentials.md), not here.
# The bucket keys in the bundle are read-only: this cannot change or delete a backup.
# Measured 2026-12-09 (v3 #902): install 2 min; Postgres restored and promoted 8 min after its start; Mongo sets
# the pace (runbook step 3).
# PRIOR ART: infrastructure/mongo-selfhost/backup/install-restore-box.sh and postgres-selfhost/backup/restore-drill.sh
# set up and run a restore on a Hetzner box from keys already on Hetzner boxes; box/*.sh reuse their steps.
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
. "$HERE/lib.sh"
: "${SL_DB_BACKUP_BUCKET:?the Mongo backup bucket (ops repo: security/recovery/hetzner-down-credentials.md)}"
: "${SL_PG_BACKUP_BUCKET:?the Postgres backup bucket (same file)}"
ENDPOINT=${SCW_S3_ENDPOINT:-s3.nl-ams.scw.cloud}; REGION=${SCW_S3_REGION:-nl-ams}
REF=${REF:-HEAD}   # the commit whose kit goes to the box; GitHub and this laptop both hold the repo when Hetzner is gone

# 1. the kit: the two self-host directories (installers, archive-tee.py, oplog-replay.mjs, ...) and this one
ROOT=$(git -C "$HERE" rev-parse --show-toplevel)   # git archive reads its paths from where it runs
git -C "$ROOT" archive "$REF" infrastructure/mongo-selfhost infrastructure/postgres-selfhost infrastructure/hetzner-down \
  | sshbox 'mkdir -p /opt/sl-src /root/hetzner-down && tar -x -C /opt/sl-src'
stamp "restore: kit shipped ($(git -C "$ROOT" rev-parse --short "$REF"))"

# 2. three credentials, by pipe: the two read-only bucket keys and the Postgres backup passphrase
printf 'S3_ENDPOINT=https://%s\nS3_BUCKET=%s\nAWS_DEFAULT_REGION=%s\nAWS_ACCESS_KEY_ID=%s\nAWS_SECRET_ACCESS_KEY=%s\n' \
  "$ENDPOINT" "$SL_DB_BACKUP_BUCKET" "$REGION" "$(bget SL_DB_BACKUPS_READ_ACCESS_KEY)" "$(bget SL_DB_BACKUPS_READ_SECRET_KEY)" \
  | sshbox 'umask 077; mkdir -p /etc/sl-mongo; cat > /etc/sl-mongo/s3.env'
printf 'S3_BUCKET=%s\nS3_ENDPOINT=%s\nS3_REGION=%s\nS3_KEY=%s\nS3_KEY_SECRET=%s\n' \
  "$SL_PG_BACKUP_BUCKET" "$ENDPOINT" "$REGION" "$(bget SL_PG_BACKUPS_READ_ACCESS_KEY)" "$(bget SL_PG_BACKUPS_READ_SECRET_KEY)" \
  | sshbox 'umask 077; mkdir -p /etc/sl-postgres; cat > /etc/sl-postgres/s3.env'
bget SL_PG_BACKUPS_CIPHER | sshbox 'umask 077; cat > /etc/sl-postgres/backup.cipher'
stamp "restore: credentials on the box"

# 3. install (about 2 min), then both restores at once, each in its own session with its output in a file
sshbox 'bash /opt/sl-src/infrastructure/hetzner-down/box/install.sh'
stamp "restore: install done"
for s in pg-restore mongo-restore; do
  # one plain command per ssh: a backgrounded `a && b &` list would hold the ssh open until b ends
  sshbox "nohup setsid bash /opt/sl-src/infrastructure/hetzner-down/box/$s.sh > /root/hetzner-down/$s.out 2>&1 < /dev/null &"
done
stamp "restore: both restores started on the box"
cat <<EOF
Watch (each prints one line per step; a .done file holds the exit code, 0 = restored and checked):
  . $HERE/lib.sh; sshbox 'cat /root/hetzner-down/timings.log; grep . /root/hetzner-down/*.done'
Results: /root/hetzner-down/pg-checks.txt and /root/hetzner-down/mongo-check.json on the box.
Then runbook step 5 (the site), or teardown.sh.
EOF
