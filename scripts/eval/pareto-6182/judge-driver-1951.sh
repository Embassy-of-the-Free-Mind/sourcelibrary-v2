#!/bin/bash
# PRIOR ART: /root/pareto-6182/judge-driver.sh (the #6182 driver: one `claude -p --model opus` per packet file, 3 at a time,
# sleeping through subscription limits). Same loop and the same one-line prompt; this one adds MAX_THINKING_TOKENS=0, checks
# that every output line parses and carries its item's id, and takes the packet directory as $1.
# Usage: judge-driver-1951.sh <dir with in-J1-*.jsonl, in-J2s-*.jsonl, PROMPT.md>; progress in <dir>/driver.log; writes <dir>/DRIVER-DONE.
D=$1; LOG=$D/driver.log
export MAX_THINKING_TOKENS=0
run_one() {  # $1 = in file path
  local in=$(basename "$1") D=$(dirname "$1"); local out=${in/in-/out-}
  ok() { python3 - "$D/$in" "$D/$out" <<'P'
import json,sys
a=[json.loads(l)["id"] for l in open(sys.argv[1]) if l.strip()]
try: b=[json.loads(l)["id"] for l in open(sys.argv[2]) if l.strip()]
except Exception: sys.exit(1)
sys.exit(0 if a==b else 1)
P
  }
  ok && return 0
  for try in 1 2 3 4 5 6 7 8 9 10 11 12; do
    rm -f "$D/$out"
    echo "Read $D/PROMPT.md and follow it exactly, with INPUT_FILE = $D/$in and OUTPUT_FILE = $D/$out. Judge every item in INPUT_FILE (count its lines first). Do not read any other file in /root/pareto-6182, /root/tlev, /root/tlev2 or /root/tref." \
      | (cd /tmp && timeout 3600 claude -p --model opus --output-format json --allowedTools "Bash" "Read") > "$D/.log-$in" 2>&1
    if ok; then echo "$(date -u +%FT%H:%M) OK $in" >> $LOG; return 0; fi
    if grep -qiE "limit|usage|rate|overloaded|529|quota" "$D/.log-$in"; then
      echo "$(date -u +%FT%H:%M) LIMIT $in try $try; sleeping 20m" >> $LOG; sleep 1200
    else
      echo "$(date -u +%FT%H:%M) FAIL $in try $try: $(tail -c 200 "$D/.log-$in" | tr '\n' ' ')" >> $LOG
      [ $try -ge 3 ] && return 1; sleep 60
    fi
  done; return 1
}
export -f run_one; export LOG
echo "$(date -u +%FT%H:%M) START" >> $LOG
for set in "in-J1-*" "in-J2s-*"; do
  ls $D/$set | xargs -P 3 -I{} bash -c 'run_one {}'
  echo "$(date -u +%FT%H:%M) SET DONE $set" >> $LOG
done
echo "$(date -u +%FT%H:%M) ALL DONE" >> $LOG; touch $D/DRIVER-DONE
