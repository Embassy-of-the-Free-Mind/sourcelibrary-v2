#!/usr/bin/env bash
# PRIOR ART: scripts/eval/capacity-1380/writers.sh (the production read stages run read-only, one engine at a time,
# each stage's start and end logged; followed here unchanged in shape). scripts/batch/claude-ocr.mjs and cli-ocr.mjs are
# the readers, run as they are: they write files under OUT and no page, book or picture; CANDIDATE_READS=off keeps every
# read out of R2. The readers do record the job's book list in lane_job_books (a registry row, not page data).
#
# #1382 candidate arms on the validation pages (build.mjs candidates → candidate-page-ids.json):
#   bash scripts/eval/known-errors-1382/arms.sh claude OUT     # haiku, sonnet, opus, then haiku again (the noise floor)
#   bash scripts/eval/known-errors-1382/arms.sh agy OUT        # agy gemini-3.8-flash-low on the milo pool
# A new engine: add its reader here, or put its reads as OUT/arms/<name>/<page_id>.txt and run score.mjs --arm=<name>.
# Stops before a Claude stage when this login's week is past 80% (claude-login-read.py, no model call). Arms can run as
# parallel chains: ARMS="opus" arms.sh claude OUT & ARMS="sonnet haiku-2" arms.sh claude OUT.
set -u
CHAIN=$1; OUT=$2
ROOT=$(cd "$(dirname "$0")/../../.." && pwd); cd "$ROOT"
ENVF=/root/sourcelibrary/.env.production.local
export CANDIDATE_READS=off JOB_NAME=${JOB_NAME:-evalsets-1382}
N="node --env-file=$ENVF"
IDS=$OUT/candidate-page-ids.json
mkdir -p "$OUT/arms" "$OUT/logs"
stage() { # name cmd...
  local name=$1; shift
  echo "{\"stage\":\"$name\",\"start\":\"$(date -u +%FT%TZ)\"}" >> "$OUT/arms/stages.jsonl"
  "$@" > "$OUT/logs/arm-$name.log" 2>&1; local rc=$?
  echo "{\"stage\":\"$name\",\"end\":\"$(date -u +%FT%TZ)\",\"rc\":$rc}" >> "$OUT/arms/stages.jsonl"
  return $rc
}
week() { python3 /root/bin/claude-login-read.py 2>/dev/null | awk '/^USAGE /{sub(/^USAGE [^ ]+ /,""); print; exit}' | python3 -c 'import json,sys; j=json.load(sys.stdin); print(int(next((x["percent"] for x in j.get("limits",[]) if x["kind"]=="weekly_all"), j["seven_day"]["utilization"])))'; }
if [ "$CHAIN" = claude ]; then
  for arm in ${ARMS:-haiku sonnet opus haiku-2}; do
    w=$(week); echo "{\"stage\":\"$arm\",\"claude_week\":${w:-null},\"at\":\"$(date -u +%FT%TZ)\"}" >> "$OUT/arms/stages.jsonl"
    if [ -z "$w" ] || [ "$w" -ge 80 ]; then echo "BLOCKED: Claude week at ${w:-unknown}%: $arm not started" | tee -a "$OUT/arms/stages.jsonl"; exit 3; fi
    m=${arm%-2}
    stage "$arm" $N scripts/batch/claude-ocr.mjs --out=$OUT/arms/$arm --page-ids-file=$IDS --model=$m --per-call=1 --concurrency=2 --reread --fresh --job=evalsets-1382; rc=$?
    [ $rc -ne 0 ] && echo "stage $arm rc=$rc" && [ $rc -eq 3 ] && exit 3
  done
elif [ "$CHAIN" = agy ]; then
  export AGY_HOME=/root/.agy-milo
  stage agy $N scripts/batch/cli-ocr.mjs read --out=$OUT/arms/agy --page-ids-file=$IDS --model=gemini-3.8-flash-low --fresh --stop-on-quota --image-cache=$OUT/img --job=evalsets-1382
fi
echo "{\"chain\":\"$CHAIN\",\"done\":\"$(date -u +%FT%TZ)\"}" >> "$OUT/arms/stages.jsonl"
