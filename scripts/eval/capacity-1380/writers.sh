#!/usr/bin/env bash
# v3#1380 step 2: every writer on the shared items, through the production readers in read-only mode (they write files
# under OUT, no page, book or picture; the OCR readers add their job's book list to lane_job_books, a record only).
# One engine chain at a time per account, so each stage's meter movement can be read against its list dollars:
#   bash scripts/eval/capacity-1380/writers.sh claude OUT     # haiku, then sonnet, then opus
#   bash scripts/eval/capacity-1380/writers.sh agy OUT        # agy gemini-3.8-flash-low on the milo pool
# Each stage's start and end go to OUT/stages.jsonl. CANDIDATE_READS=off: no read is copied to R2.
# PRIOR ART: scripts/batch/claude-ocr.mjs, cli-ocr.mjs, claude-translate.mjs (the production read stages, run as they
#   are), picture-meaning-1353/run.mjs and maintenance/derive-picture-topics.mjs (the picture writers of #1353/#1358).
set -u
CHAIN=$1; OUT=$2
ROOT=$(cd "$(dirname "$0")/../../.." && pwd); cd "$ROOT"
ENVF=/root/sourcelibrary/.env.production.local
export CANDIDATE_READS=off
N="node --env-file=$ENVF"
stage() { # name engine cmd...
  local name=$1 eng=$2; shift 2
  echo "{\"stage\":\"$name\",\"engine\":\"$eng\",\"start\":\"$(date -u +%FT%TZ)\"}" >> "$OUT/stages.jsonl"
  "$@" > "$OUT/logs/$name-$eng.log" 2>&1; local rc=$?
  echo "{\"stage\":\"$name\",\"engine\":\"$eng\",\"end\":\"$(date -u +%FT%TZ)\",\"rc\":$rc}" >> "$OUT/stages.jsonl"
  return $rc
}
mkdir -p "$OUT/logs" "$OUT/ocr" "$OUT/tr" "$OUT/cat"
if [ "$CHAIN" = claude ]; then
  for m in ${MODELS:-haiku sonnet opus}; do
    stage ocr $m $N scripts/batch/claude-ocr.mjs --out=$OUT/ocr/$m --page-ids-file=$OUT/ocr-page-ids.json --model=$m --per-call=1 --concurrency=2 --reread --fresh --job=capacity-1380
    stage tr $m $N scripts/batch/claude-translate.mjs read --out=$OUT/tr/$m --page-ids-file=$OUT/tr-page-ids.json --model=$m --cli=claude --per-call=1 --fresh --job=capacity-1380
    if [ $m = opus ]; then stage pic $m $N scripts/eval/picture-meaning-1353/run.mjs write-c --out=$OUT/pic --par=3
    else stage pic $m $N scripts/eval/picture-meaning-1353/run.mjs write-c-claude --model=$m --out=$OUT/pic --par=3; fi
    mkdir -p $OUT/cat/$m && cp $OUT/cat/sample.json $OUT/cat/$m/sample.json
    DERIVE_CALL_LOG=$OUT/cat/$m/calls.jsonl stage cat $m $N scripts/maintenance/derive-picture-topics.mjs categorize --ids=sample --dir=$OUT/cat/$m --model=$m --per-call=25 --concurrency=1
  done
elif [ "$CHAIN" = agy ]; then
  export AGY_HOME=/root/.agy-milo
  stage ocr agy $N scripts/batch/cli-ocr.mjs read --out=$OUT/ocr/agy --page-ids-file=$OUT/ocr-page-ids.json --model=gemini-3.8-flash-low --fresh --stop-on-quota --job=capacity-1380
  stage tr agy $N scripts/batch/claude-translate.mjs read --out=$OUT/tr/agy --page-ids-file=$OUT/tr-page-ids.json --model=gemini-3.8-flash-low --cli=agy --per-call=1 --fresh --job=capacity-1380
  stage pic agy $N scripts/eval/picture-meaning-1353/run.mjs write-c-agy --out=$OUT/pic --par=2
  mkdir -p $OUT/cat/agy && cp $OUT/cat/sample.json $OUT/cat/agy/sample.json
  DERIVE_AGY_LOG=$OUT/cat/agy/calls.jsonl DERIVE_AGY_CAP=20 stage cat agy $N scripts/maintenance/derive-picture-topics.mjs categorize --ids=sample --dir=$OUT/cat/agy --engine=agy --per-call=25 --concurrency=1
fi
echo "{\"chain\":\"$CHAIN\",\"done\":\"$(date -u +%FT%TZ)\"}" >> "$OUT/stages.jsonl"
