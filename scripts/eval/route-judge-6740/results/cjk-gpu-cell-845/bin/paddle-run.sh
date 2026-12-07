# PRIOR ART: scripts/gpu/paddle-print-gpu.sh (the #6101 print lane) — the same server and flags at gpu-memory 0.35 on port 8119; the run's record.
#!/usr/bin/env bash
# PaddleOCR-VL-1.6 over the #845 cell-test print leaves, as paddle-print-gpu.sh runs the #6101 print lane
# (genai vLLM server, layout off, 90 s a leaf, max-width 2400), but at gpu-memory-utilization 0.35 and on port 8119.
set -uo pipefail
R=/root/jobs/cjk-gpu-cell-845/paddle; cd $R
export VLLM_USE_FLASHINFER_SAMPLER=0 HF_HUB_OFFLINE=1
gpu_mib() { nvidia-smi --query-gpu=memory.used --format=csv,noheader,nounits; }
stop_server() { [ -n "${SP:-}" ] && { pkill -TERM -P "$SP" 2>/dev/null; kill "$SP" 2>/dev/null; }; sleep 8; pkill -9 -f "[p]addlex_genai_server.*--port 8119"; sleep 3; echo "$(date -u +%FT%TZ) server stopped, GPU $(gpu_mib) MiB"; }
trap stop_server EXIT
echo "$(date -u +%FT%TZ) lock held; GPU $(gpu_mib) MiB"
read -r PV POV PXV < <(/root/pz/venv/bin/python -c 'import paddle, paddleocr, paddlex; print(paddle.__version__, paddleocr.__version__, paddlex.__version__)' 2>/dev/null)
VV=$(/root/pz/srv/bin/python -c 'import vllm; print(vllm.__version__)' 2>/dev/null)
WF=/root/.paddlex/official_models/PaddleOCR-VL-1.6/model.safetensors
echo "{\"host\":\"$(hostname)\",\"gpu\":\"$(nvidia-smi --query-gpu=name --format=csv,noheader|head -1)\",\"backend\":\"server\",\"layout\":0,\"vllm\":\"$VV\",\"paddle\":\"$PV\",\"paddleocr\":\"$POV\",\"paddlex\":\"$PXV\",\"weights_sha256\":\"$(sha256sum $WF|cut -d' ' -f1)\",\"started_at\":\"$(date -u +%FT%TZ)\"}" > run.json
PATH=/root/pz/srv/bin:$PATH nohup /root/pz/srv/bin/paddlex_genai_server --model_name PaddleOCR-VL-1.6-0.9B --backend vllm --port 8119 --backend_config $R/vllm.yaml > serve.log 2>&1 < /dev/null &
SP=$!
for i in $(seq 1 120); do curl -sf http://127.0.0.1:8119/v1/models >/dev/null 2>&1 && break; sleep 5; done
curl -sf http://127.0.0.1:8119/v1/models >/dev/null || { echo "server did not come up"; tail -30 serve.log; exit 1; }
echo "$(date -u +%FT%TZ) server up, GPU $(gpu_mib) MiB"
DL=$(( $(date +%s) + 3600 ))
for pass in 1 2; do
  pids=()
  for w in 0 1; do
    ( while :; do /root/pz/venv/bin/python paddle-zh-run.py --manifest manifest.tsv --root $R --worker $w --workers 2 --page-timeout 90 --layout 0 --backend server --server-url http://127.0.0.1:8119/v1 --prefetch 2 --deadline $DL >> worker-$w.log 2>&1; rc=$?; echo "worker $w rc=$rc" >> restarts.log; [ $rc -eq 3 ] || break; done ) & pids+=($!)
  done
  wait "${pids[@]}"
  # pass 2 retries the .err leaves once (a timed-out leaf)
  [ $pass = 1 ] && for e in $(find out -name '*.err'); do mv "$e" "$e.1"; done
done
echo "$(date -u +%FT%TZ) done: $(find out -name '*.txt' | wc -l) txt, $(find out -name '*.err' | wc -l) err"
