#!/bin/bash
# Copies this member's rotated mongod logs to the backup bucket, each one once, and keeps 90 days of them
# there (v3 #833 item 4).
#
# Why: mongod's log is where a slow query, a refused sign-in and the minutes before a crash are written. It
# lives only on the member's own disk, for 14 days (conf/logrotate-sl-mongo). A box that is lost takes its log
# with it, and that is the log somebody will want to read. Atlas kept 30 days off the box; this keeps 90.
#
# Every night after logrotate (sl-ship-logs.timer, 01:10 UTC), on every member:
#   - each rotated file (mongod.log.1, mongod.log.2.gz, ...) that is not in the bucket yet is sent to
#     s3://$S3_BUCKET/logs/<member>/mongod/<time of its first line>.log.gz
#     The name comes from the file's first line, so a file keeps its name when logrotate later compresses and
#     renumbers it, and a second run sends nothing twice.
#   - a missed night heals itself: the next run sends whatever is still missing (14 nights are on the disk)
#   - objects under THIS member's own prefix older than KEEP_DAYS are removed
#   - /var/lib/sl-backup/last-logship.json is written; alarms/check.sh pages when it is over 50 h old
# It fails (a page, exit 1, no stamp) when the listing or an upload fails, when no rotated log exists, or when
# the newest rotated log is over 50 h old: logrotate has stopped, and "nothing to send" would hide that.
#
# The live mongod.log is never read. The log holds query values (names, email addresses), so a copy of it is
# handled like a copy of the data: the private backup bucket, and no other place.
#
# See what it would do, writing nothing:  ship-logs.sh --dry-run
# Read one back:  aws --endpoint-url $S3_ENDPOINT s3 cp s3://$S3_BUCKET/logs/<member>/mongod/<name>.log.gz - | gzip -dc | less
#
# PRIOR ART: none for logs (git grep "ship logs", "s3 cp" under scripts/ and infrastructure/; issues #724, #833).
# fallback-dump.sh is the pattern followed: common.sh, page() on failure, a last-*.json stamp, retention by listing.
HERE=$(cd "$(dirname "$0")" && pwd)
. "${SL_BACKUP_LIB:-$HERE/common.sh}"
DRY=0; [ "${1:-}" = "--dry-run" ] && DRY=1
DIR=${SL_LOG_DIR:-/var/log/mongodb}
KEEP_DAYS=${KEEP_DAYS:-90}
PREFIX="logs/$HOST/mongod"
t0=$(date +%s)
fail() { log "FAILED: $1"; [ $DRY = 1 ] || page 3 "log copy failed" "$1 (journalctl -u sl-ship-logs)"; exit 1; }
mtime() { python3 -c "import os,sys;print(int(os.path.getmtime(sys.argv[1])))" "$1"; }

# What the bucket already holds for this member. list-objects-v2 answers "None" for an empty prefix and exits 0;
# `s3 ls` exits 1 on one, which would read as a failure on the first night.
have=$($S3API list-objects-v2 --bucket "$S3_BUCKET" --prefix "$PREFIX/" --query 'Contents[].Key' --output text) \
  || fail "could not list s3://$S3_BUCKET/$PREFIX/"
have=$(tr '\t' '\n' <<<"$have" | grep -v -e '^None$' -e '^$' || true)

sent=0; already=0; bytes=0; newest=0
for f in "$DIR"/mongod.log.*; do
  [ -f "$f" ] && [ -s "$f" ] || continue
  m=$(mtime "$f"); [ "$m" -gt "$newest" ] && newest=$m
  first=$(gzip -dcf "$f" 2>/dev/null | head -c 300 | sed -n '1s/^{"t":{"\$date":"\([0-9T:-]*\).*/\1/p')
  # a file whose first line is not a mongod log line is still sent, named by when it was rotated
  [ -n "$first" ] || first="rotated-$(python3 -c "import sys,time;print(time.strftime('%Y-%m-%dT%H%M%S',time.gmtime(int(sys.argv[1]))))" "$m")"
  key="$PREFIX/${first//:/}.log.gz"
  if grep -q -F -x -e "$key" <<<"$have"; then already=$(( already + 1 )); continue; fi
  if [ $DRY = 1 ]; then log "would send $(basename "$f") ($(wc -c < "$f" | tr -d ' ') bytes) as $key"; sent=$(( sent + 1 )); continue; fi
  case "$f" in
    *.gz) $S3 cp --only-show-errors --storage-class ONEZONE_IA "$f" "s3://$S3_BUCKET/$key"; st=$? ;;
    *)    nice -n 10 gzip -c "$f" | $S3 cp --only-show-errors --storage-class ONEZONE_IA - "s3://$S3_BUCKET/$key"
          p=("${PIPESTATUS[@]}"); st=$(( p[0] + p[1] )) ;;
  esac
  [ "$st" = 0 ] || fail "sending $(basename "$f") exited $st"
  size=$($S3API head-object --bucket "$S3_BUCKET" --key "$key" --query ContentLength --output text) || size=0
  [ "$size" -gt 0 ] 2>/dev/null || fail "$key is not in the bucket after its upload"
  sent=$(( sent + 1 )); bytes=$(( bytes + size )); log "sent $(basename "$f") as $key ($size bytes)"
done

[ $(( sent + already )) -gt 0 ] || fail "no rotated mongod log in $DIR: has logrotate run? (/etc/logrotate.d/sl-mongo)"
stale_h=$(( ( t0 - newest ) / 3600 ))
[ "$stale_h" -le 50 ] || fail "the newest rotated mongod log is $stale_h h old: logrotate has stopped (/etc/logrotate.d/sl-mongo)"

# Retention: only keys under this member's own prefix, only by the date in the name.
cutoff=$(python3 -c "import datetime,sys;print((datetime.datetime.now(datetime.timezone.utc)-datetime.timedelta(days=int(sys.argv[1]))).strftime('%Y-%m-%d'))" "$KEEP_DAYS")
removed=0
while read -r k; do
  case "$k" in "$PREFIX"/*.log.gz) ;; *) continue ;; esac
  d=$(basename "$k" | grep -o -E '[0-9]{4}-[0-9]{2}-[0-9]{2}' | head -1)
  [ -n "$d" ] && [[ "$d" < "$cutoff" ]] || continue
  if [ $DRY = 1 ]; then log "would remove $k (before $cutoff)"
  else $S3 rm --only-show-errors "s3://$S3_BUCKET/$k" || fail "could not remove $k"; log "retention: removed $k"; fi
  removed=$(( removed + 1 ))
done <<<"$have"

if [ $DRY = 1 ]; then log "dry run: $sent to send, $already already in the bucket, $removed past $KEEP_DAYS days"; exit 0; fi
echo "{\"at\":\"$(date -u +%FT%TZ)\",\"ok\":true,\"sent\":$sent,\"already\":$already,\"removed\":$removed,\"bytes\":$bytes,\"secs\":$(( $(date +%s) - t0 ))}" > "$STATE/last-logship.json"
log "logs: $sent sent ($bytes bytes), $already already in the bucket, $removed removed"
