#!/usr/bin/env bash
# v3#1395: the three arms of the Pali translation cell test, on the same pages, through the live lane's own reader
# (claude-translate.mjs read: translate-core's block prompt, the book's source-work line, the stored English of the page
# before as context), one page a call for every arm so the arms differ only in the model. Read stage only: no page is
# written here. Usable reads are kept in R2 candidate-reads (the reader's default), so the reads not chosen stay kept.
#   bash scripts/eval/pali-cell-1395/writers.sh opus|sonnet|agy OUT
# Each arm's start and end, with the meters read before and after, go to OUT/stages.jsonl.
# PRIOR ART: scripts/eval/capacity-1380/writers.sh (the same reader per engine, all tasks; this runs the translation
#   stage only, on this test's pages, and logs the meters per arm).
set -u
# OCR_CHECKED: the by-eye note the readers' OCR-first gate asks for (three pages opened against their images).
: "${OCR_CHECKED:?set OCR_CHECKED to the by-eye OCR note}"
ARM=$1; OUT=$2
ROOT=$(cd "$(dirname "$0")/../../.." && pwd); cd "$ROOT"
N="node --env-file=/root/sourcelibrary/.env.production.local"
meters() { node -e "import('./scripts/eval/capacity-1380/meter.mjs').then(m=>console.log(JSON.stringify({claude:m.readClaude(),agy:m.readAgy()})))"; }
mkdir -p "$OUT/logs" "$OUT/tr"
echo "{\"arm\":\"$ARM\",\"start\":\"$(date -u +%FT%TZ)\",\"meters\":$(meters)}" >> "$OUT/stages.jsonl"
case $ARM in
  opus|sonnet) $N scripts/batch/claude-translate.mjs read --out=$OUT/tr/$ARM --page-ids-file=$OUT/page-ids.json --model=$ARM --cli=claude --per-call=1 --fresh --job=pali-cell-1395 --ocr-checked="$OCR_CHECKED" > $OUT/logs/tr-$ARM.log 2>&1 ;;
  agy) AGY_HOME=/root/.agy-milo $N scripts/batch/claude-translate.mjs read --out=$OUT/tr/agy --page-ids-file=$OUT/page-ids.json --model=gemini-3.8-flash-low --cli=agy --per-call=1 --fresh --job=pali-cell-1395 --ocr-checked="$OCR_CHECKED" > $OUT/logs/tr-agy.log 2>&1 ;;
  *) echo "arm: opus | sonnet | agy"; exit 2 ;;
esac
rc=$?
echo "{\"arm\":\"$ARM\",\"end\":\"$(date -u +%FT%TZ)\",\"rc\":$rc,\"meters\":$(meters)}" >> "$OUT/stages.jsonl"
exit $rc
