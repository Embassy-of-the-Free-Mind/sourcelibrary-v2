#!/usr/bin/env bash
# timeout: 22h
# issue: 845
# PRIOR ART: scripts/eval/route-judge-6740/results/cjk-gpu-opus-845/bin/run.sh (the server config the Korean route was
# measured on: PaddleOCR-VL-1.6-0.9B through the genai vLLM server, vllm.yaml gpu-memory-utilization 0.35, max width
# 2400, layout off) and scripts/gpu/paddle-print-gpu.sh (re-read the manifest while prep appends, a worker that exits 3
# is restarted, run.json provenance, stop the server by its pid). Neither fits as is: run.sh reads a fixed 40-leaf
# list; paddle-print-gpu.sh starts the server without the measured backend config and points at the #6101 lane dir.
#
# The GPU half of the Korean hanmun print release (#845, job kor-release-845): PaddleOCR-VL drafts of every leaf in
#   $T/manifest.tsv (the 23 test leaves, read first: gate 1's recheck) and then $J/manifest.tsv (all 63 books; prep.mjs
#   appends to it while this runs, so it is read again until a pass finds no new line and prep has logged PREP).
# Queue on gex45:  cp scripts/workers/kor-print-845/gpu-task.sh /tmp/k.sh && /root/bin/gpu-queue.sh add /tmp/k.sh 06-kor-release-845
# Writes only files: $ROOT/out/<bid>/<pn>-<side>.txt|.err and $J/runs/<name>.json. Nothing here writes to Mongo.
set -uo pipefail
J=${LANE_DIR:-/root/jobs/kor-release-845/lane}
T=${TEST_DIR:-/root/jobs/kor-release-845/t23}
CODE=${CODE_DIR:-/root/worktrees/job-kor-release-845}
NAME=${GPU_TASK_NAME:-$(basename "$PWD")}
W=${CLIENTS:-4}
PORT=8121
DEADLINE=$(( $(date +%s) + ${DEADLINE_H:-21} * 3600 ))
export VLLM_USE_FLASHINFER_SAMPLER=0 HF_HUB_OFFLINE=1
gpu_mib() { nvidia-smi --query-gpu=memory.used --format=csv,noheader,nounits; }
stop_server() {
  [ -n "${SP:-}" ] && { pkill -TERM -P "$SP" 2>/dev/null; kill "$SP" 2>/dev/null; }
  sleep 8; pkill -9 -f "[p]addlex_genai_server.*--port $PORT"; sleep 3
  for i in $(seq 1 30); do [ "$(gpu_mib)" -lt 600 ] && break; sleep 2; done
  echo "$(date -u +%FT%TZ) server stopped, GPU $(gpu_mib) MiB"
}
trap stop_server EXIT
mkdir -p "$J/runs" "$J/gpu/$NAME"
cp "$CODE/scripts/gpu/paddle-zh-run.py" "$J/gpu/$NAME/paddle-zh-run.py"
printf 'gpu-memory-utilization: 0.35\nmax-num-seqs: 32\n' > "$J/gpu/$NAME/vllm.yaml"
WF=/root/.paddlex/official_models/PaddleOCR-VL-1.6/model.safetensors
read -r PV POV PXV < <(/root/pz/venv/bin/python -c 'import paddle, paddleocr, paddlex; print(paddle.__version__, paddleocr.__version__, paddlex.__version__)' 2>/dev/null)
VV=$(/root/pz/srv/bin/python -c 'import vllm; print(vllm.__version__)' 2>/dev/null)
cat > "$J/runs/$NAME.json" <<EOF
{"run": "$NAME", "issue": 845, "host": "$(hostname)", "gpu": "$(nvidia-smi --query-gpu=name --format=csv,noheader | head -1)",
 "backend": "server", "backend_config": {"gpu-memory-utilization": 0.35, "max-num-seqs": 32}, "max_width": 2400, "workers": $W, "layout": 0,
 "vllm_version": "$VV", "paddle_version": "$PV", "paddleocr_version": "$POV", "paddlex_version": "$PXV",
 "weights_files": ["PaddleOCR-VL-1.6/model.safetensors"], "weights_sha256": "$(sha256sum "$WF" | cut -d' ' -f1)",
 "started_at": "$(date -u +%FT%TZ)", "runner": "scripts/gpu/paddle-zh-run.py"}
EOF
PATH=/root/pz/srv/bin:$PATH nohup /root/pz/srv/bin/paddlex_genai_server --model_name PaddleOCR-VL-1.6-0.9B --backend vllm --port $PORT --backend_config "$J/gpu/$NAME/vllm.yaml" > "$J/gpu/$NAME/serve.log" 2>&1 < /dev/null &
SP=$!
for i in $(seq 1 120); do curl -sf http://127.0.0.1:$PORT/v1/models >/dev/null 2>&1 && break; sleep 5; done
curl -sf http://127.0.0.1:$PORT/v1/models >/dev/null || { echo "genai server did not come up"; tail -20 "$J/gpu/$NAME/serve.log"; exit 1; }
echo "$(date -u +%FT%TZ) server up, GPU $(gpu_mib) MiB, $W clients"
read_pass() {   # <manifest> <root>
  local man=$1 root=$2 pids=() w
  for w in $(seq 0 $((W - 1))); do
    ( while :; do
        /root/pz/venv/bin/python "$J/gpu/$NAME/paddle-zh-run.py" --manifest "$man" --root "$root" --worker $w --workers $W \
          --page-timeout 120 --layout 0 --backend server --server-url http://127.0.0.1:$PORT/v1 --prefetch 3 --deadline "$DEADLINE" >> "$J/gpu/$NAME/worker-$w.log" 2>&1
        rc=$?; echo "$(date -u +%FT%TZ) worker $w rc=$rc ($man)" >> "$J/gpu/$NAME/restarts.log"; [ $rc -eq 3 ] || break
      done ) & pids+=($!)
  done
  wait "${pids[@]}"
}
[ -s "$T/manifest.tsv" ] && { echo "$(date -u +%FT%TZ) test leaves"; read_pass "$T/manifest.tsv" "$T"; }
prev=-1
while [ "$(date +%s)" -lt "$DEADLINE" ]; do
  n=$(wc -l < "$J/manifest.tsv" 2>/dev/null || echo 0)
  if [ "$n" = "$prev" ]; then
    [ "$(grep -c ' PREP shard' "$J/prep.log" 2>/dev/null)" -ge "${PREP_SHARDS:-3}" ] && break
    sleep 120; continue
  fi
  prev=$n; echo "$(date -u +%FT%TZ) pass over $n manifest lines"
  read_pass "$J/manifest.tsv" "$J"
done
echo "$(date -u +%FT%TZ) done: $(find "$J/out" -name '*.txt' 2>/dev/null | wc -l) txt, $(find "$J/out" -name '*.err' 2>/dev/null | wc -l) err; GPU $(gpu_mib) MiB"
