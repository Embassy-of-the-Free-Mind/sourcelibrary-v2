#!/usr/bin/env bash
# PRIOR ART: brief-route-check.sh (#7701) — the same header-line check, for which model route a brief reads with;
# it says nothing about how much of a login's week the job will use, so this is a second check beside it.
#
# brief-cost-check.sh <brief-file> — does a big job say how much of the subscription it will use, and has Derek said yes? (#1863)
#
# A brief may carry, in its first 15 lines, the share of ONE login's weekly Claude limit it expects to use:
#   Cost: 8% week                      (a normal job)
#   Cost: 60% week — 6,400 judge calls × 0.0094% measured on a 50-book pilot
#   Cost-approved: Derek, laptop session 2026-12-05 ("yes, run it on milo")
# An estimate of COST_ASK_PCT (25) or more is REFUSED without a `Cost-approved:` line: that size is Derek's word
# (his spend floor), asked in the conversation before dispatch, not reported after. A brief with no Cost line starts
# with a note; the burn alarm in claude-job.sh (JOB_BURN_ALERT) still pages if it turns out large.
#
# Why: on 2026-12-03/04 the USTC judge (#1804) used about two logins' weeks across four logins in 36 hours. Its own
# issue had estimated "about one account-week" for part of it, and Derek heard that after the spend, not before.
#
# Prints "ok: <cost>", "note: <why>" or "REFUSED: <why>" and exits 0 / 0 / 11 (claude-job.sh start passes 11 on).
set -u
brief="${1:-}"
[ -f "$brief" ] || { echo "REFUSED: no brief file '$brief'"; exit 11; }
ask=${COST_ASK_PCT:-25}

hdr() { head -15 "$brief" | grep -m1 -iE "^[[:space:]]*$1:[[:space:]]" | sed -E 's/^[^:]*:[[:space:]]*//; s/[[:space:]]+$//'; }
cost=$(hdr Cost)
if [ -z "$cost" ]; then
  echo "note: brief has no 'Cost: N% week' line; a job that will make many model calls should say its estimate (JOB-HOSTS.md, #1863)"
  exit 0
fi
pct=$(printf '%s' "$cost" | grep -oE '[0-9]+(\.[0-9]+)?[[:space:]]*%' | head -1 | grep -oE '^[0-9]+')
if [ -z "$pct" ]; then
  echo "note: Cost line has no percentage of a week ('$cost'); write it as 'Cost: N% week'"
  exit 0
fi
if [ "$pct" -ge "$ask" ] && [ -z "$(hdr Cost-approved)" ]; then
  echo "REFUSED: the brief estimates $pct% of a login's week (Cost: $cost), at or over $ask%. That size needs Derek's word before it runs:"
  echo "  ask him in the conversation (what it buys, calls × measured cost per call, which login), then add a line"
  echo "  'Cost-approved: <who, where, when>' to the brief. Cheaper first: the clean CLI call (scripts/lib/claude-cli.mjs), a"
  echo "  smaller model with its own gate, or fewer items."
  exit 11
fi
echo "ok: $cost${pct:+ ($pct% of a week)}"
