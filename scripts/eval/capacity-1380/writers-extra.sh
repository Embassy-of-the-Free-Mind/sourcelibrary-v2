#!/usr/bin/env bash
# v3#1380: the translation stages (writers.sh ran them without --ocr-checked, which claude-translate.mjs refuses) and,
# from the inbox note 2026-11-29 23:35Z, the summary-from-text task, run after a writers.sh chain finishes so each
# stage still has the account to itself for the meter (stages.jsonl lines, as writers.sh writes them).
#   bash scripts/eval/capacity-1380/writers-extra.sh claude|agy OUT
# PRIOR ART: writers.sh in this folder (same stage logging; it is already running when this is started).
set -u
CHAIN=$1; OUT=$2
ROOT=$(cd "$(dirname "$0")/../../.." && pwd); cd "$ROOT"
N="node --env-file=/root/sourcelibrary/.env.production.local"
until grep -q "\"chain\":\"$CHAIN\",\"done\"" "$OUT/stages.jsonl"; do sleep 60; done
stage() { local name=$1 eng=$2; shift 2
  echo "{\"stage\":\"$name\",\"engine\":\"$eng\",\"start\":\"$(date -u +%FT%TZ)\"}" >> "$OUT/stages.jsonl"
  "$@" > "$OUT/logs/$name-$eng.log" 2>&1; local rc=$?
  echo "{\"stage\":\"$name\",\"engine\":\"$eng\",\"end\":\"$(date -u +%FT%TZ)\",\"rc\":$rc}" >> "$OUT/stages.jsonl"; }
CHECK="3 flash-lite pages opened against their images 2026-11-30 (69f6805f German dense: whole page, small slips vorgestellet/lautern/dannhero; 69b51e30 Italian ordinary: exact; 69e74916 Spanish verse: exact) - transcriptions sound, same input for every engine"
TR="scripts/batch/claude-translate.mjs read --page-ids-file=$OUT/tr-page-ids.json --per-call=1 --fresh --job=capacity-1380"
if [ "$CHAIN" = claude ]; then
  for m in haiku sonnet opus; do stage tr $m $N $TR --out=$OUT/tr/$m --model=$m --cli=claude --ocr-checked="$CHECK"; done
  for m in haiku sonnet; do stage sum $m $N scripts/eval/capacity-1380/summary.mjs write --engine=$m --out=$OUT; done
else
  export AGY_HOME=/root/.agy-milo
  stage tr agy $N $TR --out=$OUT/tr/agy --model=gemini-3.8-flash-low --cli=agy --ocr-checked="$CHECK"
  stage sum agy $N scripts/eval/capacity-1380/summary.mjs write --engine=agy --out=$OUT
fi
echo "{\"chain\":\"$CHAIN-extra\",\"done\":\"$(date -u +%FT%TZ)\"}" >> "$OUT/stages.jsonl"
