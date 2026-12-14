#!/bin/bash
# v3#1958: the whole run after the draw, in order, resumable (every stage skips what it already has).
#   JOB_SCRATCH=... bash scripts/eval/haiku-translation-1958/run.sh [ENV_FILE]
# Stages: writers (Haiku on every page, Sonnet and Opus on the panel; kept reads are reused, not re-called) ->
# Flash-Lite on the new pages (the byte-identical prompt Haiku was sent; paid, capped at $5) -> packet -> paired-arm
# check (must pass) -> Opus judge (thinking off) -> Sonnet second judge on the subsample. The login's week % is logged
# before and after each Claude stage to RUN/meter.jsonl, for weekly points per 1,000 pages.
# PRIOR ART: scripts/eval/gemini4-1476/writers.sh (the same writer calls for #1476, one arm a line).
set -u
E=${1:-/root/sourcelibrary/.env.production.local}
HERE=$(cd "$(dirname "$0")" && pwd); REPO=$(cd "$HERE/../../.." && pwd); cd "$REPO"
R=$JOB_SCRATCH/run; mkdir -p "$R/arms"
D=scripts/eval/route-judge-6740/results/haiku-translation-1958/draw
for f in sample.json ids-all.json ids-panel.json ids-new.json; do [ -f "$R/$f" ] || cp "$D/$f" "$R/"; done
meter() { node -e "import('./scripts/lib/model-limits.mjs').then(m=>{const u=m.claudeUsage();console.log(JSON.stringify({at:new Date().toISOString(),stage:'$1',weekly:u?.weekly??null,session:u?.session??null}))})" >> "$R/meter.jsonl"; }
CHK="3 pages opened 2026-12-08 (#1958): Latin 69dbcbde p12 against its image (letter misreads; lines in order, nothing invented); French 69ee4f13 p73 matches its image; Sanskrit 6a94d610 nonsense, dropped."

meter writers-start
node --env-file="$E" scripts/batch/claude-translate.mjs read --model=haiku --per-call=1 --page-ids-file="$R/ids-all.json" --out="$R/arms/haiku" --job=haiku-translation-1958 --ocr-checked="$CHK" > "$R/haiku.log" 2>&1 &
node --env-file="$E" scripts/batch/claude-translate.mjs read --model=sonnet --per-call=1 --page-ids-file="$R/ids-panel.json" --out="$R/arms/sonnet" --job=haiku-translation-1958 --ocr-checked="$CHK" > "$R/sonnet.log" 2>&1 &
node --env-file="$E" scripts/batch/claude-translate.mjs read --model=opus --per-call=1 --page-ids-file="$R/ids-panel.json" --out="$R/arms/opus" --job=haiku-translation-1958 --ocr-checked="$CHK" > "$R/opus.log" 2>&1 &
wait
meter writers-end
grep -h "STOPPED" "$R"/haiku.log "$R"/sonnet.log "$R"/opus.log && { echo "a writer stopped on a usage limit: re-run after the reset"; exit 3; }

# Flash-Lite reads the new pages only (the panel's Flash-Lite English is #1923's, stored).
mkdir -p "$R/arms/haiku-new" && ln -sfn ../haiku/prompts "$R/arms/haiku-new/prompts"
node -e "
const fs=require('fs'),p=require('path'),R='$R';const ids=new Set(JSON.parse(fs.readFileSync(R+'/ids-new.json')));
for(const id of ids){const m=p.join(R,'arms/haiku',id+'.meta.json');if(!fs.existsSync(m))continue;const j=JSON.parse(fs.readFileSync(m));if(j.exit!==0)continue;
fs.copyFileSync(m,p.join(R,'arms/haiku-new',id+'.meta.json'));fs.copyFileSync(p.join(R,'arms/haiku',id+'.txt'),p.join(R,'arms/haiku-new',id+'.txt'));}"
node --env-file="$E" scripts/eval/lite-vs-hydrogen-1923/lite-arm.mjs --hydrogen="$R/arms/haiku-new" --out="$R/arms/lite/tr" --max-usd=5 > "$R/lite.log" 2>&1 || { echo "lite arm failed"; tail -5 "$R/lite.log"; exit 1; }

node --env-file="$E" scripts/eval/haiku-translation-1958/packet.mjs --run="$R" --out="$R/judge" || exit 1
cp scripts/eval/route-judge-6740/results/haiku-translation-1958/recipe.json "$R/judge/recipe.json"
node scripts/eval/route-judge-6740/paired-arm.mjs check --out="$R/judge" || { echo "paired-arm check failed: no judge call made"; exit 1; }

meter judge-start
MAX_THINKING_TOKENS=0 node scripts/eval/haiku-translation-1958/judge.mjs --out="$R/judge" --model=opus --par=3 > "$R/judge-opus.log" 2>&1; rc=$?
meter judge-end
[ $rc -eq 0 ] || { echo "opus judge stopped (rc=$rc): re-run to resume"; exit 3; }
MAX_THINKING_TOKENS=0 node scripts/eval/haiku-translation-1958/judge.mjs --out="$R/judge" --model=sonnet --ids="$R/judge/second-judge-ids.json" --par=3 > "$R/judge-sonnet.log" 2>&1 || { echo "sonnet judge stopped: re-run to resume"; exit 3; }
meter all-end
echo "RUN DONE"
