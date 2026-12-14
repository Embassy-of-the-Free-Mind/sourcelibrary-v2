#!/usr/bin/env bash
# PRIOR ART: scripts/lib/ntfy-send.mjs (node twin) — shell senders each ran their own curl.
# Usage: ntfy-send.sh <topic-url> <title> <priority> <tags> <message>
# <topic-url> may be "": the alarm topic from scripts/lib/ntfy.sh (NTFY_URL, token if set; #444).
# Appends "— src: <caller>@<host>" to the message and one JSONL line to the alarm log
# (ALARM_LOG, else /var/log/sourcelibrary/alarms.jsonl, else ~/.sourcelibrary/alarms.jsonl).
# Logging failure never fails the send. Exit status = curl's.
# Caller name: set NTFY_SRC=<script>.sh in the caller (a child process cannot see its parent script).
# Wake or quiet (#1431): to the alarm topic only with NTFY_WAKE=<class> for this call; else the quiet topic
# (scripts/lib/ntfy.sh says which classes and why).
topic=$1; title=$2; prio=${3:-default}; tags=${4:-}; msg=$5
# The repo copy first; the checkouts after it, so a copy of this file outside the repo still finds the lib.
for NTFY_LIB in "$(dirname "$(readlink -f "${BASH_SOURCE[0]}")")/../lib/ntfy.sh" /root/sourcelibrary/scripts/lib/ntfy.sh /data/scratch/sl/sourcelibrary/scripts/lib/ntfy.sh; do [ -f "$NTFY_LIB" ] && break; done
. "$NTFY_LIB" || { echo "ntfy-send.sh: scripts/lib/ntfy.sh not found; alarm not sent: $title" >&2; exit 1; }
ntfy_load_env
[ -n "$topic" ] || topic=$(ntfy_url)
src=${NTFY_SRC:-unknown-shell-caller}@$(hostname)
log_line=$(printf '{"at":"%s","src":"%s","topic":"%s","title":"%s","priority":"%s","wake":"%s"}' \
  "$(date -u +%FT%TZ)" "$src" "${topic##*/}" "$(printf %s "$title" | tr -d '"\\')" "$prio" "${NTFY_WAKE:-}")
for f in "${ALARM_LOG:-}" /var/log/sourcelibrary/alarms.jsonl "$HOME/.sourcelibrary/alarms.jsonl"; do
  [ -n "$f" ] || continue
  { mkdir -p "$(dirname "$f")" && printf '%s\n' "$log_line" >> "$f"; } 2>/dev/null && break
done
ntfy_curl --url="$topic" -fsS -m 15 -H "Title: $title" -H "Priority: $prio" ${tags:+-H "Tags: $tags"} -d "$msg
— src: $src" >/dev/null
