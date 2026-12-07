#!/bin/bash
# PRIOR ART: none — searched scripts/workers, scripts/maintenance, infrastructure/ for "runner", "HOOK_JOB", "cgroup.procs";
# disk-steward.sh cleans what a killed CI run leaves on DISK (/tmp mongo-mem-*, tarballs), nothing ended its PROCESSES.
#
# End what a CI job left behind inside ONE self-hosted runner unit's cgroup (v3#952).
#
# Why: the runner units are installed with KillMode=process (the runner's own svc.sh template), so when a job is
# cancelled, times out, or its Runner.Worker dies under memory pressure, the job's `next build` and `npm ci` processes
# stay alive inside the unit and keep their memory. On 2026-11-24 two of them (7.6 h and 10.6 h old, ~4.3 GB) plus the
# next jobs' `npm ci` filled cloudlayer's sourcelibrary.slice; every runner stopped answering GitHub for 4.5 hours.
#
# Scope: only the processes in the named unit's own cgroup (and its sub-cgroups). Nothing is ever matched by name across
# the box: other work runs in the same slice.
#
# Two modes:
#   reap.sh hook            run by the runner after every job (ACTIONS_RUNNER_HOOK_JOB_COMPLETED, set by the unit
#                           drop-in). Ends every process in the unit except this hook's own ancestors (runsvc.sh,
#                           RunnerService.js, Runner.Listener, Runner.Worker), itself and its children, and a runner
#                           self-update script. The unit is found from /proc/self/cgroup.
#   reap.sh idle-all        `idle` for every loaded actions.runner.*.service (what the timer runs).
#   reap.sh idle <unit>     the second net, from the ci-runner-reap timer (root). Only while the unit runs no job (no
#                           Runner.Worker in it): ends every process older than REAP_MIN_AGE (300 s) that does not descend
#                           from the unit's MainPID. Catches what a job left when the hook never ran (the Worker itself
#                           was killed, or GitHub gave the job up while the box was stalled).
# Options: --dry-run (list, end nothing).  Kill: SIGTERM, REAP_GRACE (10 s), then SIGKILL; each pid is re-checked
# (same start time, still in the cgroup) before every signal, so a reused pid is never hit.
# Log: one line per process ended, to stdout (in hook mode this is the job log's "Complete runner" step) and journald
# (tag ci-runner-reap).
set -u
MODE=${1:-}; shift || true
UNIT=""; DRY=0
for a in "$@"; do case "$a" in --dry-run) DRY=1 ;; -*) echo "unknown option $a" >&2; exit 2 ;; *) UNIT=$a ;; esac; done
MIN_AGE=${REAP_MIN_AGE:-300}
GRACE=${REAP_GRACE:-10}
CGROOT=${REAP_CGROOT:-/sys/fs/cgroup}

say() { echo "ci-runner-reap: $*"; command -v logger >/dev/null && logger -t ci-runner-reap -- "$*" 2>/dev/null; return 0; }

case "$MODE" in
  idle-all)
    for u in $(systemctl list-units --plain --no-legend --state=active 'actions.runner.*.service' | awk '{print $1}'); do
      "$0" idle "$u" $( [ $DRY = 1 ] && echo --dry-run )
    done
    exit 0 ;;
  hook)
    cg=$(awk -F: '$1=="0"{print $3}' /proc/self/cgroup)
    case "$cg" in */actions.runner.*.service*) cg=${cg%%.service*}.service ;; *) say "hook: not inside a runner unit ($cg); nothing to do"; exit 0 ;; esac
    UNIT=${cg##*/} ;;
  idle)
    [ -n "$UNIT" ] || { echo "usage: reap.sh idle <unit> [--dry-run]" >&2; exit 2; }
    cg=$(systemctl show -p ControlGroup --value "$UNIT" 2>/dev/null)
    [ -n "$cg" ] || { say "idle $UNIT: unit not running; nothing to do"; exit 0; } ;;
  *) sed -n 2,30p "$0"; exit 2 ;;
esac
dir=$CGROOT$cg
[ -d "$dir" ] || { say "$UNIT: no cgroup at $dir"; exit 0; }

# pid -> "ppid starttime" for every process in the unit (sub-cgroups included)
declare -A PPID_OF START_OF
for p in $(find "$dir" -name cgroup.procs -exec cat {} + 2>/dev/null); do
  st=$(cat /proc/$p/stat 2>/dev/null) || continue
  st=${st##*) }                       # fields after "(comm) ": state ppid ... ; starttime is field 22 overall = 20th here
  set -- $st
  PPID_OF[$p]=$2; START_OF[$p]=${20}
done
CLK=$(getconf CLK_TCK); UP=$(awk '{print int($1)}' /proc/uptime)
age_of() { echo $(( UP - ${START_OF[$1]} / CLK )); }
args_of() { tr '\0' ' ' < /proc/$1/cmdline 2>/dev/null | cut -c1-140; }
descends_from() {  # $1 pid, $2 ancestor: walk ppid (through processes outside the cgroup too)
  local p=$1 n=0
  while [ "$p" -gt 1 ] && [ $n -lt 64 ]; do
    [ "$p" = "$2" ] && return 0
    p=$(awk '{s=$0; sub(/^.*\) /,"",s); split(s,f," "); print f[2]}' /proc/$p/stat 2>/dev/null) || return 1
    [ -n "$p" ] || return 1; n=$((n+1))
  done
  return 1
}
is_updater() { case "$(args_of "$1")" in *_update.sh*|*selfupdate*|*SelfUpdate*) return 0 ;; esac; return 1; }

declare -a VICTIMS=()
if [ "$MODE" = hook ]; then
  # Ancestors of this hook: kept. The nearest one named Runner.Worker is the job; the topmost one inside the unit's
  # cgroup is the unit's main process (runsvc.sh). Ended: what descends from the Worker (the job's own processes),
  # and what descends from neither (orphans an earlier job left, reparented to init). Kept: anything else under the
  # main process (the runner's own service processes), this hook and its children.
  me=$$; worker=""; main=""
  declare -A KEEP=()
  p=$me
  while [ -n "$p" ] && [ "$p" -gt 1 ]; do
    KEEP[$p]=1
    [ -n "${PPID_OF[$p]:-}" ] && main=$p
    [ -z "$worker" ] && [ "$(cat /proc/$p/comm 2>/dev/null)" = Runner.Worker ] && worker=$p
    p=$(awk '{s=$0; sub(/^.*\) /,"",s); split(s,f," "); print f[2]}' /proc/$p/stat 2>/dev/null) || break
  done
  for p in "${!PPID_OF[@]}"; do
    [ -n "${KEEP[$p]:-}" ] && continue
    descends_from "$p" "$me" && continue
    is_updater "$p" && continue
    if [ -n "$worker" ] && descends_from "$p" "$worker"; then VICTIMS+=("$p"); continue; fi
    [ -n "$main" ] && descends_from "$p" "$main" && continue
    VICTIMS+=("$p")
  done
else
  for p in "${!PPID_OF[@]}"; do
    case "$(cat /proc/$p/comm 2>/dev/null)" in Runner.Worker) say "idle $UNIT: a job is running (Runner.Worker $p); nothing to do"; exit 0 ;; esac
  done
  main=$(systemctl show -p MainPID --value "$UNIT")
  # No main process (the unit is starting, or between a failure and its Restart=): nothing can be told apart from
  # the runner's own processes, and without this the Listener itself would count as an orphan once 300 s old.
  case "$main" in ''|0) say "idle $UNIT: no main process right now; nothing to do"; exit 0 ;; esac
  [ -n "${PPID_OF[$main]:-}" ] || { say "idle $UNIT: main process $main is not in the unit's cgroup; nothing to do"; exit 0; }
  for p in "${!PPID_OF[@]}"; do
    [ "$p" = "$main" ] && continue
    descends_from "$p" "$main" && continue
    is_updater "$p" && continue
    [ "$(age_of "$p")" -ge "$MIN_AGE" ] || continue
    VICTIMS+=("$p")
  done
fi

if [ ${#VICTIMS[@]} -eq 0 ]; then say "$MODE $UNIT: no leftover processes"; exit 0; fi
total=0
for p in "${VICTIMS[@]}"; do
  rss=$(awk '/^VmRSS/{print int($2/1024)}' /proc/$p/status 2>/dev/null); total=$((total + ${rss:-0}))
  say "$MODE $UNIT: $( [ $DRY = 1 ] && echo would end || echo ending ) pid $p age $(age_of "$p")s rss ${rss:-?}MB: $(args_of "$p")"
done
[ $DRY = 1 ] && { say "$MODE $UNIT: dry run, ${#VICTIMS[@]} process(es), ${total} MB, nothing ended"; exit 0; }

same() {  # still the process we listed: same start time, still in this unit's cgroup
  local pid=$1 st; st=$(cat /proc/$pid/stat 2>/dev/null) || return 1; st=${st##*) }; set -- $st
  [ "${20}" = "${START_OF[$pid]}" ] && grep -qF "${cg}" /proc/$pid/cgroup 2>/dev/null
}
for p in "${VICTIMS[@]}"; do same "$p" && kill -TERM "$p" 2>/dev/null; done
for _ in $(seq "$GRACE"); do
  left=0; for p in "${VICTIMS[@]}"; do same "$p" && left=1; done
  [ $left = 0 ] && break; sleep 1
done
killed=0
for p in "${VICTIMS[@]}"; do same "$p" && { kill -KILL "$p" 2>/dev/null; killed=$((killed+1)); }; done
say "$MODE $UNIT: ended ${#VICTIMS[@]} process(es), ${total} MB ($killed needed SIGKILL)"
exit 0
