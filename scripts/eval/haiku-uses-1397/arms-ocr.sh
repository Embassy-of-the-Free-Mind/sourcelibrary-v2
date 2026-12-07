#!/usr/bin/env bash
# v3#1397 B2 + C1 arms through the production read stages, read-only (CANDIDATE_READS=off: no read kept in R2; no apply).
#   bash scripts/eval/haiku-uses-1397/arms-ocr.sh claude|agy B2DIR C1DIR
# PRIOR ART: scripts/eval/capacity-1380/writers.sh (the same readers and flags for its page-read stage).
set -u
CHAIN=$1; B=$2; C=$3
ROOT=$(cd "$(dirname "$0")/../../.." && pwd); cd "$ROOT"
export CANDIDATE_READS=off
N="node --env-file=/root/sourcelibrary/.env.production.local"
for a in haiku agy; do mkdir -p $C/$a && cp $C/manifest.jsonl $C/$a/; done
if [ "$CHAIN" = claude ]; then
  $N scripts/batch/claude-ocr.mjs --out=$B/reads-haiku --page-ids-file=$B/pages.json --model=haiku --per-call=1 --concurrency=2 --reread --fresh --job=haiku-uses-1397 > $B/haiku.log 2>&1
  $N scripts/batch/ocr-convergence/correct.mjs --set-dir=$C/haiku --model=haiku --per-call=1 --concurrency=3 --fresh --language=Latin --job=haiku-uses-1397 > $C/haiku.log 2>&1
else
  export AGY_HOME=/root/.agy-milo
  $N scripts/batch/cli-ocr.mjs read --out=$B/reads-agy --page-ids-file=$B/pages.json --model=gemini-3.8-flash-low --fresh --stop-on-quota --job=haiku-uses-1397 > $B/agy.log 2>&1
  $N scripts/batch/ocr-convergence/correct.mjs --set-dir=$C/agy --cli=agy --model=gemini-3.8-flash-low --per-call=1 --concurrency=2 --fresh --language=Latin --max-calls=60 --job=haiku-uses-1397 > $C/agy.log 2>&1
fi
echo "done $CHAIN $(date -u +%FT%TZ)" >> $B/arms.done
