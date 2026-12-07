#!/usr/bin/env bash
# Weekly ON MAIN: do the two backup buckets still keep old copies of a deleted or overwritten
# backup, and do those old copies still expire? (#833; versioning turned on 2026-12-02.)
#
# Why: since 2026-12-02 both buckets (MongoDB's and Postgres's, at Scaleway) have versioning on
# and one lifecycle rule, `old-versions-7-days`. Versioning is what lets a backup deleted by a
# wrong script come back. The rule is what stops old copies piling up: the buckets replace about
# 130 GB a day, so with no expiry the bill grows by about EUR 2 a month, every day, and nothing
# else would say so. The provider runs the expiry; this is the only reader of its result.
#
# PRIOR ART: alarms/check.sh (here and in postgres-selfhost) reads the age of the newest backup
# and the restore test, never the bucket's old versions. watch-members.sh is the pattern for a
# watcher that runs on main; the address lookup is rollback-all.sh's (web-box).
#
# Who runs it: main's crontab, Thursdays. A person can run it at any time; it only reads.
#   17 9 * * 4 cd /root/sourcelibrary && [ -f infrastructure/mongo-selfhost/alarms/watch-bucket-versions.sh ] && bash infrastructure/mongo-selfhost/alarms/watch-bucket-versions.sh >> /var/log/sourcelibrary/bucket-versions.log 2>&1
# It pages (priority 4) when, for either bucket: it cannot be read; versioning is not Enabled;
# no enabled rule expires old versions; or the old versions weigh more than the limit. One log
# line per bucket on every run, paged or not.
# Limits: about 8 days of replaced backups is expected (7 days kept, the expiry runs daily):
# roughly 640 GB for MongoDB and 400 GB for Postgres on the 2026-12-01 estimate.
#
# Env: SL_BUCKET_BOXES (default "sl-db-1 sl-pg-1": the box that holds each bucket's key),
#      MAX_GB_DB (1000), MAX_GB_PG (700), HCLOUD_TOKEN (or /root/.hcloud.env).
#      TEST=1 sends one page marked as a test, whatever the buckets say.
# Tests replace the ssh hop: SSH_BOX is a command that takes <box> and prints the reading.
set -uo pipefail
BOXES="${SL_BUCKET_BOXES:-sl-db-1 sl-pg-1}"
MAX_GB_DB=${MAX_GB_DB:-1000}; MAX_GB_PG=${MAX_GB_PG:-700}
HERE=$(cd "$(dirname "$0")" && pwd)
NTFY_LIB=${NTFY_LIB:-$HERE/../../../scripts/lib/ntfy.sh}
notify() { bash "$NTFY_LIB" ${NTFY:+"--url=$NTFY"} -s -m 20 -H "Title: backup buckets: $2" -H "Priority: $1" -H "Tags: rotating_light" \
  -d "$3 — owner: backups (v3 #833), infrastructure/mongo-selfhost/alarms/watch-bucket-versions.sh" >/dev/null || true; }
[ -n "${HCLOUD_TOKEN:-}" ] || { set -a; . /root/.hcloud.env 2>/dev/null; set +a; }
addr() { curl -s -m 20 -H "Authorization: Bearer ${HCLOUD_TOKEN:-}" "https://api.hetzner.cloud/v1/servers?name=$1" </dev/null \
  | python3 -c 'import json,sys;print(json.load(sys.stdin)["servers"][0]["public_net"]["ipv4"]["ip"])' 2>/dev/null; }
# One line from the box that holds the bucket's key:
#   <versioning status> <days an old version is kept, or None> <GB of old versions> <old versions> <GB current>
# Nothing at all when the bucket could not be listed to the end. Prints no key and no address.
measure() {
  if [ -n "${SSH_BOX:-}" ]; then $SSH_BOX "$1"; return; fi
  local a; a=$(addr "$1"); [ -n "$a" ] || return 1
  ssh -o BatchMode=yes -o ConnectTimeout=10 -o ServerAliveInterval=15 "root@$a" 'bash -s' <<'IN'
f=/etc/sl-mongo/s3.env; [ -r "$f" ] || f=/etc/sl-postgres/s3.env
set -a; . "$f"; set +a
export AWS_ACCESS_KEY_ID="${S3_KEY:-${AWS_ACCESS_KEY_ID:-}}" AWS_SECRET_ACCESS_KEY="${S3_KEY_SECRET:-${AWS_SECRET_ACCESS_KEY:-}}" AWS_DEFAULT_REGION="${S3_REGION:-nl-ams}"
case "$S3_ENDPOINT" in http*) E=$S3_ENDPOINT ;; *) E=https://$S3_ENDPOINT ;; esac
A="aws --endpoint-url $E"
v=$($A s3api get-bucket-versioning --bucket "$S3_BUCKET" --query Status --output text 2>/dev/null)
d=$($A s3api get-bucket-lifecycle-configuration --bucket "$S3_BUCKET" --query 'Rules[?Status==`Enabled`].NoncurrentVersionExpiration.NoncurrentDays | [0]' --output text 2>/dev/null)
T=$(mktemp); trap 'rm -f "$T"' EXIT
timeout 1500 $A s3api list-object-versions --bucket "$S3_BUCKET" --query 'Versions[].[IsLatest,Size]' --output text > "$T" 2>/dev/null || exit 1
awk -v v="${v:-None}" -v d="${d:-None}" '$1=="False"{o+=$2;n++} $1=="True"{c+=$2} END{printf "%s %s %d %d %d\n", v, d, o/1e9, n, c/1e9}' "$T"
IN
}
all=""
for b in $BOXES; do
  case "$b" in sl-pg-*) lim=$MAX_GB_PG ;; *) lim=$MAX_GB_DB ;; esac
  m=$(measure "$b" 2>/dev/null) || m=""
  # shellcheck disable=SC2086
  set -- $m
  if [ $# -lt 5 ]; then bad="$b: its backup bucket could not be read"
  elif [ "$1" != Enabled ]; then bad="$b: versioning on its backup bucket is '$1', not Enabled: a deleted backup is gone at once"
  elif [ "$2" = None ]; then bad="$b: no rule expires old versions in its backup bucket: they are kept, and billed, for ever"
  elif [ "$3" -gt "$lim" ]; then bad="$b: $3 GB of old versions in its backup bucket (limit $lim GB, about 8 days of replaced backups expected): the 7-day expiry may not be running"
  else bad=""; fi
  echo "$(date -u +%FT%TZ) $b versioning=${1:-?} expire_days=${2:-?} old_gb=${3:-?} old_versions=${4:-?} current_gb=${5:-?} limit_gb=$lim${bad:+ PAGED}"
  [ -n "$bad" ] && all+="$bad; "
done
if [ "${TEST:-0}" = 1 ]; then notify 2 "test" "TEST (on purpose), not a finding. This run read: ${all:-every bucket within its limits}"
elif [ -n "$all" ]; then notify 4 "old copies" "$all"; fi
exit 0
