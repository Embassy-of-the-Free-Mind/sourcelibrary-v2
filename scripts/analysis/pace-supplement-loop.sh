#!/bin/bash
# #832 pace supplement: the Sonnet second read and the Opus check, run in rounds while agy is still reading.
# Each round: pace-supplement-select.mjs picks what is ready, then the Sonnet read (agy positives + seeded 10% of agy
# negatives), then the Opus --verify of every work either read flags. Both reads are gap-validation-cli-adjudicate.mjs
# (#807's version, passed as $ADJ), resumable by key, and go through the box's pace guard (`claude` → claude-pace-guard).
# Ends with "ALL DONE" in the log when no agy read is running and a round finds nothing left to run.
#
# PRIOR ART: the #787 job's opus-loop.sh (scratch only): same round shape, for enumeration rows.
# Usage: ADJ=scripts/analysis/gap-validation-cli-adjudicate.mjs nohup scripts/analysis/pace-supplement-loop.sh $JOB_SCRATCH > $JOB_SCRATCH/loop.log 2>&1 &
J=${1:?scratch dir}
ADJ=${ADJ:-scripts/analysis/gap-validation-cli-adjudicate.mjs}
SETS="latin german french italian spanish dutch"
cd "$(dirname "$0")/../.."
todo() { grep -o "[0-9]* to run" "$1" | tail -1 | cut -d' ' -f1; }
while true; do
  agy_running=0; pgrep -a node | grep -q -- "--engine agy" && agy_running=1   # node only: a claude -p session whose brief quotes the flag would match a bare pgrep -f
  node scripts/analysis/pace-supplement-select.mjs --dir "$J"
  left=0
  for s in $SETS; do
    touch "$J/reads/$s-sonnet.jsonl" "$J/reads/$s-opus.jsonl"
    node "$ADJ" --in "$J/sel/$s-sonnet-blind.json" --lang $s --model sonnet --concurrency ${SONNET_CONC:-4} \
      --out "$J/reads/$s-sonnet.jsonl" > "$J/reads/$s-sonnet.last.log" 2>&1
    cat "$J/reads/$s-sonnet.last.log" >> "$J/reads/$s-sonnet.log"
    left=$((left + $(todo "$J/reads/$s-sonnet.last.log")))
  done
  node scripts/analysis/pace-supplement-select.mjs --dir "$J" > /dev/null
  for s in $SETS; do
    node "$ADJ" --in "$J/sel/$s-verify-blind.json" --lang $s --model opus --concurrency ${OPUS_CONC:-3} \
      --verify "$J/reads/$s-agy.all.jsonl,$J/reads/$s-sonnet.jsonl" \
      --out "$J/reads/$s-opus.jsonl" > "$J/reads/$s-opus.last.log" 2>&1
    cat "$J/reads/$s-opus.last.log" >> "$J/reads/$s-opus.log"
    left=$((left + $(todo "$J/reads/$s-opus.last.log")))
  done
  echo "round $(date -u +%FT%TZ) agy_running=$agy_running left_at_round_start=$left"
  if [ $agy_running -eq 0 ] && [ $left -eq 0 ]; then echo "ALL DONE $(date -u +%FT%TZ)"; exit 0; fi
  sleep 120
done
