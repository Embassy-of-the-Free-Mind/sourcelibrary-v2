#!/usr/bin/env bash
# Ask another job box to do one of the things its box-rpc.sh allows (#6360). Installed at /root/bin/box.sh.
#   box.sh <main|cloudlayer|l7a|gex45|all|others> <verb> [arg] [< stdin]   verbs: see box-rpc.sh
#   box.sh pick [--exclude <box>]   the emptiest ready box (what job-where.sh decides on the laptop)
#   box.sh push-limits              copy this box's climits meter to the other boxes (main, cron */5)
#   box.sh self                     this box's name in the table below
#
# Safe: a dedicated key (/root/.ssh/id_mesh) that the other boxes accept only from this box's address and
# only as box-rpc.sh (forced command, `restrict`). Host keys are pinned in /root/.ssh/known_hosts_mesh,
# so a re-imaged or impersonated box is refused, not trusted on first use.
# Smooth: one table of boxes, here. Resilient: 8 s connect timeout, keepalives, three tries with backoff
# on a connection failure (ssh exit 255) and none on a refusal, so a dead box costs seconds, never a hang.
# Setup and key rotation: scripts/workers/mesh-setup.sh, run from the laptop. Doc: scripts/workers/JOB-HOSTS.md.
set -u
BOXES="main=203.0.113.3 cloudlayer=203.0.113.4 l7a=203.0.113.2 gex45=203.0.113.5"
# Servers outside the job mesh. Nothing here dispatches to them. They are listed because the public
# mirror replaces every name=address in this file (scripts/maintenance/mirror-scrub.py), and an
# address written anywhere else in the repo is published as it stands. Add a server the day it is rented.
OFFMESH="web1=203.0.113.1"
KEY=/root/.ssh/id_mesh; KH=/root/.ssh/known_hosts_mesh
for NTFY_LIB in "$(dirname "$(readlink -f "$0")")/../lib/ntfy.sh" /root/sourcelibrary/scripts/lib/ntfy.sh /data/scratch/sl/sourcelibrary/scripts/lib/ntfy.sh; do [ -f "$NTFY_LIB" ] && break; done  # alarm topic + token (#444); runs from /root/bin
ip_of() { local b; for b in $BOXES; do [ "${b%%=*}" = "$1" ] && { echo "${b#*=}"; return 0; }; done; return 1; }
self() {
  local mine b; mine=$(hostname -I 2>/dev/null)
  for b in $BOXES; do case " $mine " in *" ${b#*=} "*) echo "${b%%=*}"; return 0 ;; esac; done
  case "$(hostname)" in clawdbot) echo main ;; earthai-live) echo cloudlayer ;; earthai-l7a) echo l7a ;; gex45-1) echo gex45 ;; *) return 1 ;; esac
}
meshed() { grep -q "^$(ip_of "$1") " "$KH" 2>/dev/null; }  # its host key is pinned: mesh-setup.sh has run for it
call() {  # $1 box, rest = verb [arg]; stdin passes through
  local ip try rc=255 in=""; ip=$(ip_of "$1") || { echo "box.sh: no box named $1" >&2; return 2; }
  # A box in the table that mesh-setup.sh has not reached yet (gex45 on 2026-10-17, #5660) is refused at once,
  # not retried for 15 s and then paged as "mesh down".
  meshed "$1" || { echo "box.sh: $1 is not in the mesh yet (run scripts/workers/mesh-setup.sh install from the laptop)" >&2; return 3; }
  shift
  if [ ! -t 0 ]; then in=$(mktemp); cat > "$in"; fi
  # A start carries who sent it (#8606): ssh does not pass the caller's environment, so the job ledger on the far
  # box could otherwise say only "box-rpc from <box>", never which session or job dispatched it, or why.
  if [ "${1%% *}" = start ] && [ -n "$in" ]; then
    printf '\nDispatched-by: %s%s%s at %s\n' "$(self 2>/dev/null || hostname)" "${CLAUDE_CODE_SESSION_ID:+ session $CLAUDE_CODE_SESSION_ID}" \
      "${JOB_NAME:+ job $JOB_NAME}" "$(date -u +%FT%TZ)" >> "$in"
  fi
  for try in 1 2 3; do
    ssh -i "$KEY" -o IdentitiesOnly=yes -o BatchMode=yes -o ConnectTimeout=8 -o ServerAliveInterval=15 \
        -o ServerAliveCountMax=2 -o StrictHostKeyChecking=yes -o UserKnownHostsFile="$KH" \
        "root@$ip" "$*" < "${in:-/dev/null}"
    rc=$?; [ $rc -ne 255 ] && break
    [ $try -lt 3 ] && sleep $((try * 5))
  done
  [ -n "$in" ] && rm -f "$in"
  return $rc
}
others() { local me b; me=$(self); for b in $BOXES; do [ "${b%%=*}" != "$me" ] && echo "${b%%=*}"; done; }

case "${1:-}" in
  self) self ;;
  pick)  # prints "<box>" of the emptiest ready box, or nothing. Score: load per core + jobs/100, using the 5-minute
         # load when the box reports it: l7a's archive tick fires every 10 min and swings load1 from ~1 to ~60.
         # Only boxes whose `where` says ready=yes count: since #70 that answer is no on a root disk under 15% free
         # and on a 5-minute load over 1.5 per core, so a box that would refuse or crawl is never picked.
    ex=""; [ "${2:-}" = --exclude ] && ex="${3:-}"; me=$(self)
    for b in $BOXES; do b=${b%%=*}; [ "$b" = "$ex" ] && continue
      if [ "$b" = "$me" ]; then line=$(/root/bin/claude-job.sh where 2>/dev/null); else line=$(call "$b" where </dev/null 2>/dev/null); fi
      echo "$line" | grep -q 'ready=yes' || continue
      echo "$b $line"
    done | awk '{ for (i = 2; i <= NF; i++) { split($i, kv, "="); v[kv[1]] = kv[2] }
                 l = (v["load5"] != "" ? v["load5"] : v["load1"])
                 s = l / (v["cores"] ? v["cores"] : 1) + v["live_jobs"] / 100; delete v
                 if (best == "" || s < bs) { best = $1; bs = s } } END { if (best != "") print best }' ;;
  push-limits)  # main box, after climits: other boxes read their own account's weekly % from this file
    src=/root/.claude-limits/latest.json; [ -s "$src" ] || exit 0
    st=/root/.claude-limits/push-state; mkdir -p "$st"
    # Add each weekly limit's burn over the last 3h from climits' 5-min history, which only this box keeps. The
    # guests' pace guards sample the meter only while a paced call runs, so after a quiet gap they had no burn
    # for an hour and let an over-pace account run at full width (#7869). Falls back to the plain meter.
    paced=$st/latest.paced.json
    python3 - "$src" "$(dirname "$src")/history.jsonl" "$paced" <<'PY' 2>/dev/null || paced=$src
import json, os, sys, datetime as dt
src, histf, out = sys.argv[1:4]
t = lambda s: dt.datetime.fromisoformat(s.replace("Z", "+00:00"))
m = json.load(open(src)); now = t(m["checked_at"]); rows = {}
with open(histf, "rb") as f:
    f.seek(0, 2); f.seek(max(0, f.tell() - 256 * 1024))
    for line in f.read().decode(errors="replace").splitlines()[1:]:
        try: r = json.loads(line); tt = t(r["t"])
        except Exception: continue
        if (now - tt).total_seconds() <= 3 * 3600:
            for k, v in (r.get("limits") or {}).items():
                if v is not None: rows.setdefault((r.get("email", "").lower(), k), []).append((tt, float(v)))
for a in m.get("accounts", []):
    for l in a.get("limits") or []:
        base = None
        for tt, v in sorted(rows.get((a.get("email", "").lower(), l.get("key")), [])):
            if v > (l.get("percent") or 0): base = None; continue   # a reset inside the window
            if base is None: base = (tt, v)
        if base and (now - base[0]).total_seconds() >= 1800:
            l["burn_pct_per_h"] = round(((l.get("percent") or 0) - base[1]) / ((now - base[0]).total_seconds() / 3600), 2)
json.dump(m, open(out + ".tmp", "w")); os.replace(out + ".tmp", out)
PY
    for b in $(others); do
      meshed "$b" || continue
      if call "$b" put-limits < "$paced" >/dev/null 2>&1; then
        [ -f "$st/$b.fails" ] && [ "$(cat "$st/$b.fails")" -ge 6 ] && \
          bash "$NTFY_LIB" -s -m 10 -H "Title: Box mesh back: main -> $b" -H "Priority: low" -d "Usage meter copies to $b again." >/dev/null 2>&1
        echo 0 > "$st/$b.fails"
      else
        n=$(( $(cat "$st/$b.fails" 2>/dev/null || echo 0) + 1 )); echo $n > "$st/$b.fails"
        # Page once, after 30 minutes of failures; the wrapper on $b treats a stale meter as "no check".
        [ $n -eq 6 ] && bash "$NTFY_LIB" -s -m 10 -H "Title: Box mesh down: main -> $b (30 min)" -H "Priority: high" \
          -d "box.sh cannot reach $b. Jobs there start without the weekly-limit check, and capped jobs cannot move. From the laptop: read /var/log/box-rpc.log on $b; scripts/workers/mesh-setup.sh check" >/dev/null 2>&1
      fi
    done
    # And to Mongo (ops_reports claude-limits:latest), every 5 min, for job-where.sh, situation and the laptop (#945).
    # spare-lane.py's push every 30 min stays; claude-limits-share.mjs never lets an older copy replace a newer one.
    for sl in /root/sourcelibrary /data/scratch/sl/sourcelibrary; do
      [ -s "$sl/.env.production.local" ] && [ -f "$sl/scripts/workers/claude-limits-share.mjs" ] || continue
      (cd "$sl" && timeout 60 node --env-file=.env.production.local scripts/workers/claude-limits-share.mjs push "$paced") \
        || echo "$(date -u +%FT%TZ) push-limits: Mongo push failed" >&2
      break
    done ;;
  all|others)
    sel=$1; shift; rc=0  # stdin is never sent to more than one box
    for b in $BOXES; do b=${b%%=*}
      [ "$sel" = others ] && [ "$b" = "$(self)" ] && continue
      echo "== $b"
      # This box has no mesh key for itself (and no pinned host key), so run its own box-rpc.sh directly.
      if [ "$b" = "$(self)" ]; then SSH_ORIGINAL_COMMAND="$*" SSH_CLIENT="local" /root/bin/box-rpc.sh </dev/null || rc=$?
      else call "$b" "$@" </dev/null || rc=$?; fi
    done; exit $rc ;;
  ""|-h|--help) sed -n '2,6p' "$0"; exit 2 ;;
  *) call "$@" ;;
esac
