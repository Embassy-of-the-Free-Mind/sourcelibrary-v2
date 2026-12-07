#!/usr/bin/env bash
# v3#1476: the agy arm of #1380 again, on Gemini 4 models, through the same production read stages and on the same items
# (copied from the #1380 run folder: ocr-set, tr-set, the #1353 picture sample, its crops and controls).
# The arms run one after another, task by task, and the pool's /quota is settled (two equal reads) between blocks, so
# every (arm, task) block has its own before and after. ONE chain at a time: milo and james are two Google logins but
# drew on one Gemini quota on 2026-12-01 (james's buckets moved with milo's while only milo was called), so two chains
# at once could not be told apart on the meter.
#   bash scripts/eval/gemini4-1476/writers.sh milo BASE gemini-4-neon-low gemini-4-neon-medium gemini-4-carbon-low gemini-4-hydrogen-low
# BASE holds run1380/ (the copied #1380 inputs) and gets arms/<model>/ and meter.jsonl, stages.jsonl, logs/.
# agy-guard holds these homes to flash-low (allowed-model), which agy no longer lists; this calls the real CLI by putting
# a link to it first on PATH for these processes only (the brief: no change to allowed-model or any lane config).
# Gemini 4 models are "heavy" to agy-cli.mjs's per-job ledger cap; each arm runs as its own AGY_JOB with a cap that
# covers its ~220 calls. CANDIDATE_READS=off: no read is kept for reuse; nothing is written to pages, books or pictures.
# PRIOR ART: scripts/eval/capacity-1380/writers.sh and writers-extra.sh (the same three stages and flags, run once on
#   gemini-3.8-flash-low on milo; the model and pool were fixed there).
set -u
POOL=$1; BASE=$2; shift 2; ARMS=("$@")
ROOT=$(cd "$(dirname "$0")/../../.." && pwd); cd "$ROOT"
ENVF=/root/sourcelibrary/.env.production.local
N="node --env-file=$ENVF"
mkdir -p "$BASE/bin" "$BASE/logs"; ln -sf /root/.local/bin/agy "$BASE/bin/agy"
export PATH="$BASE/bin:$PATH" AGY_HOME=/root/.agy-$POOL CANDIDATE_READS=off AGY_QUOTA_MODEL=gemini-4-neon-low AGY_HEAVY_DAILY_CAP=600
SRC=$BASE/run1380
CHECK="3 flash-lite pages opened against their images 2026-11-30 (69f6805f German dense: whole page, small slips vorgestellet/lautern/dannhero; 69b51e30 Italian ordinary: exact; 69e74916 Spanish verse: exact) - transcriptions sound, same input for every engine"
settle() { node scripts/eval/gemini4-1476/quota.mjs settle --pool=$POOL --log=$BASE/meter.jsonl --tag="$1" >> $BASE/logs/settle-$POOL.log 2>&1; }
stage() { local name=$1 arm=$2; shift 2
  settle "before:$name:$arm"
  echo "{\"stage\":\"$name\",\"arm\":\"$arm\",\"pool\":\"$POOL\",\"start\":\"$(date -u +%FT%TZ)\"}" >> "$BASE/stages.jsonl"
  "$@" > "$BASE/logs/$name-$arm.log" 2>&1; local rc=$?
  echo "{\"stage\":\"$name\",\"arm\":\"$arm\",\"pool\":\"$POOL\",\"end\":\"$(date -u +%FT%TZ)\",\"rc\":$rc}" >> "$BASE/stages.jsonl"; }
prep() { local A=$BASE/arms/$1; mkdir -p $A/ocr $A/tr $A/pic
  for f in ocr-set.json ocr-page-ids.json tr-set.json tr-page-ids.json; do ln -sf $SRC/$f $A/$f; done
  for f in sample.jsonl pool.jsonl controls.json img; do ln -sfn $SRC/pic/$f $A/pic/$f; done
  python3 - "$A" <<'PY'
import json, sys
a = sys.argv[1]; ids = json.load(open(f"{a}/tr-page-ids.json"))
for k in range(4): json.dump(ids[k::4], open(f"{a}/tr-page-ids.{k}.json", "w"))
PY
}
tr3() { local m=$1 A=$BASE/arms/$1 pids=()
  for k in 0 1 2 3; do
    AGY_JOB=g4-1476-$m $N scripts/batch/claude-translate.mjs read --out=$A/tr --page-ids-file=$A/tr-page-ids.$k.json --model=$m --cli=agy --per-call=1 --fresh --job=gemini4-1476 --ocr-checked="$CHECK" > $BASE/logs/tr-$m.$k.log 2>&1 & pids+=($!)
  done
  local rc=0; for p in "${pids[@]}"; do wait $p || rc=$?; done; return $rc; }
for m in "${ARMS[@]}"; do prep $m; done
for m in "${ARMS[@]}"; do
  AGY_JOB=g4-1476-$m stage ocr $m $N scripts/batch/cli-ocr.mjs read --out=$BASE/arms/$m/ocr --page-ids-file=$BASE/arms/$m/ocr-page-ids.json --model=$m --concurrency=4 --fresh --stop-on-quota --job=gemini4-1476
done
for m in "${ARMS[@]}"; do stage tr $m tr3 $m; done
for m in "${ARMS[@]}"; do
  AGY_JOB=g4-1476-$m PM1353_AGY_HOME=$AGY_HOME PM1353_AGY_MODEL=$m stage pic $m $N scripts/eval/picture-meaning-1353/run.mjs write-c-agy --out=$BASE/arms/$m/pic --par=4
done
settle "after:all"
echo "{\"pool\":\"$POOL\",\"done\":\"$(date -u +%FT%TZ)\"}" >> "$BASE/stages.jsonl"
