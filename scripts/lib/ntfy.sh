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
#
# WAKE OR QUIET (#1431, Derek 2026-12-11; node twin: scripts/lib/ntfy-send.mjs, which has the full note). A post to
# the alarm topic itself (no --path=, and no --url= or --url= the alarm topic) wakes the phone only when the CALL
# names one of WAKE_CLASSES in NTFY_WAKE, set for that one call:   NTFY_WAKE=database-down bash ntfy.sh -d ...
# NTFY_WAKE=summary keeps it on the alarm topic at low at most; NTFY_CLEARED=1 with a wake class does the same for
# an all-clear. Anything else goes to the quiet topic (NTFY_QUIET_URL, else NTFY_URL-quiet), which the morning
# digest reads. An env variable, not an option, so an older copy of this file on a box (which ignores it) still
# sends the alarm, to the alarm topic, instead of handing curl an option it does not know.
#
# AN ALARM PAGES ONCE (#1654; node twin ntfy-send.mjs pageOnceApply, marker in alarm-streak.mjs). A sender that knows
# its alarm already sounded and has not cleared sets NTFY_REPEAT_SINCE=<epoch seconds of the first firing> for that
# one call. A wake post that stays on the alarm topic, not an all-clear, with "Priority: high" (or 4) then goes out at
# min with a marker line on its -d body. Without NTFY_REPEAT_SINCE (or one that is not epoch seconds), and for every
# other post, nothing changes. The helper never decides what a repeat is. Kill switch: NTFY_PAGE_ONCE=0.

WAKE_CLASSES="reader-down database-down security-canary"   # twins: ntfy-send.mjs, src/lib/ntfy.ts
SILENT_MAIN_CLASSES="summary"

ntfy_load_env() {
  [ -n "${NTFY_URL:-}" ] && [ -n "${NTFY_TOKEN:-}" ] && [ -n "${NTFY_QUIET_URL+x}" ] && return 0
  local f v url_from_env=${NTFY_URL:-}
  for f in "${NTFY_ENV_FILE:-}" /root/sourcelibrary/.env.production.local /data/scratch/sl/sourcelibrary/.env.production.local; do
    [ -n "$f" ] && [ -r "$f" ] || continue
    if [ -z "${NTFY_QUIET_URL:-}" ] && [ -z "$url_from_env" ]; then   # a stand-in NTFY_URL keeps its own -quiet
      v=$(sed -n -E 's/^[[:space:]]*(export[[:space:]]+)?NTFY_QUIET_URL=//p' "$f" | tail -n 1)
      v=${v%\"}; v=${v#\"}; v=${v%\'}; v=${v#\'}
      NTFY_QUIET_URL=$v
    fi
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

# The quiet topic url (#1431): NTFY_QUIET_URL, else NTFY_URL-quiet; nothing without NTFY_URL.
ntfy_quiet_url() {
  ntfy_load_env
  if [ -n "${NTFY_QUIET_URL:-}" ]; then printf '%s' "$NTFY_QUIET_URL"
  elif [ -n "${NTFY_URL:-}" ]; then printf '%s-quiet' "$NTFY_URL"; fi
}

# ntfy_in_list <word> <space-separated list>
ntfy_in_list() { case " $2 " in *" $1 "*) return 0 ;; esac; return 1; }

# Rewrites the curl arguments in NTFY_ARGS for a repeat (#1654): Priority -> min, the marker on the -d body.
ntfy_page_once() {
  local since=${NTFY_REPEAT_SINCE:-} now i n=${#NTFY_ARGS[@]} pi="" di="" a v was h age at
  [ "${NTFY_PAGE_ONCE:-1}" = 0 ] && return 0
  [[ "$since" =~ ^[0-9]{9,10}$ ]] || return 0
  now=$(date +%s); [ "$since" -le $((now + 60)) ] || return 0
  for ((i = 0; i < n; i++)); do
    a=${NTFY_ARGS[i]}
    case "$a" in
      -H|--header)
        v=${NTFY_ARGS[i+1]:-}
        if [[ "$v" =~ ^[[:space:]]*[Pp][Rr][Ii][Oo][Rr][Ii][Tt][Yy][[:space:]]*:[[:space:]]*([^[:space:]]*) ]]; then
          case "${BASH_REMATCH[1],,}" in 4|high) pi=$((i + 1)); was=${BASH_REMATCH[1]} ;; *) return 0 ;; esac
        fi
        i=$((i + 1)) ;;
      -d|--data|--data-raw|--data-binary) v=${NTFY_ARGS[i+1]:-}; [ "$a" != --data-raw ] && [ "${v:0:1}" = @ ] && return 0; di=$((i + 1)); i=$((i + 1)) ;;
    esac
  done
  [ -n "$pi" ] && [ -n "$di" ] || return 0
  at=$(date -u -d "@$since" +%Y-%m-%dT%H:%MZ 2>/dev/null || date -u -r "$since" +%Y-%m-%dT%H:%MZ 2>/dev/null) || return 0
  [ -n "$at" ] || return 0
  h=$(( (now - since) / 3600 ))   # whole hours; the node twin rounds the same way (alarm-streak.mjs repeatMarker)
  if [ "$h" -ge 48 ]; then age="$((h / 24)) d"; elif [ $((now - since)) -lt 3600 ]; then age="under 1 h"; else age="$(( (now - since + 1800) / 3600 )) h"; fi
  NTFY_ARGS[pi]="Priority: min"
  NTFY_ARGS[di]="${NTFY_ARGS[di]}"$'\n'"— page-once (#1431): repeat, standing since $at ($age), was $was; quiet while it keeps firing, sounds again after it clears"
  return 0
}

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
  # wake or quiet (#1431): only a post to the alarm topic itself is moved
  if [ -z "$path" ] && [ "$url" = "$base" ]; then
    local cls=${NTFY_WAKE:-} cap=0 q
    if ntfy_in_list "$cls" "$WAKE_CLASSES"; then [ -n "${NTFY_CLEARED:-}" ] && cap=1
    elif [ -n "$cls" ] && ntfy_in_list "$cls" "$SILENT_MAIN_CLASSES"; then cap=1
    else q=$(ntfy_quiet_url); [ -n "$q" ] && url=$q
    fi
    if [ "$cap" = 1 ]; then # Priority no louder than low; none given means default, so low is added
      local a prev="" seen=0 out=()
      for a in "$@"; do
        if [ "$prev" = "-H" ] && [[ "${a,,}" == priority:* ]]; then
          seen=1
          case "$(printf '%s' "${a#*:}" | tr -d ' ' | tr '[:upper:]' '[:lower:]')" in min|1|low|2) ;; *) a="Priority: 2" ;; esac
        fi
        out+=("$a"); prev=$a
      done
      [ "$seen" = 1 ] || out=(-H "Priority: 2" "${out[@]}")
      set -- "${out[@]}"
    elif ntfy_in_list "$cls" "$WAKE_CLASSES" && [ -n "${NTFY_REPEAT_SINCE:-}" ]; then
      local -a NTFY_ARGS=("$@")
      ntfy_page_once   # an alarm pages once (#1654)
      set -- "${NTFY_ARGS[@]}"
    fi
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
