#!/bin/bash
# PRIOR ART: scripts/workers/ci-queue-alarm.sh — same state-file pattern and ntfy sender; it pages when work has been
# QUEUED for 60 min, which on 2026-11-24 never fired: six of nine runners kept the queue moving, slowly, for 4.5 hours.
# Nothing watched a runner going offline or the job group's memory stall (searched "runners", "memory.pressure").
#
# CI-runner alarm (v3#952). Every 5 min from cron. Two checks, each pages the ntfy alarm topic ONCE when it starts
# and once (low) when it clears:
#   offline  a self-hosted runner of this repo has been offline at GitHub for CI_RUNNER_OFFLINE_MIN (30) minutes.
#            Names the runners. Needs `gh` logged in (cloudlayer has it; one box watching all nine is enough).
#            Three unreadable runs in a row page "check UNKNOWN" once.
#   stall    the job group (CI_RUNNER_SLICE, sourcelibrary.slice) spent more than CI_RUNNER_STALL_PCT (50) % of the
#            time fully stalled on memory (memory.pressure `full`, measured over each interval from its `total`
#            counter, so no reading is missed between runs) for CI_RUNNER_STALL_MIN (15) minutes straight. The page
#            names the group's biggest units by memory, so it says which runner or job holds it.
# Why: on 2026-11-24 the three cloudlayer runners were offline 4.5 h and the group stalled at 92 %; nothing paged.
#
# Cron (cloudlayer; infrastructure/cloudlayer-crontab):
#   */5 * * * * f=/data/scratch/sl/sourcelibrary/scripts/workers/ci-runner-alarm.sh; [ -x $f ] && $f >> /var/log/sourcelibrary/ci-runner-alarm.log 2>&1
# gex45 (stall only; cloudlayer already watches every runner at GitHub): the same line with `--stall-only`.
# Test (no runner touched, fixtures instead of GitHub and the slice): scripts/workers/ci-runner/test-alarm.sh
set -u
DRY=0; DO_OFF=1; DO_STALL=1
for a in "$@"; do case "$a" in
  --dry-run) DRY=1 ;; --stall-only) DO_OFF=0 ;; --offline-only) DO_STALL=0 ;;
  -h|--help) sed -n 2,22p "$0"; exit 0 ;; *) echo "unknown arg $a" >&2; exit 2 ;; esac; done
REPO=${CI_RUNNER_REPO:-Embassy-of-the-Free-Mind/sourcelibrary-v3}
OFF_MIN=${CI_RUNNER_OFFLINE_MIN:-30}
STALL_PCT=${CI_RUNNER_STALL_PCT:-50}
STALL_MIN=${CI_RUNNER_STALL_MIN:-15}
SLICE=${CI_RUNNER_SLICE:-sourcelibrary.slice}
PRESSURE=${CI_RUNNER_PRESSURE_FILE:-/sys/fs/cgroup/$SLICE/memory.pressure}
STATE=${CI_RUNNER_STATE:-/var/lib/sourcelibrary/ci-runner-alarm.state}
TOPIC=${CI_RUNNER_TOPIC:-}            # "" = the alarm topic, from scripts/lib/ntfy.sh (#444)
PREFIX=${CI_RUNNER_TITLE_PREFIX:-}    # tests: "TEST "
SEND=${CI_RUNNER_SEND:-$(dirname "$0")/ntfy-send.sh}
epoch=${CI_RUNNER_NOW:-$(date +%s)}; now=$(date -u -d "@$epoch" +%FT%TZ)
case "$(hostname)" in earthai-live) BOX=cloudlayer ;; earthai-l7a) BOX=l7a ;; *) BOX=$(hostname) ;; esac

# State: one "key value..." per line.
declare -A S=()
[ -f "$STATE" ] && while read -r k v; do [ -n "$k" ] && S[$k]=$v; done < "$STATE"
get() { echo "${S[$1]:-${2:-}}"; }
save() { [ $DRY = 1 ] && return 0; mkdir -p "$(dirname "$STATE")"; local t; t=$(mktemp "$STATE.XXXXXX"); for k in "${!S[@]}"; do echo "$k ${S[$k]}"; done | sort > "$t"; mv "$t" "$STATE"; }
page() {  # $1 title, $2 prio, $3 tag, $4 msg -> 0 if sent (or dry run)
  local title="$PREFIX$1"
  if [ $DRY = 1 ]; then echo "$now DRY RUN, would page ($2): $title — $4"; return 0; fi
  if NTFY_SRC=ci-runner-alarm.sh "$SEND" "$TOPIC" "$title" "$2" "$3" "$4"; then echo "$now paged: $title"; return 0; fi
  echo "$now ntfy send FAILED: $title (state kept so the next run retries)"; return 1
}

# ---- offline at GitHub
if [ $DO_OFF = 1 ]; then
  one=$(mktemp); trap 'rm -f "$one"' EXIT
  if [ -n "${CI_RUNNER_FIXTURE:-}" ]; then cat "$CI_RUNNER_FIXTURE" > "$one"; rc=$?
  else gh api --paginate "repos/$REPO/actions/runners?per_page=100" --jq '.runners[] | "\(.name) \(.status) \(.busy)"' > "$one"; rc=$?; fi
  if [ $rc != 0 ]; then
    fails=$(( $(get off_fails 0) + 1 )); S[off_fails]=$fails
    echo "$now offline: runner list unreadable ($fails in a row)"
    if [ "$fails" -ge 3 ] && [ "$(get off_unknown_paged 0)" = 0 ]; then
      page "CI runner check UNKNOWN" high warning "gh api could not list $REPO's self-hosted runners from $BOX for $fails runs (15 min). Treat as not-clear until checked (v3#952)." && S[off_unknown_paged]=1
    fi
  else
    if [ "$(get off_unknown_paged 0)" = 1 ]; then page "CI runner check readable again" low white_check_mark "The runner list reads again from $BOX." && S[off_unknown_paged]=0; fi
    S[off_fails]=0
    long=""; total=0; online=0
    declare -A SEEN=()
    while read -r name status busy; do
      [ -n "$name" ] || continue; total=$((total+1)); SEEN[$name]=1
      if [ "$status" = online ]; then online=$((online+1)); unset "S[off_since_$name]"; continue; fi
      since=$(get "off_since_$name" "$epoch"); S[off_since_$name]=$since
      mins=$(( (epoch - since) / 60 )); [ "$mins" -ge "$OFF_MIN" ] && long="$long${long:+, }$name (${mins} min)"
    done < "$one"
    for k in "${!S[@]}"; do case "$k" in off_since_*) [ -n "${SEEN[${k#off_since_}]:-}" ] || unset "S[$k]" ;; esac; done
    echo "$now offline: $online of $total online${long:+; offline past ${OFF_MIN} min: $long}"
    if [ -n "$long" ] && [ "$(get off_paged 0)" = 0 ]; then
      page "CI runners offline: $(echo "$long" | sed -E 's/ \([0-9]+ min\)//g')" high rotating_light \
        "Offline at GitHub for over ${OFF_MIN} min: $long. $online of $total self-hosted runners online, so PR checks queue. A stalled runner and the commands that clear it: scripts/workers/ci-runner/README.md (v3#952)." && S[off_paged]=1
    elif [ -z "$long" ] && [ "$(get off_paged 0)" = 1 ]; then
      page "CI runners back online" low white_check_mark "$online of $total self-hosted runners online at GitHub." && S[off_paged]=0
    fi
  fi
fi

# ---- memory stall of the job group
if [ $DO_STALL = 1 ]; then
  tot=$(awk '$1=="full" {for (i=2;i<=NF;i++) if ($i ~ /^total=/) {sub("total=","",$i); print $i}}' "$PRESSURE" 2>/dev/null)
  if [ -z "$tot" ]; then
    echo "$now stall: $PRESSURE unreadable"
  else
    last_t=$(get stall_last_total ""); last_e=$(get stall_last_epoch "")
    S[stall_last_total]=$tot; S[stall_last_epoch]=$epoch
    if [ -n "$last_t" ] && [ -n "$last_e" ] && [ "$epoch" -gt "$last_e" ] && [ "$tot" -ge "$last_t" ]; then
      dt=$((epoch - last_e))
      pct=$(( (tot - last_t) / (dt * 10000) ))     # total is in microseconds: share % = Δµs / (Δs × 10^4)
      [ "$pct" -gt 100 ] && pct=100
      if [ "$pct" -gt "$STALL_PCT" ]; then
        since=$(get stall_since 0); [ "$since" = 0 ] && since=$last_e; S[stall_since]=$since
      else
        S[stall_since]=0
      fi
      since=$(get stall_since 0); over=0; [ "$since" != 0 ] && over=$(( (epoch - since) / 60 ))
      note=""; [ "$since" != 0 ] && note="; above ${STALL_PCT}% for ${over} min"
      echo "$now stall: $SLICE full ${pct}% over the last ${dt}s$note"
      if [ "$since" != 0 ] && [ "$over" -ge "$STALL_MIN" ] && [ "$(get stall_paged 0)" = 0 ]; then
        big=$(for d in /sys/fs/cgroup/$SLICE/*/; do [ -f "$d/memory.current" ] && echo "$(( $(cat "$d/memory.current") >> 20 )) $(basename "$d")"; done 2>/dev/null \
              | sort -rn | head -4 | awk '{n=$2; sub(/^actions\.runner\.[^.]*\./,"runner ",n); printf "%s%s %.1f GB", (NR>1?", ":""), n, $1/1024}')
        page "Job group memory stall on $BOX: ${pct}% for ${over} min" high warning \
          "$SLICE spent ${pct}% of the last interval fully stalled on memory, above ${STALL_PCT}% for ${over} min. Biggest: ${big:-unreadable}. Runner leftovers: scripts/workers/ci-runner/README.md (v3#952)." && S[stall_paged]=1
      elif [ "$since" = 0 ] && [ "$(get stall_paged 0)" = 1 ]; then
        page "Job group memory stall on $BOX cleared" low white_check_mark "$SLICE full stall ${pct}% over the last ${dt}s." && S[stall_paged]=0
      fi
    else
      echo "$now stall: first reading (or counter reset); next run measures"
    fi
  fi
fi
save
