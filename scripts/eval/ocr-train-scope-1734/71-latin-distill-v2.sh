#!/usr/bin/env bash
# timeout: 12h
# issue: 1734
# PRIOR ART: scripts/eval/latin-distill-6871/70-latin-distill.sh — the October task, copied; what differs is the job
# directory, the test leaves (the 288 typed reference pages, not the 99 #5924 leaves) and the 12 h cap.
# Latin print distillation v2 (scripts/eval/experiments/2026-12-03-latin-print-distill-v2-prereg-1734.md): LoRA-train
# GLM-OCR on ~5,000 stored agy reads, merge, then read the test leaves with the student (D2) and stock GLM-OCR (G2, same
# serve flags), plus the val pages (D2val). Files only: no page is written. Every server is stopped by its own pid.
# NOT YET RUN on the card: the session that queues it checks the paths below first.
set -uo pipefail
J=${J:-/root/jobs/latin-distill-v2-1734}; B=/root/jobs/latin-bakeoff-5924; VL=/root/bench/vl; PY=/root/jobs/mongol-synth-5664/venv/bin/python
export VLLM_USE_FLASHINFER_SAMPLER=0 HF_HUB_OFFLINE=1 OMP_NUM_THREADS=8
cd "$J"; mkdir -p out valin
log() { echo "$(date -u +%FT%TZ) $*" | tee -a "$J/task-progress.log"; }
gpu_mib() { nvidia-smi --query-gpu=memory.used --format=csv,noheader,nounits; }

log "train"
$PY train.py --train train.jsonl --val val.jsonl --img img --out run || { log "train failed rc=$?"; exit 3; }

for id in $(python3 -c "import json;[print(json.loads(l)['id']) for l in open('val.jsonl')]"); do [ -e "img/$id.jpg" ] && ln -sf "$J/img/$id.jpg" "valin/$id.jpg"; done

SP=
serve() {  # serve <model> <name>
  nohup "$VL/bin/vllm" serve "$1" --served-model-name m --port 8010 --host 127.0.0.1 --gpu-memory-utilization 0.6 \
    --max-model-len 16384 --limit-mm-per-prompt '{"image":1}' > "$J/serve-$2.log" 2>&1 < /dev/null &
  SP=$!
  for i in $(seq 1 120); do curl -sf http://127.0.0.1:8010/v1/models >/dev/null 2>&1 && return 0; kill -0 $SP 2>/dev/null || break; sleep 5; done
  log "serve $2 did not start"; return 1
}
stop() {
  [ -n "$SP" ] && { pkill -TERM -P "$SP" 2>/dev/null; kill "$SP" 2>/dev/null; }
  for i in $(seq 1 30); do [ "$(gpu_mib)" -lt 600 ] && break; sleep 2; done
  [ "$(gpu_mib)" -ge 600 ] && { pkill -KILL -P "$SP" 2>/dev/null; kill -9 "$SP" 2>/dev/null; sleep 5; }
  SP=
}
read_arm() {  # read_arm <arm> <img dir>
  timeout 3600 "$VL/bin/python" "$B/code/read.py" glm "$2" "$J/out/$1.jsonl" --url http://127.0.0.1:8010/v1 --max-tokens 6000 --clients 16 >> "$J/read-$1.log" 2>&1
  log "$1: $(tr -d '\n ' < "$J/out/$1.jsonl.run.json" 2>/dev/null)"
}
trap stop EXIT

log "serve student"
serve "$J/run/merged" D2 && { read_arm D2 "$J/testin"; read_arm D2val "$J/valin"; }
stop
log "serve stock GLM-OCR (G2 control)"
serve zai-org/GLM-OCR G2 && read_arm G2 "$J/testin"
stop
log "done; GPU $(gpu_mib) MiB"
