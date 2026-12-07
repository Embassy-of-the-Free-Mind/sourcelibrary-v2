#!/bin/bash
# Make THIS box a streaming replica of the primary (v3 #632), as root. Also the way back after a failover:
# run it on the old primary once the new one is up, and it follows the new one.
# PRIOR ART: backup/restore-drill.sh `full` (the same pgBackRest restore, to a time instead of a standby).
#
#   make-replica.sh <primary-private-address> [slot]     # slot defaults to this box's name (sl-pg-2 -> sl_pg_2)
#
# Needs: install.sh run with ROLE=replica (or the box was a primary), backup/setup-repo.sh (the bucket),
# replica/setup-peer.sh on both boxes. A --delta restore keeps every local file whose checksum matches the
# backup, so on a box that already holds a copy (the drill, or an old primary) it downloads only what changed.
# Then WAL: from the bucket until it catches up (restore_command), then streamed from the primary.
set -euo pipefail
PRIMARY="${1:?primary private address}"; SLOT="${2:-$(hostname -s | tr -c 'a-z0-9\n' '_')}"
PG=17; DATA=/var/lib/postgresql/$PG/main
psqlc() { sudo -u postgres psql -X -At -d postgres "$@"; }
[ -f /etc/sl-postgres/is-primary ] && { echo "/etc/sl-postgres/is-primary exists: this box thinks it is the primary; remove the file if it is not" >&2; exit 2; }
# The WAL profile is the same file on both roles, and a standby refuses to replay (recovery pauses) when its
# max_wal_senders and the like are below the primary's: sl-pg-1 still held the stage-1 copy (max_wal_senders 4,
# no slot cap) on the way back, 2026-11-22. Install the kit's copy every time.
install -m 644 -o postgres -g postgres "$(cd "$(dirname "$0")/.." && pwd)/conf/20-steady.conf" "/etc/postgresql/$PG/main/conf.d/20-steady.conf"
t0=$(date +%s)
systemctl stop "postgresql@$PG-main"
mkdir -p "$DATA" && chown postgres:postgres "$DATA" && chmod 700 "$DATA"
sudo -u postgres pgbackrest --stanza=sl --delta --type=standby --target-timeline=latest --process-max=16 \
  --recovery-option="primary_conninfo=host=$PRIMARY port=5432 user=replicator sslmode=require application_name=$(hostname -s)" \
  --recovery-option="primary_slot_name=$SLOT" restore
t1=$(date +%s)
systemctl start "postgresql@$PG-main"
for _ in $(seq 1 720); do
  [ "$(psqlc -c "select status from pg_stat_wal_receiver" 2>/dev/null)" = streaming ] && break; sleep 5; done
t2=$(date +%s)
echo "replica: restore $(( t1 - t0 )) s, start to streaming $(( t2 - t1 )) s; receiver: $(psqlc -c 'select status from pg_stat_wal_receiver')"
