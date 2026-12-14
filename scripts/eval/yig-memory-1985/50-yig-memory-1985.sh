#!/usr/bin/env bash
# timeout: 50m
# issue: 1985
# 50-yig-memory-1985 (job yig-memory): the Yigdzin memorisation test, preregistered in
# scripts/eval/yig-memory-1985/PREREG.md before this ran. 194 local crops (38 pages: unmasked leaves, the masked
# leaf, unmasked and masked whole page) through the lane's own worker (yig_leaf_worker.py, path rows), BDRC/tibetan-ocr
# @50506eb6 on vLLM 0.29 (the yig-vllm-6871 venv). Files only, under /root/jobs/yig-memory. No Mongo, no fetch.
# Named 50- so it sorts before the zy-ocr chunks; expected ~3 min of GPU after a ~1 min load.
set -uo pipefail
J=/root/jobs/yig-memory; W=$J/work; PY=/root/jobs/yig-vllm-6871/venv/bin/python
MODEL=$J/hf/hub/models--BDRC--tibetan-ocr/snapshots/50506eb6d8ed8738df86b448f6f6cdc688de29ea
export VLLM_USE_FLASHINFER_SAMPLER=0 OCR_VLLM_IMAGE_TOKEN_POSITIONS=sequential PYTHONFAULTHANDLER=1 HF_HUB_OFFLINE=1 HF_HOME=$J/hf
unset OMP_NUM_THREADS   # libgomp fork deadlock (2026-10-26 parity note)
export TMPDIR=$J/tmp; mkdir -p "$TMPDIR" "$W/read/out"; cd "$W/read"
ts() { date -u +%FT%TZ; }
echo "$(ts) start; card: $(nvidia-smi --query-gpu=memory.used,memory.total --format=csv,noheader)"
( while :; do echo "$(date +%s) $(nvidia-smi --query-compute-apps=pid,used_memory --format=csv,noheader,nounits | tr '\n' ';')"; sleep 5; done ) > vram.log 2>&1 &
VP=$!; trap 'kill $VP 2>/dev/null' EXIT
setsid "$PY" "$J/runner/yig_leaf_worker.py" --todo todo.jsonl --out "$W/read/out" --model "$MODEL" \
  --gpu-util 0.4 --batch 64 --max-num-seqs 64 --threads 4 >> worker.log 2>&1 &
P=$!; T0=$(date +%s)
while kill -0 $P 2>/dev/null; do
  sleep 10
  if [ $(( $(date +%s) - T0 )) -ge 2400 ]; then echo "$(ts) WATCHDOG 2400s"; kill -ABRT -- -$P; sleep 15; kill -9 -- -$P; break; fi
done
wait $P; RC=$?
for i in $(seq 1 30); do pgrep -g $P >/dev/null 2>&1 || break; sleep 2; done
echo "$(ts) rc=$RC reads=$(ls "$W/read/out/txt" 2>/dev/null | wc -l)/194 card after: $(nvidia-smi --query-gpu=memory.used --format=csv,noheader)"
echo "$RC" > "$W/read/DONE"
