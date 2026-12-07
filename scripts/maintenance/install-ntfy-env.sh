#!/usr/bin/env bash
# PRIOR ART: infrastructure/web-box/README.md (make-env.mjs piped into `install /dev/stdin`: values on stdin, never in
# argv) — it writes a whole env file for the web box; nothing wrote single keys into a job box's
# .env.production.local. Searched scripts/maintenance/, scripts/workers/, infrastructure/ for "env.production.local"
# writers: none (the file is placed by hand).
#
# Put NTFY_URL and NTFY_TOKEN (#444) into the env file every cron and claude-job.sh on this box already reads:
#   /root/sourcelibrary/.env.production.local, and /data/scratch/sl/sourcelibrary/.env.production.local where it
#   exists (cloudlayer and l7a have both). Node crons load it with --env-file; scripts/lib/ntfy.sh and
#   scripts/lib/ntfy-send.mjs read the two keys from it when the environment has none, so shell senders and
#   /root/bin copies pick them up too. Nothing else is needed on the box: no restart, no crontab change.
#
# VALUES NEVER COME FROM ARGUMENTS (argv is visible in ps) and are never printed. Give them on stdin, one per line,
# or in this script's environment:
#   printf 'NTFY_URL=%s\nNTFY_TOKEN=%s\n' "$(secret-lover get NTFY_URL)" "$(secret-lover get NTFY_TOKEN)" \
#     | ssh root@<box> /root/sourcelibrary/scripts/maintenance/install-ntfy-env.sh
# Options (no values):
#   --env-file=PATH   write this file instead of the default ones (repeatable)
#   --verify          after writing, read the topic WITH the token (GET <topic>/json?poll=1&since=1m) and print the
#                     HTTP status only: 200 = the token is accepted. Posts nothing.
#   --dry-run         validate and say which files would change; write nothing.
# Re-running replaces the two lines (idempotent). Other lines, the file's mode and owner are kept; the write is
# atomic (temp file in the same directory, then rename).
#
# Install order (#444): this on all four boxes, and on each self-hosted MongoDB box with
# --env-file=/etc/sl-mongo/ntfy.env plus a copy of scripts/lib/ntfy.sh at /opt/sl-mongo/ntfy.sh
# (infrastructure/mongo-selfhost/README.md) → Vercel env NTFY_URL/NTFY_TOKEN (scheduler-liveness) → GitHub
# secrets NTFY_URL/NTFY_TOKEN (release.yml, eval-ledgers-regenerate.yml) → Derek reserves the topic, deny-all →
# the phone app logs in as the account → scripts/audit/ntfy-topic-locked.mjs reports LOCKED.
set -euo pipefail

files=() verify=0 dry=0
for a in "$@"; do
  case "$a" in
    --env-file=*) files+=("${a#--env-file=}") ;;
    --verify) verify=1 ;;
    --dry-run) dry=1 ;;
    *) echo "install-ntfy-env: unknown argument (values go on stdin, never as arguments)" >&2; exit 2 ;;
  esac
done

url=${NTFY_URL:-} token=${NTFY_TOKEN:-}
if [ ! -t 0 ]; then
  while IFS= read -r line || [ -n "$line" ]; do
    case "$line" in
      NTFY_URL=*) url=${line#NTFY_URL=} ;;
      NTFY_TOKEN=*) token=${line#NTFY_TOKEN=} ;;
      ''|'#'*) ;;
      *) echo "install-ntfy-env: ignoring a stdin line that is not NTFY_URL= or NTFY_TOKEN=" >&2 ;;
    esac
  done
fi
strip() { local v=$1; v=${v%$'\r'}; v=${v%\"}; v=${v#\"}; v=${v%\'}; v=${v#\'}; printf '%s' "$v"; }
url=$(strip "$url"); token=$(strip "$token")

[ -n "$url" ] || { echo "install-ntfy-env: no NTFY_URL on stdin or in the environment" >&2; exit 2; }
[ -n "$token" ] || { echo "install-ntfy-env: no NTFY_TOKEN on stdin or in the environment" >&2; exit 2; }
[[ "$url" =~ ^https://[A-Za-z0-9.-]+(:[0-9]+)?/[A-Za-z0-9_-]+$ ]] || { echo "install-ntfy-env: NTFY_URL must be https://<server>/<topic> (value not shown)" >&2; exit 2; }
[[ "$token" =~ ^tk_[A-Za-z0-9]+$ ]] || { echo "install-ntfy-env: NTFY_TOKEN does not look like an ntfy access token (tk_...; value not shown)" >&2; exit 2; }

if [ ${#files[@]} -eq 0 ]; then
  for f in /root/sourcelibrary/.env.production.local /data/scratch/sl/sourcelibrary/.env.production.local; do
    [ -f "$f" ] && files+=("$f")
  done
fi
[ ${#files[@]} -gt 0 ] || { echo "install-ntfy-env: no .env.production.local on this box (looked in /root/sourcelibrary and /data/scratch/sl/sourcelibrary)" >&2; exit 2; }

for f in "${files[@]}"; do
  [ -f "$f" ] || { echo "install-ntfy-env: $f does not exist; not creating it" >&2; exit 2; }
  had=$(grep -cE '^[[:space:]]*(export[[:space:]]+)?NTFY_(URL|TOKEN)=' "$f" || true)
  if [ "$dry" = 1 ]; then
    echo "install-ntfy-env: would write NTFY_URL and NTFY_TOKEN to $f (replacing $had existing line(s))"
    continue
  fi
  tmp=$(mktemp "$(dirname "$f")/.ntfy-env.XXXXXX")
  chmod --reference="$f" "$tmp"; chown --reference="$f" "$tmp" 2>/dev/null || true
  { grep -vE '^[[:space:]]*(export[[:space:]]+)?NTFY_(URL|TOKEN)=' "$f" || true
    printf 'NTFY_URL=%s\nNTFY_TOKEN=%s\n' "$url" "$token"; } > "$tmp"
  mv -f "$tmp" "$f"
  echo "install-ntfy-env: wrote NTFY_URL and NTFY_TOKEN to $f (replaced $had existing line(s))"
done

if [ "$verify" = 1 ] && [ "$dry" = 0 ]; then
  lib="$(cd "$(dirname "$0")" && pwd)/../lib/ntfy.sh"
  code=$(env -u NTFY_URL -u NTFY_TOKEN NTFY_ENV_FILE="${files[0]}" bash "$lib" --path='/json?poll=1&since=1m' -s -o /dev/null -m 20 -w '%{http_code}' || true)
  echo "install-ntfy-env: authenticated read of the topic from ${files[0]}: HTTP ${code:-none} (200 = token accepted)"
  [ "$code" = 200 ] || exit 1
fi
