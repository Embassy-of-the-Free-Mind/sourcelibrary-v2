#!/usr/bin/env bash
# v3#1821 arms, through the production readers, read-only (no apply here; writes are a later, separate step).
# PRIOR ART: scripts/eval/haiku-cell-1548/arms.sh (the Hydrogen block-of-4 read, same flags) and route-judge-6740/judge.mjs
# `correct` (the Opus correct.mjs call and the agy correct-mode call with the fc template, same flags).
#   bash scripts/eval/latin-flash3-1821/arms.sh h4read|h4corr|opus RUNDIR IDS_FILE [POOL]
#   h4read  agy-h4-low@4-read: IDS_FILE lists every page of each drawn page's block of 4 (cli-ocr.mjs cuts calls of 4
#           consecutive pages of a book). --fresh: a new call, and the read is still kept in candidate-reads (the lane
#           may reuse it).
#   h4corr  3flash>agy-h4-low: Hydrogen low corrects the stored text, one page a call, the fc template
#           (RUNDIR/fc-correct-prompt.txt), CANDIDATE_READS=off, as judge.mjs correct --by=agy.
#   opus    3flash>opus: correct.mjs --model=opus --fresh, CANDIDATE_READS=off, as judge.mjs correct --by=opus.
set -u
ARM=$1; R=$2; IDS=$3; POOL=${4:-milo}
ROOT=$(cd "$(dirname "$0")/../../.." && pwd); cd "$ROOT"
N="node --env-file=/root/sourcelibrary/.env.production.local"
JOB=latin-flash3-1821
case "$ARM" in
  h4read)
    export AGY_HOME=/root/.agy-$POOL AGY_JOB=$JOB
    $N scripts/batch/cli-ocr.mjs read --out=$R/reads-h4 --page-ids-file=$IDS --model=gemini-4-hydrogen-low --per-call=4 --concurrency=2 --fresh --stop-on-quota --job=$JOB >> $R/h4read.log 2>&1 ;;
  h4corr)
    export AGY_HOME=/root/.agy-$POOL AGY_JOB=$JOB CANDIDATE_READS=off
    $N scripts/batch/cli-ocr.mjs read --out=$R/corr-h4 --page-ids-file=$IDS --model=gemini-4-hydrogen-low --correct-prompt=$R/fc-correct-prompt.txt --lane=route-judge-6740-eval --concurrency=2 --fresh --stop-on-quota --job=$JOB >> $R/h4corr.log 2>&1 ;;
  opus)
    mkdir -p $R/corr-opus
    python3 -c "import json,sys; [print(json.dumps({'page_id': i})) for i in json.load(open(sys.argv[1]))]" $IDS > $R/corr-opus/manifest.jsonl
    CANDIDATE_READS=off $N scripts/batch/ocr-convergence/correct.mjs --set-dir=$R/corr-opus --model=opus --per-call=10 --concurrency=3 --job=$JOB --fresh >> $R/opus.log 2>&1 ;;
  *) echo "usage: arms.sh h4read|h4corr|opus RUNDIR IDS_FILE [POOL]"; exit 2 ;;
esac
echo "done $ARM rc=$? $(date -u +%FT%TZ)" >> $R/arms.done
