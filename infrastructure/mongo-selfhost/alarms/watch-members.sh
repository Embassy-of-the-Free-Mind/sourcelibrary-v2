#!/bin/bash
# Who watches the watchers: run hourly ON MAIN (not on a member). Pages when a member's own alarm run
# (alarms/check.sh, every 5 min from sl-alarms.timer) has stopped, failed, or cannot be read.
# Approved by Derek 2026-11-24 (#346, #724).
# PRIOR ART: alarms/check.sh runs on each member and cannot report its own timer stopping; the primary's
# member-down covers a member that is down, not one that is up with its alarms off. Nothing else reads the timers.
#
#   SL_DB_SERVERS=<file of "<member> <ssh address>" lines> watch-members.sh
# Crontab line on main (the live crontab is the source of truth; scripts/workers/crontab.production is its snapshot):
#   7 * * * * cd /root/sourcelibrary && [ -f infrastructure/mongo-selfhost/alarms/watch-members.sh ] && SL_DB_SERVERS=<file> flock -n /tmp/sl-db-alarm-watch.lock bash infrastructure/mongo-selfhost/alarms/watch-members.sh >> /var/log/sourcelibrary/db-alarm-watch.log 2>&1
# Pages once when it starts, every 6 h while it lasts, once when it clears. A member that looks bad is asked
# again after 90 s before it counts, so a restart in progress or one lost connection does not page.
# Dry run: ALARM_STATE=<scratch dir> NTFY=http://127.0.0.1:9/x ...; positive control: MAX_AGE_S=1.
set -uo pipefail
F=${SL_DB_SERVERS:?SL_DB_SERVERS=<file of "<member> <ssh address>" lines>}
ST=${ALARM_STATE:-/var/lib/sl-db-alarm-watch}; mkdir -p "$ST"
MAX=${MAX_AGE_S:-900}; REPEAT_H=${REPEAT_H:-6}; now=$(date +%s)
HERE=$(cd "$(dirname "$0")" && pwd)
NTFY_LIB=${NTFY_LIB:-$HERE/../../../scripts/lib/ntfy.sh}
# Wake (#1431): a member whose own alarms are off, or that main cannot reach, may be a database down that nothing
# else can page for, so this is class database-down (NTFY_WAKE on the call), as the Postgres pair watch is.
# Returns curl's status (-f: an HTTP error is a failure), so a firing that never reached ntfy is not remembered as paged.
notify() { bash "$NTFY_LIB" ${NTFY:+"--url=$NTFY"} -sf -m 20 -H "Title: database alarms: $2" -H "Priority: $1" -H "Tags: rotating_light" \
  -d "$3 — owner: self-hosted MongoDB (v3 #346), runbook infrastructure/mongo-selfhost/README.md, Alarms" >/dev/null; }
# one line from the member: its clock, the end of its last alarm run (0 = none since boot), the timer, the run's
# result, seconds since boot
probe() { ssh -n -o BatchMode=yes -o ConnectTimeout=10 "root@$1" 't=$(systemctl show sl-alarms.service -p ExecMainExitTimestamp --value); echo "$(date +%s) $([ -n "$t" ] && date -d "$t" +%s || echo 0) $(systemctl is-active sl-alarms.timer) $(systemctl show sl-alarms.service -p Result --value) $(cut -d. -f1 /proc/uptime)"' 2>/dev/null; }
verdict() { # verdict <member> <address> -> one line when something is wrong, nothing when fine
  local o; o=$(probe "$2")
  # shellcheck disable=SC2086
  set -- "$1" $o
  if [ -z "${2:-}" ]; then echo "$1 cannot be reached over ssh from main"
  elif [ "${4:-}" != active ]; then echo "$1: sl-alarms.timer is ${4:-unknown}"
  elif [ "$3" = 0 ] && [ "${6:-0}" -lt 600 ]; then :   # started under 10 min ago: the first run is due within 5
  elif [ "$3" = 0 ]; then echo "$1: no alarm run since it started $(( ${6:-0} / 60 )) min ago"
  elif [ $(( $2 - $3 )) -gt "$MAX" ]; then echo "$1: last alarm run $(( ($2 - $3) / 60 )) min ago"
  elif [ "${5:-}" != success ]; then echo "$1: last alarm run ended '${5:-unknown}'"; fi; }
bad=""; names=""; n=0
while read -r m a _; do
  case "$m" in sl-db-*) ;; *) continue ;; esac
  n=$(( n + 1 )); v=$(verdict "$m" "$a")
  [ -n "$v" ] && { sleep 90; v=$(verdict "$m" "$a"); }
  [ -n "$v" ] && { bad+="$v; "; names+="$m "; }
done < "$F"
[ "$n" -gt 0 ] || { bad="no member listed in the servers file; "; names="(no-members) "; }
f=$ST/members.firing
# An alarm pages once (#1654, Derek 2026-12-11): members.paged holds "<epoch the firing sounded> <member>...". A
# re-notify while every failing member is already in it is a repeat: NTFY_REPEAT_SINCE makes ntfy.sh send it at min.
# A member not in it sounds (and rewrites it). Cleared: both files go, so the next firing sounds.
p=$ST/members.paged
if [ -n "$bad" ]; then
  msg="a member's own alarms are not running, so its disk, cache, listener and backups are unwatched: ${bad}on the member: systemctl status sl-alarms.timer sl-alarms.service"
  # A member that recovered leaves the paged list at once, so its next failure sounds even while another stays down.
  if [ -f "$p" ] && read -r ps pm < "$p" && [[ "$ps" =~ ^[0-9]+$ ]]; then
    keep=""; for x in $pm; do case " $names " in *" $x "*) keep+="$x " ;; esac; done
    [ "$keep " = "$pm " ] || echo "$ps $keep" > "$p"
  fi
  if [ ! -f "$f" ] || [ $(( now - $(stat -c %Y "$f") )) -ge $(( REPEAT_H * 3600 )) ]; then
    rs=""
    if [ -f "$p" ] && read -r ps pm < "$p" && [[ "$ps" =~ ^[0-9]+$ ]]; then
      rs=$ps; for x in $names; do case " $pm " in *" $x "*) ;; *) rs="" ;; esac; done
    fi
    if NTFY_WAKE=database-down NTFY_REPEAT_SINCE=$rs notify 4 "not running" "$msg" && [ -z "$rs" ]; then echo "$now $names" > "$p"; fi
    echo "$msg" > "$f"
  fi
  echo "$(date -u +%FT%TZ) FIRING: $bad"
else
  [ -f "$f" ] && { NTFY_WAKE=database-down NTFY_CLEARED=1 notify 2 "running again" "was: $(cat "$f")"; rm -f "$f"; }
  rm -f "$p"
  echo "$(date -u +%FT%TZ) ok: $n members, every alarm run under $(( MAX / 60 )) min old"
fi
