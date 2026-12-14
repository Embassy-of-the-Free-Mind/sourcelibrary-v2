#!/usr/bin/env bash
# PRIOR ART: claude-job.sh `drain` (the per-box flag this sets); spare-lane.py's own drain (its last-6-h rule, untouched).
#
# Derek's reserve (v3 #1949). The last 10% of every Claude account's week is kept back: jobs stop starting at 90%.
# When Derek wants to spend it down, this releases it until that account's next weekly reset, on every job box:
#
#   scripts/workers/drain-week.sh on              # release every account's reserve this week
#   scripts/workers/drain-week.sh on team@sourcelibrary.org
#   scripts/workers/drain-week.sh off [email|all] # keep it again
#   scripts/workers/drain-week.sh status          # what each box says
#
# After `on`, jobs may start on that account up to 99% of its week, and job-where.sh will place work there. The
# flag lapses at the account's reset by itself. Laptop sessions read the same switch from the box answers
# (`claude-job.sh where` drain=) before spending the laptop's own reserve.
set -u
BOXES=${SL_JOB_BOXES:-"main=root@203.0.113.3 cloudlayer=root@203.0.113.4 l7a=root@203.0.113.2 gex45=root@203.0.113.5"}
what=${1:-status}; who=${2:-all}
case "$what" in on|off|status) ;; *) echo "usage: $0 on|off|status [email|all]" >&2; exit 2 ;; esac
rc=0
for b in $BOXES; do
  label=${b%%=*}; target=${b#*=}
  out=$(ssh -o BatchMode=yes -o ConnectTimeout=8 -o ControlPath=none "$target" /root/bin/claude-job.sh drain "$what" "$who" 2>&1) || rc=1
  printf '%-11s %s\n' "$label" "$(echo "$out" | paste -sd ';' - | sed 's/;/; /g')"
done
[ "$rc" = 0 ] || echo "(a box did not answer, or its wrapper predates \`drain\`: it keeps the reserve)" >&2
exit $rc
