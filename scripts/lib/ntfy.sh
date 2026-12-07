#!/usr/bin/env bash
# PRIOR ART: scripts/workers/ntfy-send.sh (the tagged sender, which now sources this file) and
# scripts/lib/ntfy-send.mjs (the node twin); before #444 every shell sender ran its own curl at a
# hard-coded public topic URL.
#
# The ONE place shell code learns where the alarm topic is and how to authenticate (#444).
#   NTFY_URL    server + topic, e.g. https://ntfy.sh/<topic>
#   NTFY_TOKEN  ntfy access token; sent as "Authorization: Bearer" when set
# Both come from the environment, else from the box env file the crons and claude-job.sh already
# use (NTFY_ENV_FILE, else /root/sourcelibrary/.env.production.local, else
# /data/scratch/sl/sourcelibrary/.env.production.local). scripts/maintenance/install-ntfy-env.sh
# puts them there.
#
# Two ways to use it:
#   . scripts/lib/ntfy.sh; ntfy_curl -s -m 20 -H "Title: x" -d "msg"     (sourced; bash)
#   bash scripts/lib/ntfy.sh -s -m 20 -H "Title: x" -d "msg"             (executed; for crontab lines)
# ntfy_curl runs curl with the caller's arguments and the topic URL appended last. Options it reads
# first (in this order, both optional): --url=<url> (send there instead; the token is sent only when
# that url is on the NTFY_URL server) and --path=<suffix> (appended to the url, e.g. /json?poll=1).
# The token goes to curl through a file descriptor, never on its command line (ps shows argv).
# There is no built-in topic (#1793): without NTFY_URL (and no --url=) nothing is sent, a line goes to stderr
# and ntfy_curl returns 78 (the script exits 78 when executed). It never posts somewhere else in silence.

ntfy_load_env() {
  [ -n "${NTFY_URL:-}" ] && [ -n "${NTFY_TOKEN:-}" ] && return 0
  local f v
  for f in "${NTFY_ENV_FILE:-}" /root/sourcelibrary/.env.production.local /data/scratch/sl/sourcelibrary/.env.production.local; do
    [ -n "$f" ] && [ -r "$f" ] || continue
    if [ -z "${NTFY_URL:-}" ]; then
      v=$(sed -n -E 's/^[[:space:]]*(export[[:space:]]+)?NTFY_URL=//p' "$f" | tail -n 1)
      v=${v%\"}; v=${v#\"}; v=${v%\'}; v=${v#\'}
      [ -n "$v" ] && NTFY_URL=$v
    fi
    if [ -z "${NTFY_TOKEN:-}" ]; then
      v=$(sed -n -E 's/^[[:space:]]*(export[[:space:]]+)?NTFY_TOKEN=//p' "$f" | tail -n 1)
      v=${v%\"}; v=${v#\"}; v=${v%\'}; v=${v#\'}
      [ -n "$v" ] && NTFY_TOKEN=$v
    fi
    break
  done
  return 0
}

NTFY_NOT_CONFIGURED='ntfy: NTFY_URL is not set (environment, NTFY_ENV_FILE or the box env file); this alarm was NOT sent (#1793)'

# Prints the topic URL. Without NTFY_URL: prints nothing, says so on stderr, returns 78.
ntfy_url() {
  ntfy_load_env
  if [ -n "${NTFY_URL:-}" ]; then
    printf '%s' "$NTFY_URL"
    return 0
  fi
  echo "$NTFY_NOT_CONFIGURED" >&2
  return 78
}

# scheme://host[:port] of a URL
ntfy_origin() { printf '%s' "$1" | cut -d/ -f1-3; }

ntfy_curl() {
  local url="" path=""
  case "${1:-}" in --url=*) url=${1#--url=}; shift ;; esac
  case "${1:-}" in --path=*) path=${1#--path=}; shift ;; esac
  local base
  ntfy_load_env   # here, not only inside ntfy_url: $(ntfy_url) is a subshell and would lose NTFY_TOKEN
  base=${NTFY_URL:-}
  if [ -z "$url" ]; then
    [ -n "$base" ] || { echo "$NTFY_NOT_CONFIGURED" >&2; return 78; }
    url=$base
  fi
  if [ -n "${NTFY_TOKEN:-}" ] && [ -n "$base" ] && [ "$(ntfy_origin "$url")" = "$(ntfy_origin "$base")" ]; then
    curl -H @<(printf 'Authorization: Bearer %s\n' "$NTFY_TOKEN") "$@" "$url$path"
  else
    curl "$@" "$url$path"
  fi
}

if [ "${BASH_SOURCE[0]}" = "$0" ]; then
  ntfy_curl "$@"
fi
