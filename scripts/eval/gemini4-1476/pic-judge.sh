#!/usr/bin/env bash
# v3#1476, picture record: flash-low's stored #1380 records and each Gemini 4 arm's records of the same 80 pictures (plus
# the #1353 wrong-context controls), judged in ONE blind shuffled stream by the #1353/#1380 judge (run.mjs judge-multi:
# same judgePrompt and packets as judge-arm). Arms get NEUTRAL codes c-p1..c-p5 in a shuffled order; the code->model map
# is written to arms.json for the scorer and never reaches the judge. The quote check (run.mjs check) runs first.
#   bash scripts/eval/gemini4-1476/pic-judge.sh BASE [--par=4]   -> BASE/pic-judge/{arms.json, check.jsonl, judge-key-multi.json, verdicts-opus-multi.jsonl}
# PRIOR ART: scripts/eval/picture-meaning-1353/run.mjs (check, judge-multi: used unchanged); capacity-1380/judges.sh
#   (one judge-arm per engine, separate streams: what this replaces for the Gemini 4 rerun).
set -eu
BASE=$1; PAR=${2:---par=4}
ROOT=$(cd "$(dirname "$0")/../../.." && pwd); cd "$ROOT"
N="node --env-file=/root/sourcelibrary/.env.production.local"
D=$BASE/pic-judge; mkdir -p $D
for f in sample.jsonl pool.jsonl controls.json img; do ln -sfn $BASE/run1380/pic/$f $D/$f; done
python3 - "$BASE" <<'PY'
import json, random, os, sys
base = sys.argv[1]; d = f"{base}/pic-judge"
srcs = {"flash-low": f"{base}/run1380/pic/records-c-agy.jsonl"}
for m in ["gemini-4-neon-low", "gemini-4-neon-medium", "gemini-4-carbon-low", "gemini-4-hydrogen-low"]:
    f = f"{base}/arms/{m}/pic/records-c-agy.jsonl"
    if os.path.exists(f): srcs[m] = f
arms = list(srcs); random.Random(1476).shuffle(arms)
codes = {f"c-p{i+1}": a for i, a in enumerate(arms)}
for c, a in codes.items():
    open(f"{d}/records-{c}.jsonl", "w").write(open(srcs[a]).read())
json.dump(codes, open(f"{d}/arms.json", "w"), indent=1)
print(" ".join(codes))
PY
ARMS=$(python3 -c "import json;print(','.join(json.load(open('$D/arms.json'))))")
$N scripts/eval/picture-meaning-1353/run.mjs check --out=$D
$N scripts/eval/picture-meaning-1353/run.mjs judge-multi --arms=$ARMS --out=$D $PAR
