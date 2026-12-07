#!/usr/bin/env bash
# PaddleOCR-VL-1.6 re-drafts for cjk-gpu-opus-845 on the full-resolution text-block crops: kor+jpr layout OFF (as the
# #6101 print lane and cjk-gpu-cell-845), jpr layout ON. Same server, flags and max-width 2400 as cjk-gpu-cell-845's run.sh.
set -uo pipefail
R=/root/jobs/cjk-gpu-opus-845/paddle; cd $R
export VLLM_USE_FLASHINFER_SAMPLER=0 HF_HUB_OFFLINE=1
gpu_mib() { nvidia-smi --query-gpu=memory.used --format=csv,noheader,nounits; }
stop_server() { [ -n "${SP:-}" ] && { pkill -TERM -P "$SP" 2>/dev/null; kill "$SP" 2>/dev/null; }; sleep 8; pkill -9 -f "[p]addlex_genai_server.*--port 8119"; sleep 3; echo "$(date -u +%FT%TZ) server stopped, GPU $(gpu_mib) MiB"; }
trap stop_server EXIT
echo "$(date -u +%FT%TZ) lock held; GPU $(gpu_mib) MiB"
read -r PV POV PXV < <(/root/pz/venv/bin/python -c 'import paddle, paddleocr, paddlex; print(paddle.__version__, paddleocr.__version__, paddlex.__version__)' 2>/dev/null)
VV=$(/root/pz/srv/bin/python -c 'import vllm; print(vllm.__version__)' 2>/dev/null)
WF=/root/.paddlex/official_models/PaddleOCR-VL-1.6/model.safetensors
echo "{\"host\":\"$(hostname)\",\"gpu\":\"$(nvidia-smi --query-gpu=name --format=csv,noheader|head -1)\",\"backend\":\"server\",\"max_width\":2400,\"vllm\":\"$VV\",\"paddle\":\"$PV\",\"paddleocr\":\"$POV\",\"paddlex\":\"$PXV\",\"weights_sha256\":\"$(sha256sum $WF|cut -d' ' -f1)\",\"started_at\":\"$(date -u +%FT%TZ)\"}" > run.json
PATH=/root/pz/srv/bin:$PATH nohup /root/pz/srv/bin/paddlex_genai_server --model_name PaddleOCR-VL-1.6-0.9B --backend vllm --port 8119 --backend_config $R/vllm.yaml > serve.log 2>&1 < /dev/null &
SP=$!
for i in $(seq 1 120); do curl -sf http://127.0.0.1:8119/v1/models >/dev/null 2>&1 && break; sleep 5; done
curl -sf http://127.0.0.1:8119/v1/models >/dev/null || { echo "server did not come up"; tail -30 serve.log; exit 1; }
echo "$(date -u +%FT%TZ) server up, GPU $(gpu_mib) MiB"
DL=$(( $(date +%s) + 3600 ))
for L in off on; do
  mkdir -p $L; m=manifest-$L.tsv; lay=$([ $L = on ] && echo 1 || echo 0)
  for pass in 1 2; do
    pids=()
    for w in 0 1; do
      ( while :; do /root/pz/venv/bin/python paddle-zh-run.py --manifest $m --root $R/$L --worker $w --workers 2 --page-timeout 120 --layout $lay --backend server --server-url http://127.0.0.1:8119/v1 --prefetch 2 --deadline $DL >> $L/worker-$w.log 2>&1; rc=$?; echo "$L worker $w rc=$rc" >> restarts.log; [ $rc -eq 3 ] || break; done ) & pids+=($!)
    done
    wait "${pids[@]}"
    [ $pass = 1 ] && for e in $(find $L/out -name '*.err' 2>/dev/null); do mv "$e" "$e.1"; done
  done
  echo "$(date -u +%FT%TZ) layout $L done: $(find $L/out -name '*.txt' | wc -l) txt, $(find $L/out -name '*.err' | wc -l) err"
done
