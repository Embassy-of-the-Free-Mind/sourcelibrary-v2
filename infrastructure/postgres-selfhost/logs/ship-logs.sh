#!/bin/bash
# Copies a box's logs to a private bucket each night, one object per source and UTC day, each once; keeps 90
# days of them there, 30 for access logs (v3 #1000).
#
# Why: the log wanted after a failure is the one from the box that failed. Postgres's log, PostgREST's and the
# front Caddy's journal lines, and the web boxes' request, runtime and build logs lived only on the box that
# wrote them. This morning's out-of-memory stop on sl-pg-1 (#969) was read from that box's own disk.
#
# PRIOR ART: infrastructure/mongo-selfhost/backup/ship-logs.sh, copied in shape: a key that a second run finds
# and skips, a missed night that heals on the next one, retention only under the box's own prefix and only by
# the date in the name, a last-logship.json stamp, and a page (exit 1, no stamp) on every way of having nothing
# to show. What differs: the files here do not rotate daily, so logs/collect.py cuts them by day.
#
# Two modes:
#   ship-logs.sh [--dry-run]              on a Postgres box, from sl-pg-ship-logs.timer (01:10 UTC): its own
#                                         bucket key (/etc/sl-postgres/s3.env), sources below
#   ship-logs.sh --relay <verb> <host>    on the box that holds a bucket key for the web boxes' logs (sl-web-4,
#                                         the Mongo backup bucket, /etc/sl-mongo/s3.env). main runs it over ssh
#                                         (web-box/ship-logs-from-main.sh); no bucket key sits on a reader box.
#        list    the keys under logs/<host>/, one per line
#        put     a tar stream on stdin (collect.py --tar): uploads each logs/<host>/... member, checks it is
#                there, prints the summary json with "sent" and "bytes" added
#        retain  removes logs/<host>/ objects past their keep days; prints the count
#        get     <key>: the object, decompressed, on stdout (read-back checks)
#
# Objects: s3://$S3_BUCKET/logs/<host>/<source>/<YYYY-MM-DD>.log.gz. Postgres sources:
#   postgres      /var/log/postgresql/postgresql-17-main.log and its rotated files, by day      90 days
#   journal       journalctl -u postgrest -u caddy -u postgresql@17-main, by day                90 days
#   front-access  the front Caddy's access log (/var/log/caddy/sl-pg-front.log*), by day        30 days
# A source whose name ends in "access" keeps 30 days; every other one 90.
#
# The logs hold statements, query values and callers' addresses: the private bucket only, and never a line of
# one in an issue, a PR or a page. This script prints counts, keys and sizes only.
#
# See what it would do, writing nothing:  ship-logs.sh --dry-run
# Read one back (on the box):  ship-logs.sh --relay get "$(hostname -s)" logs/<host>/postgres/<day>.log.gz | less
set -uo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
COLLECT=${SL_COLLECT:-$HERE/collect.py}
KEEP_DAYS=${KEEP_DAYS:-90}
KEEP_DAYS_ACCESS=${KEEP_DAYS_ACCESS:-30}
LOOKBACK=${LOOKBACK:-14}
HOST=${SL_LOG_HOST:-$(hostname -s)}
STATE=${SL_LOG_STATE:-/var/lib/sl-postgres}
export NTFY_ENV_FILE=${NTFY_ENV_FILE:-/etc/sl-postgres/ntfy.env}
NTFY_LIB=${NTFY_LIB:-/opt/sl-postgres/ntfy.sh}
t0=$(date +%s)
log() { echo "[$(date -u +%FT%TZ)] $*" >&2; }
page() { # page <priority> <title> <body>
  [ -r "$NTFY_LIB" ] || return 0
  bash "$NTFY_LIB" -s -m 20 -H "Title: $HOST: $2" -H "Priority: $1" -H "Tags: floppy_disk" \
    -d "$3 (v3 #1000; infrastructure/postgres-selfhost/README.md, Logs)" >/dev/null || true; }

# The bucket. A test points S3_ENV at its own file and AWS at a stub.
if [ -n "${S3_ENV:-}" ]; then :
elif [ "${1:-}" = --relay ]; then S3_ENV=/etc/sl-mongo/s3.env
else S3_ENV=/etc/sl-postgres/s3.env; fi
set -a; . "$S3_ENV" || { log "cannot read $S3_ENV"; exit 1; }; set +a
# the Postgres boxes' file names the key S3_KEY/S3_KEY_SECRET (backup/setup-repo.sh); the aws CLI reads AWS_*
[ -n "${S3_KEY:-}" ] && export AWS_ACCESS_KEY_ID=$S3_KEY AWS_SECRET_ACCESS_KEY=$S3_KEY_SECRET AWS_DEFAULT_REGION=${S3_REGION:-}
# pgBackRest takes the endpoint as a bare host (s3.env on the Postgres boxes); the aws CLI needs the scheme
case "$S3_ENDPOINT" in http://*|https://*) ;; *) S3_ENDPOINT=https://$S3_ENDPOINT ;; esac
AWS=${AWS:-aws}
S3="$AWS --endpoint-url $S3_ENDPOINT s3"
S3API="$AWS --endpoint-url $S3_ENDPOINT s3api"

valid_host() { [[ "$1" =~ ^sl-[a-z]+-[0-9]+$ ]]; }
list_keys() { # list_keys <host>: keys under logs/<host>/; list-objects-v2 answers "None" for an empty prefix
  local out
  out=$($S3API list-objects-v2 --bucket "$S3_BUCKET" --prefix "logs/$1/" --query 'Contents[].Key' --output text) || return 1
  tr '\t' '\n' <<<"$out" | grep -v -e '^None$' -e '^$' | grep "^logs/$1/" || true; }
upload_dir() { # upload_dir <dir> <host>: every logs/<host>/*/*.log.gz under dir; sets SENT, BYTES; returns 1 on a failure
  local dir=$1 h=$2 f key size
  SENT=0; BYTES=0
  while IFS= read -r f; do
    key=${f#"$dir"/}
    case "$key" in "logs/$h/"*/*.log.gz) ;; *) log "refused $key (outside logs/$h/)"; return 1 ;; esac
    $S3 cp --only-show-errors --storage-class ONEZONE_IA "$f" "s3://$S3_BUCKET/$key" || { FAILED="sending $key"; return 1; }
    size=$($S3API head-object --bucket "$S3_BUCKET" --key "$key" --query ContentLength --output text) || size=0
    [ "$size" -gt 0 ] 2>/dev/null || { FAILED="$key is not in the bucket after its upload"; return 1; }
    SENT=$(( SENT + 1 )); BYTES=$(( BYTES + size )); log "sent $key ($size bytes)"
  done < <(find "$dir/logs" -type f -name '*.log.gz' 2>/dev/null | sort)
  return 0; }
retain() { # retain <host> <keys...on stdin>: by the date in the name, only under logs/<host>/; sets REMOVED
  local h=$1 k d src keep cutoff_a cutoff_o
  REMOVED=0
  cutoff_o=$(date -u -d "-$KEEP_DAYS days" +%F); cutoff_a=$(date -u -d "-$KEEP_DAYS_ACCESS days" +%F)
  while read -r k; do
    case "$k" in "logs/$h/"*/*.log.gz) ;; *) continue ;; esac
    src=${k#"logs/$h/"}; src=${src%%/*}
    d=$(basename "$k" .log.gz); [[ "$d" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}$ ]] || continue
    case "$src" in *access) keep=$cutoff_a ;; *) keep=$cutoff_o ;; esac
    [[ "$d" < "$keep" ]] || continue
    if [ "${DRY:-0}" = 1 ]; then log "would remove $k (before $keep)"
    else $S3 rm --only-show-errors "s3://$S3_BUCKET/$k" || { FAILED="could not remove $k"; return 1; }; log "retention: removed $k"; fi
    REMOVED=$(( REMOVED + 1 ))
  done
  return 0; }

# ---- relay mode (sl-web-4) -------------------------------------------------------------------------------------
if [ "${1:-}" = --relay ]; then
  verb=${2:-}; h=${3:-}
  valid_host "$h" || { log "usage: --relay list|put|retain|get <sl-name-N> [key]"; exit 2; }
  case "$verb" in
    list) list_keys "$h" || { log "could not list logs/$h/"; exit 1; } ;;
    put)
      w=$(mktemp -d "${TMPDIR:-/var/tmp}/sl-logs-relay.XXXXXX"); trap 'rm -rf "$w" "$w.tar"' EXIT
      # The stream comes from a reader-facing box and this box holds a bucket key, so nothing in it is trusted:
      # it is spooled to a file (capped), its member list is checked, and only then is anything extracted.
      # Members are plain files named logs/<host>/<source>/<day>.log.gz and _summary.json, and the directories
      # above them: a link, a device, a ".." or any other name refuses the whole stream.
      max=${RELAY_MAX_BYTES:-2147483648}
      head -c "$(( max + 1 ))" > "$w.tar"
      [ "$(wc -c < "$w.tar")" -le "$max" ] || { log "refused the stream from $h: over $max bytes"; exit 1; }
      types=$(tar -tvf "$w.tar" 2>/dev/null) || { log "the tar stream from the box was cut short"; exit 1; }
      bad=$(cut -c1 <<<"$types" | grep -v -x -e '-' -e 'd' | head -1)
      [ -z "$bad" ] || { log "refused a member of the stream from $h that is not a plain file (type $bad)"; exit 1; }
      ok="(\./)?(_summary\.json|logs(/$h(/[A-Za-z0-9_-]+(/[A-Za-z0-9_-]+\.log\.gz)?)?)?)?/?"
      bad=$(tar -tf "$w.tar" | grep -v -x -E -e "$ok" -e '\.' | head -1)
      [ -z "$bad" ] || { log "refused a member outside logs/$h/: $bad"; exit 1; }
      tar -x -C "$w" --no-same-owner --no-same-permissions -f "$w.tar" || { log "could not unpack the stream from $h"; exit 1; }
      # the second lock, on what is now on disk
      bad=$(cd "$w" && find . -mindepth 1 \( -type l -o \( -type f ! -path './_summary.json' ! -path "./logs/$h/*/*.log.gz" \) \) | head -1)
      [ -z "$bad" ] || { log "refused a member outside logs/$h/: $bad"; exit 1; }
      [ -s "$w/_summary.json" ] || { log "no _summary.json in the stream: collect.py did not finish"; exit 1; }
      FAILED=""; upload_dir "$w" "$h" || { log "FAILED: $FAILED"; exit 1; }
      python3 -c 'import json,sys;d=json.load(open(sys.argv[1]));d["sent"]=int(sys.argv[2]);d["bytes"]=int(sys.argv[3]);print(json.dumps(d))' "$w/_summary.json" "$SENT" "$BYTES" ;;
    retain)
      keys=$(list_keys "$h") || { log "could not list logs/$h/"; exit 1; }
      FAILED=""; retain "$h" <<<"$keys" || { log "FAILED: $FAILED"; exit 1; }
      echo "$REMOVED" ;;
    get)
      k=${4:-}; case "$k" in "logs/$h/"*/*.log.gz) ;; *) log "key must be under logs/$h/"; exit 2 ;; esac
      $S3 cp --only-show-errors "s3://$S3_BUCKET/$k" - | gzip -dc ;;
    *) log "unknown verb $verb"; exit 2 ;;
  esac
  exit $?
fi

# ---- on a Postgres box ------------------------------------------------------------------------------------------
DRY=0; [ "${1:-}" = --dry-run ] && DRY=1
PG_LOGS=${SL_PG_LOGS:-/var/log/postgresql/postgresql-17-main.log*}
FRONT_LOGS=${SL_FRONT_LOGS:-/var/log/caddy/sl-pg-front.log*}
JOURNAL_UNITS=${SL_JOURNAL_UNITS:-postgrest,caddy,postgresql@17-main}
fail() { log "FAILED: $1"; [ $DRY = 1 ] || page 3 "log copy failed" "$1 (journalctl -u sl-pg-ship-logs)"; exit 1; }
mkdir -p "$STATE"
w=$(mktemp -d "${TMPDIR:-/var/tmp}/sl-logs.XXXXXX"); trap 'rm -rf "$w"' EXIT
have=$(list_keys "$HOST") || fail "could not list s3://$S3_BUCKET/logs/$HOST/"
printf '%s\n' "$have" > "$w/have.txt"
mkdir -p "$w/out"
SL_LOGS_TMP=$w python3 -I "$COLLECT" --host "$HOST" --have "$w/have.txt" --out-dir "$w/out" --lookback "$LOOKBACK" ${SL_TODAY:+--today "$SL_TODAY"} \
  --source "postgres=pg:$PG_LOGS" --source "journal=journal:$JOURNAL_UNITS" --source "front-access=caddy:$FRONT_LOGS" \
  || fail "collect.py exited $? (python3 -I $COLLECT)"
sum=$w/out/_summary.json
read -r ycount ncut nalready <<<"$(python3 -c 'import json,sys;s=json.load(open(sys.argv[1]))["sources"].values();print(sum(x["yesterday"] for x in s),sum(len(x["cut"]) for x in s),sum(x["already"] for x in s))' "$sum")"
if [ $DRY = 1 ]; then
  find "$w/out/logs" -type f -name '*.log.gz' 2>/dev/null | sort | while read -r f; do log "would send ${f#"$w/out/"} ($(wc -c < "$f" | tr -d ' ') bytes)"; done
  retain "$HOST" <<<"$have"
  log "dry run: $ncut to send, $nalready already in the bucket, $REMOVED past their keep days; $ycount lines yesterday"; exit 0
fi
FAILED=""; upload_dir "$w/out" "$HOST" || fail "$FAILED"
# Nothing written yesterday by any of the watched logs: Postgres's own log has checkpoint lines every 15 min, so
# an empty day means the log moved or logging stopped, and "nothing to send" would hide that.
[ "${ycount:-0}" -gt 0 ] || fail "no line for yesterday in any watched log ($PG_LOGS, journal of $JOURNAL_UNITS): is Postgres logging?"
FAILED=""; retain "$HOST" <<<"$have" || fail "$FAILED"
echo "{\"at\":\"$(date -u +%FT%TZ)\",\"ok\":true,\"sent\":$SENT,\"already\":$nalready,\"removed\":$REMOVED,\"bytes\":$BYTES,\"yesterday_lines\":$ycount,\"secs\":$(( $(date +%s) - t0 ))}" > "$STATE/last-logship.json"
log "logs: $SENT sent ($BYTES bytes), $nalready already in the bucket, $REMOVED removed, $ycount lines yesterday"
