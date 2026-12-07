#!/usr/bin/env bash
# v3#1380 step 3: the blind Opus judges over every engine's output, each with its own instrument unchanged.
#   bash scripts/eval/capacity-1380/judges.sh pic-cat OUT   # pictures (Opus, Haiku, Sonnet arms) + categorize (3 Claude)
#   bash scripts/eval/capacity-1380/judges.sh agy-and-text OUT  # after the agy chain: agy picture + categorize arms,
#                                                               # translation (all engines) and summary
# PRIOR ART: writers.sh in this folder (same stage lines in OUT/stages.jsonl); the judges are picture-meaning-1353/run.mjs,
#   picture-derive-1358/judge.mjs, judge-tr.mjs and summary.mjs, run as they are.
set -u
WHAT=$1; OUT=$2
ROOT=$(cd "$(dirname "$0")/../../.." && pwd); cd "$ROOT"
N="node --env-file=/root/sourcelibrary/.env.production.local"
stage() { local name=$1 eng=$2; shift 2
  echo "{\"stage\":\"$name\",\"engine\":\"$eng\",\"start\":\"$(date -u +%FT%TZ)\"}" >> "$OUT/stages.jsonl"
  "$@" > "$OUT/logs/$name-$eng.log" 2>&1; local rc=$?
  echo "{\"stage\":\"$name\",\"engine\":\"$eng\",\"end\":\"$(date -u +%FT%TZ)\",\"rc\":$rc}" >> "$OUT/stages.jsonl"; }
catj() { local e=$1
  $N scripts/eval/picture-derive-1358/judge.mjs packet --dir=$OUT/cat/$e > $OUT/logs/jcatpacket-$e.log 2>&1
  stage jcat $e $N scripts/eval/picture-derive-1358/judge.mjs judge --dir=$OUT/cat/$e
  $N scripts/eval/picture-derive-1358/judge.mjs score --dir=$OUT/cat/$e > $OUT/logs/jcatscore-$e.log 2>&1; }
if [ "$WHAT" = pic-cat ]; then
  $N scripts/eval/picture-meaning-1353/run.mjs check --out=$OUT/pic > $OUT/logs/piccheck.log 2>&1
  stage jpic opus $N scripts/eval/picture-meaning-1353/run.mjs judge --out=$OUT/pic --par=3
  for a in haiku sonnet; do stage jpic $a $N scripts/eval/picture-meaning-1353/run.mjs judge-arm --arm=c-$a --out=$OUT/pic --par=3; done
  for e in haiku sonnet opus; do catj $e; done
else
  until grep -q '"chain":"agy-extra","done"' "$OUT/stages.jsonl" && grep -q '"chain":"claude-extra","done"' "$OUT/stages.jsonl"; do sleep 60; done
  $N scripts/eval/picture-meaning-1353/run.mjs check --out=$OUT/pic > $OUT/logs/piccheck.log 2>&1
  stage jpic agy $N scripts/eval/picture-meaning-1353/run.mjs judge-arm --arm=c-agy --out=$OUT/pic --par=3
  catj agy
  $N scripts/eval/capacity-1380/judge-tr.mjs packet --out=$OUT > $OUT/logs/jtrpacket.log 2>&1
  stage jtr all $N scripts/eval/capacity-1380/judge-tr.mjs judge --out=$OUT --par=3
  stage jsum all $N scripts/eval/capacity-1380/summary.mjs judge --out=$OUT
fi
echo "{\"chain\":\"judges-$WHAT\",\"done\":\"$(date -u +%FT%TZ)\"}" >> "$OUT/stages.jsonl"
