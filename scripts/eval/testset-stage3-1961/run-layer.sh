#!/usr/bin/env bash
# PRIOR ART: scripts/eval/capacity-1380/writers.sh (the production readers run one stage at a time, with a meter read between) — same shape here:
# one frame cell at a time: read it with Flash-Lite (paid API, capped) and Sonnet (claude-ocr.mjs), build the packet, judge it (judge.mjs),
# read the meter. Stops before a cell the cap cannot take. Usage: run-layer.sh <cap-percent> "<cell>" ["<cell>" ...]
set -u
CAP=$1; shift
R=$(cd "$(dirname "$0")/../../.." && pwd); cd "$R"
S=${JOB_SCRATCH:-/data/scratch/sl/jobs/testset-stage3-1961}
ENVF=/root/sourcelibrary/.env.production.local; N="node --env-file=$ENVF"; export CANDIDATE_READS=on
# the usage endpoint answers intermittently (2026-12-08: 5 empty minutes): retry, and the caller stops when it never answers
meter() { local v i; for i in 1 2 3 4 5 6 7 8 9 10; do v=$(python3 /root/bin/claude-login-read.py | grep -o '"percent_precise": [0-9.]*' | head -1 | sed 's/.*: //'); [ -n "$v" ] && { echo "$v"; return; }; sleep 45; done; }
ARMS=${ARMS:-"sonnet"}
for CELL in "$@"; do
  slug=$(echo "$CELL" | tr '/' '_')
  before=$(meter); [ -z "$before" ] && { echo "METER UNREADABLE: stopping (the cap is not enforceable)" | tee -a $S/layer.log; exit 5; }
  echo "$(date -u +%T) cell $CELL: meter $before (cap $CAP)" | tee -a $S/layer.log
  if python3 -c "import sys; sys.exit(0 if float('$before') + float('${MARGIN:-1.7}') > float('$CAP') else 1)"; then echo "STOP before $CELL: $before + one cell (1.7) is over the cap $CAP" | tee -a $S/layer.log; exit 3; fi
  node -e "
const fs=require('fs');const s=JSON.parse(fs.readFileSync('$S/layer-set.json'));const r=s.filter(x=>x.frame_cell==='$CELL');
fs.writeFileSync('$S/layer-$slug-set.json',JSON.stringify(r));fs.writeFileSync('$S/layer-$slug-page-ids.json',JSON.stringify(r.map(x=>x.page_id)));console.log(r.length,'rows')" | tee -a $S/layer.log
  $N scripts/eval/testset-stage3-1961/read-lite.mjs --out=$S/reads/lite --page-ids-file=$S/layer-$slug-page-ids.json --concurrency=4 > $S/layer-$slug-lite.log 2>&1; echo "lite rc $?" >> $S/layer.log
  for m in $ARMS; do $N scripts/batch/claude-ocr.mjs --out=$S/reads/$m --page-ids-file=$S/layer-$slug-page-ids.json --model=$m --per-call=1 --concurrency=3 --reread --fresh --job=testset-stage3-1961 > $S/layer-$slug-$m.log 2>&1; echo "$m rc $?" >> $S/layer.log; done
  D=$S/judge-L-$slug; rm -rf $D; mkdir -p $D
  node scripts/eval/testset-stage3-1961/packet.mjs --dir=$S --set=layer-$slug-set.json --batch=L-$slug --out=$D --controls=2 --repeats=0 --arms=lite,$(echo $ARMS | tr ' ' ',') | tee -a $S/layer.log
  node scripts/eval/route-judge-6740/paired-arm.mjs init --out=$D > /dev/null
  python3 - <<PY
import json
p='$D/recipe.json'; r=json.load(open(p))
r.update({'question':'model','issue':1961,'stage':'ocr','baseline':'lite','arms':['lite']+'$ARMS'.split(),'batch':{'pages_per_call':1,'tested':None},
 'noise_floor':{'repeat_kind':'repeat','from':'scripts/eval/route-judge-6740/results/testset-stage3-1961/gate-b/paired-score.json'},'feeds':'cost',
 'router_evidence':'none — one cell of the sealed set, a pointer; no routing change in #1961'})
json.dump(r,open(p,'w'),indent=1)
PY
  node scripts/eval/route-judge-6740/paired-arm.mjs check --out=$D >> $S/layer.log 2>&1 || { echo "CHECK FAILED $CELL" | tee -a $S/layer.log; exit 4; }
  for k in 1 2 3 4; do
    node scripts/eval/route-judge-6740/judge.mjs judge --out=$D --concurrency=4 --limit=400 >> $S/layer-$slug-judge.log 2>&1; rc=$?
    [ $rc = 3 ] && { echo "JUDGE BLOCKED (quota) at $CELL" | tee -a $S/layer.log; exit 3; }
    left=$(node -e "const fs=require('fs');const pk=JSON.parse(fs.readFileSync('$D/packet.json')).items;const v=new Set(fs.readFileSync('$D/verdicts-opus.jsonl','utf8').split('\n').filter(Boolean).map(JSON.parse).filter(x=>x.verdict).map(x=>x.id));console.log(pk.filter(i=>!v.has(i.id)).length)")
    [ "$left" = 0 ] && break
  done
  after=$(meter); echo "$(date -u +%T) cell $CELL done: meter $after (this cell $(python3 -c "print(round($after-$before,1))") pts), judge items left $left" | tee -a $S/layer.log
done
echo "ALL CELLS DONE" | tee -a $S/layer.log
