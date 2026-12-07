#!/bin/bash
# Let the two Postgres boxes replicate to each other over the private network (v3 #632), as root, on EACH box.
# PRIOR ART: infrastructure/mongo-selfhost/install-member.sh (joins a mongod to the set); nothing in the repo
# sets up Postgres streaming replication.
#
#   setup-peer.sh <peer-private-address> <peer-name>
#
# - pg_hba.conf: the peer may open a REPLICATION connection as `replicator`, over TLS, with a password; and
#   nothing else. (pg_hba.conf lives in /etc, outside the data directory, so each box needs its own line.)
# - ~postgres/.pgpass: the replicator password, for this box's own primary_conninfo when it is the replica.
# - On the primary only: the `replicator` role (it replicates to the replica with the data) and a physical
#   slot named after the peer, so the primary keeps the WAL the replica has not received yet, capped by
#   max_slot_wal_keep_size in conf/20-steady.conf so a dead replica cannot fill the disk.
# The address is given on the command line here and written only into files on the box.
# The password: /etc/sl-postgres/replicator.pw (600), the same on both boxes; created on the primary if absent.
set -euo pipefail
PEER="${1:?peer private address}"; NAME="${2:?peer name, e.g. sl-pg-2}"
PG=17; HBA=/etc/postgresql/$PG/main/pg_hba.conf
SLOT=$(echo "$NAME" | tr -c 'a-z0-9\n' '_')
psqlc() { sudo -u postgres psql -X -At -v ON_ERROR_STOP=1 -d postgres "$@"; }
[ -s /etc/sl-postgres/replicator.pw ] || (umask 077; openssl rand -hex 24 > /etc/sl-postgres/replicator.pw)
chmod 600 /etc/sl-postgres/replicator.pw
line="hostssl replication replicator $PEER/32 scram-sha-256   # $NAME (replica/setup-peer.sh, v3 #632)"
grep -q "# $NAME (replica/setup-peer.sh" "$HBA" && sed -i "/# $NAME (replica\/setup-peer.sh/d" "$HBA"
echo "$line" >> "$HBA"
# .pgpass: any host on the replication pseudo-database, as replicator
( umask 077; echo "*:5432:replication:replicator:$(cat /etc/sl-postgres/replicator.pw)" > /var/lib/postgresql/.pgpass )
chown postgres:postgres /var/lib/postgresql/.pgpass; chmod 600 /var/lib/postgresql/.pgpass
# An old primary on the way back after a failover is stopped, and must stay stopped (started, it would write
# on its old timeline): write the files, skip the reload and the role/slot part, and let make-replica.sh start it.
if ! systemctl is-active -q "postgresql@$PG-main"; then
  rm -f /etc/sl-postgres/expect-replica
  echo "Postgres is not running: hba line for $NAME and .pgpass written; no reload, no slot (replica/make-replica.sh starts it)"
  exit 0
fi
systemctl reload "postgresql@$PG-main"
# The primary is the box that holds /etc/sl-postgres/is-primary AND is not in recovery. A box that is out of
# recovery without the file (a restore drill's promoted copy, or an old primary on the way back after
# `rm is-primary`) is about to become a replica: it must not get the slot or the file, or make-replica.sh refuses.
if [ -f /etc/sl-postgres/is-primary ] && [ "$(psqlc -c 'select pg_is_in_recovery()')" = f ]; then
  if [ "$(psqlc -c "select count(*) from pg_roles where rolname='replicator'")" = 0 ]; then
    psqlc -q -c "create role replicator with replication login"
  fi
  echo "alter role replicator with password :'pw'" | \
    sudo -u postgres psql -X -q -v ON_ERROR_STOP=1 -d postgres -v pw="$(cat /etc/sl-postgres/replicator.pw)" >/dev/null
  psqlc -c "select count(*) from pg_replication_slots where slot_name='$SLOT'" | grep -qx 0 && \
    psqlc -c "select pg_create_physical_replication_slot('$SLOT')" >/dev/null
  touch /etc/sl-postgres/expect-replica /etc/sl-postgres/is-primary
  echo "primary: replicator role, slot $SLOT, hba line for $NAME"
else
  rm -f /etc/sl-postgres/is-primary /etc/sl-postgres/expect-replica
  echo "replica: hba line for $NAME (used after a failover), .pgpass"
fi
