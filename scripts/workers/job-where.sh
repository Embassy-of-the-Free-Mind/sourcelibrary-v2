#!/usr/bin/env bash
# Which job box should take the next job? Run from the LAPTOP: it is the only machine that reaches all three
# (#6358, #6076). On a job box it asks the others through the box mesh instead (box.sh, #6360).
# Asks each box for `claude-job.sh where`, reads every account's Claude limits, and names the box to use.
#
#   scripts/workers/job-where.sh
#   SL_JOB_BOXES="main=root@203.0.113.3 cloudlayer=root@203.0.113.4" scripts/workers/job-where.sh
#
# Why: on 2026-10-09 the main box sat at load 17 on 16 cores with its root disk 86% full while cloudlayer
# ran no jobs at all. Nothing told a dispatching session where there was room.
# A box is skipped when it is not ready (no Claude login, no gh login, no env file), has under 4 GB of
# memory or 15 GB of job disk free, has under 15% of its root disk free (claude-job.sh refuses there, #6223), has a 5-minute load above 1.5 per core, or does not answer. The load
# ceiling came on 2026-10-15: main ran 42 model processes at load 50 on 16 cores (3.1 per core) and this
# script still called it "ok".
# Since #70 each box applies the root-disk and load lines itself and says so in `where` (ready=no:root-NNpct-free,
# load-N.NN-per-core), which is what box.sh pick and the spare lane read. The same two tests stay here for a box whose
# installed wrapper is older, and so MIN_ROOT_FREE_PCT and MAX_LOAD_PER_CORE set on this machine still count.
#
# Headroom (#6751): Claude jobs are bound by the box account's 5-hour and weekly windows, not its CPU. On
# 2026-10-15 main and l7a sat at their 5-hour ceilings while cloudlayer idled with ~43% of its week about to
# lapse. So a box is also skipped when its account's 5-hour window is >= 80% or its week >= 90%, and the
# rest are ranked by the week's allowance left per hour to its reset (hours floored at 12): the account
# with the most to spend, soonest, goes first. Load per core breaks ties. "unused" is the week the account
# would leave on the table at its current pace. Limits come from Mongo ops_reports `claude-limits:latest`
# (published by spare-lane.py on main), else this machine's /root/.claude-limits/latest.json; the box ->
# account map comes from each box's `where` (account=), else the logins in JOB-HOSTS.md.
# Logins (#931): a box's extra Claude logins (`where` logins=) are rows of their own, `<box>+<name>`, scored on their
# own account; the box's other reasons skip them too. The winning login's `use:` line carries JOB_CLAUDE_HOME (ssh) or a
# `Claude-home:` brief header (mesh). An account not read for STALE_MIN (120) minutes prints as stale and ranks last.
set -u
BOXES=${SL_JOB_BOXES:-"main=root@203.0.113.3 cloudlayer=root@203.0.113.4 l7a=root@203.0.113.2 gex45=root@203.0.113.5"}
MIN_MEM_MB=${MIN_MEM_MB:-4096}; MIN_DISK_GB=${MIN_DISK_GB:-15}; MIN_ROOT_FREE_PCT=${MIN_ROOT_FREE_PCT:-15}; MAX_LOAD_PER_CORE=${MAX_LOAD_PER_CORE:-1.5}
MAX_SESSION_PCT=${MAX_SESSION_PCT:-80}; MAX_WEEK_PCT=${MAX_WEEK_PCT:-90}; STALE_MIN=${STALE_MIN:-120}
DRAIN_WEEK_PCT=${DRAIN_WEEK_PCT:-99}  # an account whose reserve Derek released this week (`where` drain=, #1949)
# Used only while a box's installed wrapper predates `account=` in `where` (logins change: check JOB-HOSTS.md).
DEFAULT_ACCOUNTS="main=account@example.com cloudlayer=account@example.com l7a=derek@sourcelibrary.org"

# The shared limits doc. The env file lives in the main checkout, not in a worktree.
here=$(cd "$(dirname "$0")" && pwd); limits=""
# macOS has no `timeout`: without this guard the pull never ran on the laptop and every box ranked by load only.
tmo() { if command -v timeout >/dev/null; then timeout "$@"; elif command -v gtimeout >/dev/null; then gtimeout "$@"; else shift; "$@"; fi; }
# Tests: JOB_WHERE_LIMITS names the only meter file to read (no Mongo pull), JOB_WHERE_ASK a command that answers
# `<cmd> <box>` with that box's `where` line.
[ -n "${JOB_WHERE_LIMITS:-}" ] || for root in "$(git -C "$here" rev-parse --show-toplevel 2>/dev/null)" "$(cd "$(git -C "$here" rev-parse --git-common-dir 2>/dev/null)/.." 2>/dev/null && pwd)"; do
  [ -n "$root" ] && [ -s "$root/.env.production.local" ] || continue
  limits=$(cd "$root" && tmo 60 node --env-file=.env.production.local "$here/claude-limits-share.mjs" pull 2>/dev/null) && break
done
# One line per account: email session% week% hours-to-week-reset unused% score age-min fresh|stale. On a job box
# the meter copied every 5 min (box.sh push-limits) is usually fresher than Mongo's (every 30): take the newer,
# account by account. A reading older than STALE_MIN (120) minutes prints as stale and scores as unknown (#931).
acct_table=$(printf '%s' "$limits" | STALE_MIN="$STALE_MIN" JOB_WHERE_LIMITS="${JOB_WHERE_LIMITS:-}" python3 -c '
import json, sys, os, datetime as dt
def t(s):
    try: return dt.datetime.fromisoformat(s.replace("Z", "+00:00"))
    except Exception: return None
docs = []
files = [os.environ["JOB_WHERE_LIMITS"]] if os.environ.get("JOB_WHERE_LIMITS") else ["/root/.claude-limits/latest.json", os.path.expanduser("~/.claude-limits/latest.json")]
for src in [sys.stdin] + files:
    try: docs.append(json.load(src if src is sys.stdin else open(src)))
    except Exception: pass
docs = [d for d in docs if t(d.get("checked_at") or "")]
if not docs: sys.exit(0)
now = dt.datetime.now(dt.timezone.utc)
# Each account from the doc that read IT most recently (#931): the poll stamps every account, and one account can
# go blind (a lapsed token) while the rest of the doc is fresh. On 2026-11-24 account@example.com read 67% from a
# 07:00Z poll at 22:00Z, through its weekly reset, while the account stood at 0%.
best = {}
for d in docs:
    for a in d.get("accounts", []):
        if not a.get("ok") or not a.get("email"): continue
        at = t(a.get("checked_at") or "") or t(d["checked_at"])
        e = a["email"].lower()
        if e not in best or at > best[e][0]: best[e] = (at, a)
stale_min = float(os.environ.get("STALE_MIN") or 120)
for e, (at, a) in best.items():
    age = (now - at).total_seconds() / 60
    l = {x["key"]: x for x in a.get("limits", [])}
    s, w = l.get("session:all") or {}, l.get("weekly_all:all")
    if not w: continue
    r0 = t(w.get("resets_at") or "")
    # An old reading is not a reading: shown as stale, scored as unknown. So is one taken before its own weekly
    # reset, whatever its stamp: an older copy of the share dropped the per-account checked_at (#931).
    if age > stale_min or (r0 and r0 < now):
        print(e, "?", "?", "?", "?", "0", f"{age:.0f}", "stale" if age > stale_min else "prereset"); continue
    wp, sp, r = w.get("percent") or 0, s.get("percent") or 0, t(w.get("resets_at") or "")
    h = max((r - now).total_seconds() / 3600, 0) if r else 168
    elapsed = 1 - h / 168
    unused = f"{max(0, 100 - wp / elapsed):.0f}%" if elapsed >= 0.15 else "early"  # a day in, a pace is noise
    score = (100 - wp) / max(h, 12)
    # Pacing: when the meter carries a recent burn rate (climits, 3h lookback), rank by the budget the
    # account has NOT already committed: an account spending past its budget is the wrong place for more.
    burn = w.get("burn_pct_per_h")
    if burn is not None: score -= burn
    print(e, sp, wp, f"{h:.0f}", unused, f"{score:.2f}", f"{age:.0f}", "fresh")
')

# How to ask a box: ssh as root from the laptop; through the box mesh from a job box.
mesh=""; [ -z "${JOB_WHERE_ASK:-}" ] && [ -x /root/bin/box.sh ] && [ -s /root/.ssh/id_mesh ] && mesh=$(/root/bin/box.sh self 2>/dev/null)
ask() {  # $1 label, $2 ssh target
  if [ -n "${JOB_WHERE_ASK:-}" ]; then $JOB_WHERE_ASK "$1" 2>/dev/null
  elif [ -n "$mesh" ] && [ "$1" = "$mesh" ]; then /root/bin/claude-job.sh where 2>/dev/null
  elif [ -n "$mesh" ]; then /root/bin/box.sh "$1" where </dev/null 2>/dev/null
  else ssh -o BatchMode=yes -o ConnectTimeout=8 "$2" /root/bin/claude-job.sh where 2>/dev/null; fi
}

best=""; bestkey=""; bestssh=""; besthome=""; assumed=""; stale=""
[ -n "$acct_table" ] || echo "(no Claude limits readable: Mongo and /root/.claude-limits both failed; ranking by load only)"
age=$(echo "$acct_table" | awk '$8=="fresh" && (m=="" || $7<m){m=$7} END{if(m!="")print m}'); [ -n "$age" ] && echo "limits polled ${age} min ago"
ge() { awk -v a="$1" -v b="$2" 'BEGIN{exit !(a+0>=b+0)}'; }  # a percent may come back as 80.5
fmt='%-14s %-6s %-9s %-9s %-9s %-5s %-25s %-7s %-16s %-7s %-6s %s\n'
printf "$fmt" box load/core mem-free job-disk root-disk jobs account 5-hour week/reset unused score verdict
# One row per login on a box (#931): $1 row label, $2 account, $3 ready= for this login, $4 config dir ("" = the box's
# own login), $5 profile (ok|noprofile). The box's readings (load, memory, disks, jobs) come from its `where`.
login_row() {
  local rlabel="$1" acct="$2" rdy="$3" home="$4" prof="$5" sp="?" wp="?" hr="?" unused="?" score=0 freshness="" ra=""
  local row wk verdict key wcap
  row=$(echo "$acct_table" | awk -v e="$(echo "${acct%\*}" | tr 'A-Z' 'a-z')" '$1==e{print; exit}')
  [ -n "$row" ] && read -r _ sp wp hr unused score ra freshness <<<"$row"
  verdict=ok
  [ "$rdy" = yes ] || verdict="skip: $rdy"
  [ "$verdict" = ok ] && [ "$mem_free_mb" -lt "$MIN_MEM_MB" ] && verdict="skip: memory"
  [ "$verdict" = ok ] && [ "$job_disk_free_gb" -lt "$MIN_DISK_GB" ] && verdict="skip: disk"
  [ "$verdict" = ok ] && [ -n "$root_free_pct" ] && [ "$root_free_pct" -lt "$MIN_ROOT_FREE_PCT" ] && verdict="skip: root ${root_free_pct}% free"
  [ "$verdict" = ok ] && awk -v p="$per" -v m="$MAX_LOAD_PER_CORE" 'BEGIN{exit !(p>m)}' && verdict="skip: load"
  [ "$verdict" = ok ] && [ "$prof" = noprofile ] && verdict="skip: login lacks the job permissions"
  [ "$verdict" = ok ] && [ "$sp" != "?" ] && ge "$sp" "$MAX_SESSION_PCT" && verdict="skip: 5-hour ${sp}%"
  # The week cap is DRAIN_WEEK_PCT (99) for an account the box reports in drain= (Derek released its reserve this
  # week with `drain on`, #1949), else MAX_WEEK_PCT: the same answer as weekly_cap in claude-job.sh.
  wcap=$MAX_WEEK_PCT
  case ",$drain," in *",$(echo "${acct%\*}" | tr 'A-Z' 'a-z'),"*) wcap=$DRAIN_WEEK_PCT ;; esac
  [ "$verdict" = ok ] && [ "$wp" != "?" ] && ge "$wp" "$wcap" && verdict="skip: week ${wp}%"
  wk="?"; [ "$wp" != "?" ] && wk="${wp}%/${hr}h"
  case "$freshness" in stale|prereset) [ "$freshness" = stale ] && wk="stale $((ra / 60))h" || wk="stale: pre-reset"
    unused="?"; score="?"; stale=1 ;; esac
  printf "$fmt" "$rlabel" "$per" "$((mem_free_mb/1024))G" \
    "${job_disk_free_gb}G" "${root_free_gb}G" "$live_jobs" "$acct" "${sp}%" "$wk" "$unused" "$score" "$verdict"
  [ "$verdict" = ok ] || return 0
  # Higher headroom first; then lower load per core, then fewer live jobs. A login with no fresh reading ranks
  # after every login with one: its week is unknown, and a blind meter read 66% on a spent account (#931).
  key=$(awk -v s="$score" -v p="$per" -v j="$live_jobs" -v k="$([ "$wp" = "?" ] && echo 1)" \
    'BEGIN{printf "%.4f", (k ? -1000000 : s * 1000) - (p + j/100)}')
  if [ -z "$best" ] || awk -v a="$key" -v b="$bestkey" 'BEGIN{exit !(a>b)}'; then
    best=$rlabel; bestbox=$label; bestkey=$key; bestssh=$target; besthome=$home
  fi
}
for b in $BOXES; do
  label=${b%%=*}; target=${b#*=}
  line=$(ask "$label" "$target" | grep -m1 '^host=')
  if [ -z "$line" ]; then printf '%-14s %s\n' "$label" "no answer (ssh failed, or the wrapper there has no \`where\` yet)"; continue; fi
  cores=1 load1=0 load5= mem_free_mb=0 job_disk_free_gb=0 root_free_gb=0 root_free_pct= live_jobs=0 ready=no account= logins= drain=
  for kv in $line; do case "$kv" in cores=*|load1=*|load5=*|mem_free_mb=*|job_disk_free_gb=*|root_free_gb=*|root_free_pct=*|live_jobs=*|ready=*|account=*|logins=*|drain=*) eval "${kv%%=*}='${kv#*=}'" ;; esac; done
  acct=$account
  if [ -z "$acct" ] || [ "$acct" = "?" ]; then
    acct="?"; for m in $DEFAULT_ACCOUNTS; do [ "${m%%=*}" = "$label" ] && acct="${m#*=}*" assumed=1; done
  fi
  # 5-minute load when reported: l7a's archive tick swings the 1-minute load from ~1 to ~60 every 10 min.
  per=$(awk -v l="${load5:-$load1}" -v c="$cores" 'BEGIN{printf "%.2f", l/c}')
  login_row "$label" "$acct" "$ready" "" ok
  # The box's ready= carries weekly-NNpct for its OWN account only; every other reason is the box's and holds for
  # each login on it (a box skipped for load is skipped for all of them). Each login's week is read from the meter.
  rest=$(echo "${ready#no:}" | tr ',' '\n' | grep -v '^weekly-[0-9]*pct$' | paste -sd, -)
  [ "$ready" = yes ] || [ -z "$rest" ] && rest=yes || rest="no:$rest"
  [ "$logins" = - ] && logins=""
  for lg in ${logins//,/ }; do
    IFS=: read -r ldir lmail lprof <<<"$lg"
    [ -n "$ldir" ] && [ -n "$lmail" ] || continue
    login_row "$label+${ldir##*/.claude-}" "$lmail" "$rest" "$ldir" "${lprof:-ok}"
  done
done
[ -n "$assumed" ] && echo "(account*: assumed from JOB-HOSTS.md; that box's wrapper does not report account= yet)"
[ -n "$stale" ] && echo "(stale: that account's meter has not been read for over ${STALE_MIN} min, or was read before its weekly reset; its last value is not shown or scored)"
if [ -n "$best" ]; then
  pre=""; [ -n "$besthome" ] && pre="JOB_CLAUDE_HOME=$besthome "
  echo; echo "use: $best${besthome:+ (login $besthome)}"
  echo "  scp <brief.txt> $bestssh:/tmp/ && ssh $bestssh ${pre}/root/bin/claude-job.sh start <name> /tmp/<brief.txt>"
  [ -n "$besthome" ] && echo "  through the mesh: put 'Claude-home: $besthome' in the brief's header lines, then /root/bin/box.sh $bestbox start <name> < <brief.txt>"
  [ -z "$besthome" ] && echo "  through the mesh: /root/bin/box.sh $bestbox start <name> < <brief.txt>"
else echo; echo "no box has room; do not start a job"; exit 1; fi
