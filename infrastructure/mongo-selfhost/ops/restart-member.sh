#!/bin/bash
# Restart ONE member of the set for a waiting kernel or library update (#346; README "Patching").
# Run from a box that can ssh to the members (main):
#   restart-member.sh <ssh target of the member>          e.g. root@<private address>
#   DRY=1 restart-member.sh <ssh target>                  runs the checks and stops before changing anything
# Order for a rolling restart: the hidden member, then the other secondary, then `rs.stepDown(600)` on the
# primary and this script on it once it is SECONDARY. 600, not 60: this script waits up to 5 minutes for the
# alarm boundary, and after 60 s the higher-priority member takes the primary back (it checks again just before
# the restart and refuses if so). The restart clears the 600 s; the member retakes the primary once caught up.
# Never two at once: this refuses unless all three members are healthy, and refuses a PRIMARY.
# PRIOR ART: none. README "Patching" described the order in prose; the first rolling restart (2026-11) is the
# run this script was written for.
# It sets the member's alarm quiet window (alarms/check.sh), restarts just after a 5-minute alarm run so the
# other members' checks see the member back before they run again, and waits until the member is SECONDARY,
# under 5 s behind, with mongot SERVING. Prints timings; no password or address.
set -uo pipefail
T=${1:?ssh target of the member}
sshm() { ssh -n -o BatchMode=yes -o ConnectTimeout=8 "$T" "$@"; }
Q='timeout 40 mongosh --quiet "mongodb://127.0.0.1:27017/?directConnection=true" --eval "db.getSiblingDB(\"admin\").auth(\"monitor\", fs.readFileSync(\"/etc/sl-mongo/monitor.pw\",\"utf8\").trim()); void 0" --eval "const s=db.adminCommand({replSetGetStatus:1}); const me=s.members.find(m=>m.self), p=s.members.find(m=>m.stateStr==\"PRIMARY\"); print(me.stateStr+\" \"+(p?Math.round((p.optimeDate-me.optimeDate)/1000):999)+\" \"+s.members.filter(m=>m.health==1&&[\"PRIMARY\",\"SECONDARY\"].includes(m.stateStr)).length)" 2>/dev/null | tail -1'
state() { sshm "$Q" 2>/dev/null; }
log() { echo "$(date -u +%T) $*"; }
M=$(sshm 'hostname -s') || { echo "cannot reach the member"; exit 2; }
PRE=$(state); log "$M before: ${PRE:-no answer} (state, seconds behind, healthy members)"
# shellcheck disable=SC2086
set -- $PRE
[ "${1:-}" = SECONDARY ] || { log "REFUSED: $M is ${1:-unreachable}, not SECONDARY (step a primary down first)"; exit 3; }
[ "${3:-0}" = 3 ] || { log "REFUSED: only ${3:-0} of 3 members healthy"; exit 3; }
[ "${2:-999}" -le 10 ] || { log "REFUSED: $M is ${2} s behind"; exit 3; }
log "kernel running $(sshm 'uname -r'), newest installed $(sshm 'ls -v /boot/vmlinuz-* | tail -1 | sed s#/boot/vmlinuz-##'), $(sshm 'uptime -p')"
[ "${DRY:-0}" = 1 ] && { log "DRY=1: every check passed; $M would be restarted now. Nothing was changed."; exit 0; }
# 20-40 s past a 5-minute boundary: the alarm timers fire on the boundary
while :; do s=$(( $(date +%s) % 300 )); [ "$s" -ge 20 ] && [ "$s" -le 40 ] && break; sleep 5; done
# the wait above can last 5 minutes: a stepped-down primary may have taken the role back by priority meanwhile
NOW=$(state)
# shellcheck disable=SC2086
set -- ${NOW:-none 999 0}
{ [ "$1" = SECONDARY ] && [ "$3" = 3 ]; } || { log "REFUSED at the last check: $M is now '$NOW' (state, seconds behind, healthy members). Nothing was changed. For the primary use rs.stepDown(600)."; exit 3; }
sshm 'echo $(( $(date +%s) + 900 )) > /var/lib/sl-alarms/quiet-until'
T0=$(date +%s); log "restarting $M (its own alarms quiet for 15 min)"
sshm 'systemctl reboot' 2>/dev/null
sleep 15
until sshm true 2>/dev/null; do sleep 4; [ $(( $(date +%s) - T0 )) -gt 600 ] && { log "FAILED: $M not reachable 10 min after the restart"; exit 4; }; done
log "ssh back after $(( $(date +%s) - T0 )) s; kernel now $(sshm 'uname -r')"
while :; do S=$(state)
  # shellcheck disable=SC2086
  set -- ${S:-none 999 0}
  MT=$(sshm 'curl -s -m 4 127.0.0.1:8080/health' 2>/dev/null | grep -o -w SERVING)
  if [ "$1" = SECONDARY ] && [ "$2" -le 5 ] && [ "$3" = 3 ] && [ "$MT" = SERVING ]; then break; fi
  [ $(( $(date +%s) - T0 )) -gt 900 ] && { log "FAILED: after 15 min $M is '$S', mongot '${MT:-not serving}'"; exit 5; }
  sleep 5; done
log "$M healthy after $(( $(date +%s) - T0 )) s: $S, mongot SERVING"
log "enabled units: $(sshm 'for u in mongod mongot pbm-agent haproxy sl-alarms.timer sl-reverse-record sl-reverse-apply sl-follower-record sl-follower-apply sl-backup-daily.timer sl-backup-fallback.timer; do [ "$(systemctl is-enabled $u 2>/dev/null)" = enabled ] && echo -n "$u=$(systemctl is-active $u) "; done')"
log "failed units: $(sshm 'systemctl --failed --no-legend --plain | awk "{print \$1}" | tr "\n" " "') | restart still needed: $(sshm '[ -f /var/run/reboot-required ] && echo yes || echo no') | services waiting: $(sshm 'needrestart -b 2>/dev/null | grep -c NEEDRESTART-SVC')"
sshm 'rm -f /var/lib/sl-alarms/quiet-until'
log "DONE $M (quiet window removed). Wait for this line before the next member."
