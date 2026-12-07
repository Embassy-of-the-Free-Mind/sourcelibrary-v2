#!/usr/bin/env bash
# v3#1476: the meter check. The writers chain (writers.sh, 2026-12-01) ran every call and every /quota read on root's own
# login (agy ignores AGY_HOME; Derek's note 10:30Z), and its per-call shares disagreed across tasks for the same model.
# This runs a FIXED batch per model, 20 page reads and 20 translations (the first 20 items of each #1380 set), on ONE
# named pool with HOME set for both the calls and the reads, one block at a time, each between two settled reads with a
# 5-minute idle lead. Outputs are thrown away (scored only by the writers chain); only the meter matters here.
#   bash scripts/eval/gemini4-1476/remeter.sh milo BASE gemini-4-neon-low gemini-4-neon-medium gemini-4-carbon-low gemini-4-hydrogen-low
#   -> BASE/remeter/{meter.jsonl, stages.jsonl, logs/}; score.mjs reads it into scores.json `remeter`.
# PRIOR ART: writers.sh (same stages and flags; this adds HOME and smaller fixed blocks).
set -u
POOL=$1; BASE=$2; shift 2; ARMS=("$@")
ROOT=$(cd "$(dirname "$0")/../../.." && pwd); cd "$ROOT"
N="node --env-file=/root/sourcelibrary/.env.production.local"
R=$BASE/remeter; mkdir -p $R/logs "$BASE/bin"; ln -sf /root/.local/bin/agy "$BASE/bin/agy"
export PATH="$BASE/bin:$PATH" AGY_HOME=/root/.agy-$POOL HOME=/root/.agy-$POOL CANDIDATE_READS=off AGY_QUOTA_MODEL=gemini-4-neon-low AGY_HEAVY_DAILY_CAP=600
python3 - "$BASE" "$R" <<'PY'
import json, sys
b, r = sys.argv[1:]
json.dump(json.load(open(f"{b}/run1380/ocr-page-ids.json"))[:20], open(f"{r}/ocr-ids.json", "w"))
json.dump(json.load(open(f"{b}/run1380/tr-page-ids.json"))[:20], open(f"{r}/tr-ids.json", "w"))
PY
CHECK="3 flash-lite pages opened against their images 2026-11-30 (69f6805f German dense: whole page, small slips vorgestellet/lautern/dannhero; 69b51e30 Italian ordinary: exact; 69e74916 Spanish verse: exact) - transcriptions sound, same input for every engine"
settle() { node scripts/eval/gemini4-1476/quota.mjs settle --pool=$POOL --home --lead=300 --log=$R/meter.jsonl --tag="$1" >> $R/logs/settle.log 2>&1; }
stage() { local name=$1 arm=$2; shift 2
  settle "before:$name:$arm"
  echo "{\"stage\":\"$name\",\"arm\":\"$arm\",\"pool\":\"$POOL\",\"start\":\"$(date -u +%FT%TZ)\"}" >> $R/stages.jsonl
  "$@" > $R/logs/$name-$arm.log 2>&1; local rc=$?
  echo "{\"stage\":\"$name\",\"arm\":\"$arm\",\"pool\":\"$POOL\",\"end\":\"$(date -u +%FT%TZ)\",\"rc\":$rc}" >> $R/stages.jsonl; }
for m in "${ARMS[@]}"; do
  mkdir -p $R/$m/ocr $R/$m/tr
  AGY_JOB=g4-1476-rm-$m stage ocr $m $N scripts/batch/cli-ocr.mjs read --out=$R/$m/ocr --page-ids-file=$R/ocr-ids.json --model=$m --concurrency=4 --fresh --stop-on-quota --job=gemini4-1476
  AGY_JOB=g4-1476-rm-$m stage tr $m $N scripts/batch/claude-translate.mjs read --out=$R/$m/tr --page-ids-file=$R/tr-ids.json --model=$m --cli=agy --per-call=1 --fresh --job=gemini4-1476 --ocr-checked="$CHECK"
done
settle "after:all"
echo "{\"pool\":\"$POOL\",\"done\":\"$(date -u +%FT%TZ)\"}" >> $R/stages.jsonl
