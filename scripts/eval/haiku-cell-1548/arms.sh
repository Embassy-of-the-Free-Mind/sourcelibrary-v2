#!/usr/bin/env bash
# v3#1548 arms, through the production read stages, read-only (no apply: nothing is written to pages or books).
# Every read is kept in candidate-reads (R2 private bucket, tagged --job=haiku-cell-1548), as the readers do by default.
#   bash scripts/eval/haiku-cell-1548/arms.sh hydrogen|haiku RUNDIR [POOL]
# A  hydrogen: Gemini 4 Hydrogen Low, the page inside its block of 4 consecutive scans, 4 pages a call, the live
#    re-read lane's read (cli-ocr.mjs read --per-call=4, live prompt, no draft sent), through agy-guard (`agy` on PATH)
#    on this box's pool POOL (AGY_HOME; agy-guard sets HOME from it, #1476).
# B  haiku: claude-ocr.mjs --model=haiku --per-call=1, the production-pairs challenger reader (production-pairs.json
#    haiku-read), --reread because the drawn pages have stored text, on this box's Claude login.
# --fresh on both: every read is a new call (the brief: read fresh from the image).
# PRIOR ART: scripts/eval/haiku-uses-1397/arms-ocr.sh (B2: the same readers, flash-low at one page a call, milo pool).
set -u
ARM=$1; R=$2; POOL=${3:-derek}
ROOT=$(cd "$(dirname "$0")/../../.." && pwd); cd "$ROOT"
N="node --env-file=/root/sourcelibrary/.env.production.local"
if [ "$ARM" = hydrogen ]; then
  export AGY_HOME=/root/.agy-$POOL AGY_JOB=haiku-cell-1548
  $N scripts/batch/cli-ocr.mjs read --out=$R/reads-hydrogen --page-ids-file=$R/pages-hydrogen.json --model=gemini-4-hydrogen-low --per-call=4 --concurrency=4 --fresh --stop-on-quota --job=haiku-cell-1548 > $R/hydrogen.log 2>&1
else
  $N scripts/batch/claude-ocr.mjs --out=$R/reads-haiku --page-ids-file=$R/pages-haiku.json --model=haiku --per-call=1 --concurrency=2 --reread --fresh --job=haiku-cell-1548 > $R/haiku.log 2>&1
fi
echo "done $ARM rc=$? $(date -u +%FT%TZ)" >> $R/arms.done
