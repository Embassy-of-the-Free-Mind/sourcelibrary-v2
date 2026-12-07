#!/bin/bash
# On main, nightly: copy a web box's logs to the private bucket without a bucket key on the web box (v3 #1000).
#
# The web boxes serve readers; neither holds a bucket key, and none is put there. main holds ssh to every box
# and no bucket key; sl-web-4 (the restore box, which serves nobody) holds the Mongo backup bucket's key. So main
# carries the bytes from one to the other over ssh, and keeps no copy:
#   1. sl-web-4: the keys already under logs/<box>/            (ship-logs.sh --relay list)
#   2. <box>:    collect.py, sent over ssh, cuts what is missing, a tar stream on stdout
#   3. sl-web-4: the stream on stdin, each object uploaded and checked (--relay put), then retention (--relay retain)
#   4. main:     /var/lib/sourcelibrary/web-logship-<box>.json; scripts/audit/web-box-errors.mjs pages when it is
#                over 50 h old
# Objects: s3://<bucket>/logs/<box>/<source>/<YYYY-MM-DD>.log.gz
#   access       Caddy's access log (/var/log/caddy/sl-web.log and its rolled files), by UTC day   30 days
#   next-<port>  /srv/sl-web/log/next-<port>.log as logrotate cut it that morning                 90 days
#   deploy       /srv/sl-web/log/deploy.log, likewise                                             90 days
#   journal      journalctl -u caddy -u cloudflared-sl-web -u sl-web-deploy, by UTC day           90 days
# The access log holds readers' addresses and paths: private bucket only, no line of it anywhere else. This
# script prints keys, counts and sizes only.
#
# PRIOR ART: infrastructure/mongo-selfhost/backup/ship-logs.sh (the shape) and
# infrastructure/postgres-selfhost/logs/ship-logs.sh (the cutting and the relay verbs it calls on sl-web-4).
# Addresses come from the Hetzner API at run time, as /root/.sl-pg/live-copy/run-on-box.sh and
# scripts/maintenance/machines-heartbeat.mjs read them; none is stored.
#
#   ship-logs-from-main.sh sl-web-2 [sl-web-3 ...]
#   ship-logs-from-main.sh --dry-run sl-web-2     what would be cut (sizes), nothing sent
# Env: RELAY_BOX (default sl-web-4), RELAY_SHIP (the script's path there), SL_STATE_DIR, HCLOUD_TOKEN (or /root/.hcloud.env).
set -uo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
COLLECT=${SL_COLLECT:-$HERE/../postgres-selfhost/logs/collect.py}
RELAY_BOX=${RELAY_BOX:-sl-web-4}
RELAY_SHIP=${RELAY_SHIP:-/opt/sl-web-logs/ship-logs.sh}
STATE=${SL_STATE_DIR:-/var/lib/sourcelibrary}
LOOKBACK=${LOOKBACK:-14}
R=${SL_WEB_LOG_ROOT:-}   # tests: a directory standing for the box's /
NTFY_LIB=${NTFY_LIB:-$HERE/../../scripts/lib/ntfy.sh}
DRY=0; [ "${1:-}" = --dry-run ] && { DRY=1; shift; }
[ $# -gt 0 ] || { echo "usage: ship-logs-from-main.sh [--dry-run] <sl-web-N>..." >&2; exit 2; }
log() { echo "[$(date -u +%FT%TZ)] $*"; }
page() { [ $DRY = 1 ] && return 0; bash "$NTFY_LIB" -s -m 20 -H "Title: $1: web-box log copy failed" -H "Priority: 3" -H "Tags: floppy_disk" \
  -d "$2 (v3 #1000; infrastructure/web-box/README.md, Logs)" >/dev/null 2>&1 || true; }
[ -n "${HCLOUD_TOKEN:-}" ] || { set -a; . /root/.hcloud.env 2>/dev/null; set +a; }
# Tests replace the two ssh hops: SSH_BOX / SSH_RELAY are commands that take the remote command as their argument.
addr() { curl -s -m 20 -H "Authorization: Bearer $HCLOUD_TOKEN" "https://api.hetzner.cloud/v1/servers?name=$1" </dev/null \
  | python3 -c 'import json,sys;print(json.load(sys.stdin)["servers"][0]["public_net"]["ipv4"]["ip"])' 2>/dev/null; }
SSHO=(-o BatchMode=yes -o ConnectTimeout=10 -o ServerAliveInterval=15)
mkdir -p "$STATE"
rc=0
if [ -z "${SSH_RELAY:-}" ]; then
  ra=$(addr "$RELAY_BOX"); [ -n "$ra" ] || { log "no address for $RELAY_BOX"; for b in "$@"; do page "$b" "no address for the relay box $RELAY_BOX (Hetzner API)"; done; exit 1; }
  relay() { ssh "${SSHO[@]}" "root@$ra" "$@"; }
else relay() { $SSH_RELAY "$@"; }; fi

for box in "$@"; do
  [[ "$box" =~ ^sl-web-[0-9]+$ ]] || { log "not a web box: $box"; rc=1; continue; }
  t0=$(date +%s)
  if [ -z "${SSH_BOX:-}" ]; then
    ba=$(addr "$box"); [ -n "$ba" ] || { log "$box: no address"; page "$box" "no address for $box (Hetzner API)"; rc=1; continue; }
    onbox() { ssh "${SSHO[@]}" "root@$ba" "$@"; }
  else onbox() { $SSH_BOX "$@"; }; fi
  have=$(relay "$RELAY_SHIP --relay list $box") || { log "$box: could not list"; page "$box" "could not list logs/$box/ in the bucket (on $RELAY_BOX)"; rc=1; continue; }
  # collect.py goes to the box inside the command, base64, so nothing is installed there and stdin carries the keys
  b64=$(base64 -w0 < "$COLLECT")
  args="--host $box --have - --lookback $LOOKBACK ${SL_TODAY:+--today $SL_TODAY} --tar \
--source 'access=caddy:$R/var/log/caddy/sl-web*.log*' \
--source 'next-3101=rotated:$R/srv/sl-web/log/next-3101.log-*' --source 'next-3102=rotated:$R/srv/sl-web/log/next-3102.log-*' \
--source 'next-3103=rotated:$R/srv/sl-web/log/next-3103.log-*' --source 'next-3104=rotated:$R/srv/sl-web/log/next-3104.log-*' \
--source 'deploy=rotated:$R/srv/sl-web/log/deploy.log-*' \
--source 'journal=journal:caddy,cloudflared-sl-web,sl-web-deploy'"
  cmd="d=\$(mktemp -d); echo $b64 | base64 -d > \$d/collect.py && SL_LOGS_TMP=\$d ${SL_JOURNALCTL:+SL_JOURNALCTL=$SL_JOURNALCTL} nice -n 10 python3 -I \$d/collect.py $args; r=\$?; rm -rf \$d; exit \$r"
  w=$(mktemp -d); trap 'rm -rf "$w"' EXIT
  if [ $DRY = 1 ]; then
    printf '%s\n' "$have" | onbox "$cmd" > "$w/s.tar" || { log "$box: collect failed"; rc=1; continue; }
    tar -tvf "$w/s.tar" | awk '{print "would send", $6, "(" $3 " bytes)"}'
    tar -xOf "$w/s.tar" _summary.json; echo; rm -rf "$w"; continue
  fi
  # the pipe: box → main → relay. PIPESTATUS tells which end failed.
  out=$(printf '%s\n' "$have" | onbox "$cmd" | relay "$RELAY_SHIP --relay put $box"; echo "__pipe ${PIPESTATUS[*]}")
  p=($(sed -n 's/^__pipe //p' <<<"$out")); out=$(grep -v '^__pipe ' <<<"$out")
  rm -rf "$w"
  if [ "${p[1]}" != 0 ]; then log "$box: collect.py on the box exited ${p[1]}"; page "$box" "collect.py on $box exited ${p[1]} (run with --dry-run from main)"; rc=1; continue; fi
  if [ "${p[2]}" != 0 ]; then log "$box: the relay exited ${p[2]}"; page "$box" "uploading $box's logs on $RELAY_BOX exited ${p[2]} (journal of the main cron log)"; rc=1; continue; fi
  read -r sent bytes ycount ncut nalready <<<"$(python3 -c '
import json,sys
d=json.loads(sys.argv[1]); s=d["sources"].values()
print(d["sent"], d["bytes"], sum(x["yesterday"] for x in s if x["kind"]!="rotated"), sum(len(x["cut"]) for x in s), sum(x["already"] for x in s))' "$out" 2>/dev/null)"
  [ -n "${sent:-}" ] || { log "$box: unreadable summary from the relay"; page "$box" "unreadable summary from the relay"; rc=1; continue; }
  # Silence is a failure: the journal of cloudflared and Caddy has lines every day on a box that is up.
  if [ "${ycount:-0}" = 0 ]; then log "$box: no line for yesterday in the access log or the journal"; page "$box" "no line for yesterday in $box's access log or journal: has logging stopped?"; rc=1; continue; fi
  # logrotate must have run in the last 50 h, or next-*.log and deploy.log grow again and nothing new is cut
  [ "${LOGROTATE_CHECK:-1}" = 1 ] && lr=$(onbox 'systemctl show logrotate.service -p Result --value; t=$(systemctl show logrotate.service -p ExecMainExitTimestamp --value); if [ -n "$t" ]; then date -u -d "$t" +%s; else echo 0; fi' 2>/dev/null)
  lr=${lr:-}; lres=$(sed -n 1p <<<"$lr"); lts=$(sed -n 2p <<<"$lr")
  if [ "${LOGROTATE_CHECK:-1}" = 1 ] && { [ "$lres" != success ] || [ $(( $(date +%s) - ${lts:-0} )) -gt $(( 50 * 3600 )) ]; }; then
    log "$box: logrotate result=$lres, last run $(( ( $(date +%s) - ${lts:-0} ) / 3600 )) h ago"
    page "$box" "logrotate on $box: result $lres, last run $(( ( $(date +%s) - ${lts:-0} ) / 3600 )) h ago (logrotate -d /etc/logrotate.d/sl-web)"; rc=1; continue
  fi
  removed=$(relay "$RELAY_SHIP --relay retain $box") || { log "$box: retention failed"; page "$box" "retention under logs/$box/ failed on $RELAY_BOX"; rc=1; continue; }
  echo "{\"at\":\"$(date -u +%FT%TZ)\",\"ok\":true,\"box\":\"$box\",\"sent\":$sent,\"already\":$nalready,\"removed\":${removed:-0},\"bytes\":$bytes,\"yesterday_lines\":$ycount,\"secs\":$(( $(date +%s) - t0 ))}" > "$STATE/web-logship-$box.json"
  log "$box: $sent sent ($bytes bytes), $nalready already in the bucket, ${removed:-0} removed, $ycount lines yesterday"
done
exit $rc
