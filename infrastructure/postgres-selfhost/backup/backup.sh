#!/bin/bash
# Daily pgBackRest backup to the bucket (v3 #632), from sl-pg-backup.timer, on the primary, as root.
# PRIOR ART: infrastructure/mongo-selfhost/backup/backup-daily.sh (PBM, same schedule and state file shape).
#
#   backup.sh            # Sunday: full; other days: differential (changed blocks since the last full)
#   backup.sh full|diff  # force one
# WAL is archived continuously (archive_command), so any minute since the oldest kept full can be restored.
# Writes /var/lib/sl-postgres/last-backup.json {at, type, seconds, ok, note}; pages on failure.
set -uo pipefail
NTFY_LIB=${NTFY_LIB:-/opt/sl-postgres/ntfy.sh}; export NTFY_ENV_FILE=${NTFY_ENV_FILE:-/etc/sl-postgres/ntfy.env}
STATE=/var/lib/sl-postgres; mkdir -p "$STATE"
page() { bash "$NTFY_LIB" -s -m 20 -H "Title: $(hostname -s): $1" -H "Priority: 4" -H "Tags: floppy_disk" \
  -d "$2 (v3 #632; infrastructure/postgres-selfhost/README.md, Backups)" >/dev/null 2>&1 || true; }
[ "$(sudo -u postgres psql -X -At -c 'select pg_is_in_recovery()' 2>/dev/null)" = f ] || { echo "not the primary: no backup here"; exit 0; }
TYPE=${1:-$([ "$(date -u +%u)" = 7 ] && echo full || echo diff)}
# a Sunday right after a hand-run full (the first one after a restore) takes a differential instead
if [ -z "${1:-}" ] && [ "$TYPE" = full ]; then
  lastfull=$(sudo -u postgres pgbackrest --stanza=sl --output=json info 2>/dev/null | python3 -c 'import json,sys; b=[x for x in json.load(sys.stdin)[0].get("backup",[]) if x["type"]=="full"]; print(max([x["timestamp"]["stop"] for x in b], default=0))' 2>/dev/null || echo 0)
  [ $(( $(date +%s) - ${lastfull:-0} )) -lt $(( 3 * 86400 )) ] && TYPE=diff
fi
t0=$(date +%s)
if sudo -u postgres pgbackrest --stanza=sl --type="$TYPE" backup; then ok=true; note="ok"
else ok=false; note="pgbackrest $TYPE backup exited $?"; page "backup failed" "$note: journalctl -u sl-pg-backup"; fi
secs=$(( $(date +%s) - t0 ))
python3 -c 'import json,sys; json.dump({"at":sys.argv[1],"type":sys.argv[2],"seconds":int(sys.argv[3]),"ok":sys.argv[4]=="true","note":sys.argv[5]}, open(sys.argv[6],"w"))' \
  "$(date -u +%FT%TZ)" "$TYPE" "$secs" "$ok" "$note" "$STATE/last-backup.json"
sudo -u postgres pgbackrest --stanza=sl info | tail -n 12
$ok
