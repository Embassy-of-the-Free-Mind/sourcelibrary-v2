#!/bin/bash
# Point pgBackRest at the backup bucket (v3 #632, stage 1), on a Postgres box, as root.
# PRIOR ART: infrastructure/mongo-selfhost/backup/pbm-setup.sh — the same step for PBM (key file under /etc,
# never in argv); conf/pgbackrest.conf here holds everything that is not a secret.
#
#   setup-repo.sh            # writes /etc/pgbackrest/conf.d/repo1-secrets.conf from the two files below
#   setup-repo.sh --stanza   # and creates the stanza (primary only, once, after the restore)
#
# Needs, both mode 600 root, on the box (README, "Backups"):
#   /etc/sl-postgres/s3.env          S3_BUCKET, S3_ENDPOINT, S3_REGION, S3_KEY, S3_KEY_SECRET
#   /etc/sl-postgres/backup.cipher   the repository passphrase; the same on every box and on main
#                                    (a copy off the Postgres boxes: without it no backup can be read)
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
for f in /etc/sl-postgres/s3.env /etc/sl-postgres/backup.cipher; do
  [ -s "$f" ] || { echo "missing $f" >&2; exit 1; }
done
# shellcheck disable=SC1091
. /etc/sl-postgres/s3.env
mkdir -p /etc/pgbackrest/conf.d /var/spool/pgbackrest /var/log/pgbackrest
chown postgres:postgres /var/spool/pgbackrest /var/log/pgbackrest
install -m 640 -o postgres -g postgres "$HERE/../conf/pgbackrest.conf" /etc/pgbackrest/pgbackrest.conf
( umask 077
  { echo "# written by backup/setup-repo.sh from /etc/sl-postgres; never copy this file into the repo"
    echo "[global]"
    echo "repo1-s3-bucket=$S3_BUCKET"
    echo "repo1-s3-endpoint=$S3_ENDPOINT"
    echo "repo1-s3-region=$S3_REGION"
    echo "repo1-s3-key=$S3_KEY"
    echo "repo1-s3-key-secret=$S3_KEY_SECRET"
    echo "repo1-cipher-pass=$(cat /etc/sl-postgres/backup.cipher)"; } > /etc/pgbackrest/conf.d/repo1-secrets.conf )
chown postgres:postgres /etc/pgbackrest/conf.d/repo1-secrets.conf
chmod 600 /etc/pgbackrest/conf.d/repo1-secrets.conf
if [ "${1:-}" = --stanza ]; then
  sudo -u postgres pgbackrest --stanza=sl stanza-create
  sudo -u postgres pgbackrest --stanza=sl check
fi
echo "repo1: s3 bucket set, cipher set ($(sudo -u postgres pgbackrest version))"
