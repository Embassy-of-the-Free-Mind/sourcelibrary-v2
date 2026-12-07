#!/usr/bin/env bash
# timeout: 9h
# issue: 5122
# PRIOR ART: scripts/eval/page-classifier-5122/gpu-task.sh — the pilot's task (same server flags, same prompt, same
# so400m arm) over the labelled manifest; this is its production twin for ONE chunk of sampled pages
# (sample-pages.mjs), adding the fetch ledger (sha256 of the fetched bytes), the fitted probe, and a VRAM check.
#
# Pre-read page classifier (#5122, `pages.page_class`), one chunk: fetch the images, Qwen3-VL-8B-Instruct-FP8 zero-shot
# (the pilot's vlm-classify.py prompt), then SigLIP2-so400m features + the fitted probes, joined into
# <chunk-dir>/predictions.jsonl. Writes files only — NOTHING here writes to Mongo; write-page-class.mjs does, later
# (nightly, write-finished-chunks.sh). Stops every model it starts (own process group), and checks the card before loading one.
#
# Queue one chunk (the queue copies the file, so bake the chunk path in):
#   sed "s#__CHUNK__#/root/jobs/page-class-5122/chunks/manifest-c000.jsonl#" gpu-task.sh > /tmp/zz-page-class-5122-c000.sh
#   /root/bin/gpu-queue.sh add /tmp/zz-page-class-5122-c000.sh
# Or run directly:  CHUNK=<manifest.jsonl> CODE=<checkout>/scripts flock /root/gpu.lock bash gpu-task.sh
# Env: CODE (scripts dir of a checkout, default /root/sourcelibrary/scripts), MODEL (the train-probe.py joblib),
#      KEEP_IMG=1 keeps the resized images (default: deleted once predictions exist; the sha256 is kept).
# Exit 75 + a YIELDED line if the card never had room for the VLM (resumable: re-add it).
set -uo pipefail
CHUNK=${CHUNK:-__CHUNK__}
CODE=${CODE:-/root/sourcelibrary/scripts}
# the fitted probe lives outside job scratch (which is archived when idle); sha256 e2c6d949f37f…, retrain: train-probe.py
MODEL=${MODEL:-/root/models/page-classifier-5122-v1/page-classifier-5122-v1.joblib}
VL=/root/bench/vl; PY="$VL/bin/python"; M=$CODE/maintenance/page-class-5122; E=$CODE/eval/page-classifier-5122
PORT=${PORT:-8122}; UTIL=0.6; VLM_MODEL=Qwen/Qwen3-VL-8B-Instruct-FP8
[ -f "$CHUNK" ] || { echo "no chunk manifest: $CHUNK"; exit 2; }
[ -f "$MODEL" ] || { echo "no probe model: $MODEL (train-probe.py)"; exit 2; }
name=$(basename "$CHUNK" .jsonl); D=$(dirname "$CHUNK")/$name; mkdir -p "$D"
RUN="page-class-5122-v1/$name"
now() { date -u +%Y-%m-%dT%H:%M:%SZ; }
vram() { nvidia-smi --query-gpu=memory.used --format=csv,noheader,nounits | head -1; }
[ -f "$D/RUN.json" ] || printf '{"run":"%s","probe_version":"page-classifier-5122-v1","probe":"siglip2-so400m-tiles+lr/page-classifier-5122-v1","vlm_model":"Qwen3-VL-8B-Instruct-FP8","at":"%s","chunk":"%s"}\n' "$RUN" "$(now)" "$CHUNK" > "$D/RUN.json"
n=$(wc -l < "$CHUNK"); echo "$(now) chunk $name: $n pages, run $RUN"

t0=$(date +%s)
"$PY" -I "$M/classify-chunk.py" fetch "$CHUNK" "$D/img" "$D/fetch.jsonl" || exit 3
t1=$(date +%s)

if [ ! -s "$D/vlm.done" ]; then
  # the VLM at util 0.6 needs 0.6 × the card free; other jobs may share the card — wait (20 min), never kill them
  total=$(nvidia-smi --query-gpu=memory.total --format=csv,noheader,nounits | head -1)
  need=$(( total * 62 / 100 ))
  for i in $(seq 1 40); do
    nvidia-smi; free=$(( total - $(vram) ))
    [ "$free" -ge "$need" ] && break
    [ "$i" -eq 40 ] && { echo "YIELDED: card has ${free} MiB free, the VLM needs ${need}"; exit 75; }
    echo "$(now) waiting: ${free} MiB free, need ${need}"; sleep 30
  done
  VLLM_USE_DEEP_GEMM=0 setsid "$VL/bin/vllm" serve "$VLM_MODEL" --served-model-name m --port "$PORT" --host 127.0.0.1 \
    --gpu-memory-utilization $UTIL --max-model-len 6144 --limit-mm-per-prompt '{"image":1,"video":0}' --max-num-seqs 16 \
    > "$D/serve.log" 2>&1 < /dev/null &
  PID=$!
  stop() { kill -- -"$PID" 2>/dev/null; for i in $(seq 1 30); do kill -0 "$PID" 2>/dev/null || break; sleep 2; done; kill -9 -- -"$PID" 2>/dev/null; true; }
  trap stop EXIT
  for i in $(seq 1 120); do curl -sf "http://127.0.0.1:$PORT/v1/models" >/dev/null && break; kill -0 $PID || { tail -20 "$D/serve.log"; exit 3; }; sleep 5; done
  echo "vram with VLM up: $(vram) MiB" | tee "$D/vram-up.txt"
  t2=$(date +%s)
  VLM_URL="http://127.0.0.1:$PORT/v1/chat/completions" "$PY" -I "$E/vlm-classify.py" "$CHUNK" "$D/img" "$D/vlm.jsonl" 16
  t3=$(date +%s)
  stop; trap - EXIT; sleep 5
  echo "$(( t3 - t2 ))" > "$D/vlm.done"
  echo "vram after VLM stopped: $(vram) MiB"
fi
t4=$(date +%s)
DEVICE=cuda "$PY" -I "$M/classify-chunk.py" probe "$CHUNK" "$D/img" "$MODEL" "$D/probe.jsonl" || exit 4
t5=$(date +%s)
"$PY" -I "$M/classify-chunk.py" join "$CHUNK" "$D/fetch.jsonl" "$D/vlm.jsonl" "$D/probe.jsonl" "$D/predictions.jsonl" "$RUN" || exit 5
printf '{"pages":%s,"fetch_s":%s,"vlm_s":%s,"probe_s":%s,"vram_up":"%s"}\n' "$n" "$((t1-t0))" "$(cat "$D/vlm.done")" "$((t5-t4))" "$(cat "$D/vram-up.txt" 2>/dev/null | tr -dc 0-9)" > "$D/timing.json"
cat "$D/timing.json"
[ "${KEEP_IMG:-0}" = 1 ] || rm -rf "$D/img"
echo "$(now) done: $(wc -l < "$D/predictions.jsonl") predictions -> $D/predictions.jsonl; card now $(vram) MiB"
