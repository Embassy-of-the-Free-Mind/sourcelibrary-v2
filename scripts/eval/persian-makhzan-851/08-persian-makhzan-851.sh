#!/bin/bash
# timeout: 6h
# issue: 851
# PRIOR ART: /root/gpu-queue/done/07-mongol-real-pilot.sh (#5664: base read, train, read, every process exits when its
# stage ends so no model is left on the card). Code: scripts/eval/persian-makhzan-851/ (commit f827c9f92 and after).
# Preregistered in scripts/eval/experiments/2026-11-25-persian-makhzan-prereg-851.md, committed before this ran.
# Trains a Qwen2.5-VL-7B LoRA line reader on OpenITI MAKHZAN (CC BY-NC-SA 4.0; internal only, Derek 2026-11-25):
# the adapter stays in /root/jobs/persian-makhzan-851/run on gex45. Files only; nothing touches Mongo.
set -uo pipefail
J=/root/jobs/persian-makhzan-851; C=$J/code; RUN=$J/run; OUT=$PWD
# Queue behind job cjk-gpu-opus-845 (brief): if its GPU waiter still waits, give the card back.
for p in $(pgrep -f "^flock /root/gpu.lock bash run.sh"); do
  if [ -d /proc/$p ]; then echo "YIELDED to cjk-gpu-opus-845 (pid $p)"; exit 75; fi
done
source $J/env/venv/bin/activate
export PYTORCH_CUDA_ALLOC_CONF=expandable_segments:True HF_HUB_OFFLINE=1 TMPDIR=$J/tmp
mkdir -p $RUN; cd $RUN
echo "start $(date -u +%FT%TZ) gpu $(nvidia-smi --query-gpu=memory.used --format=csv,noheader)"
python -I $C/make_rows.py --seg $J/seg/val --out $RUN/rows-valseg.jsonl
python -I $C/make_rows.py --seg $J/seg/test --out $RUN/rows-test.jsonl
[ -f $RUN/reads-base.jsonl ] && [ $(wc -l < $RUN/reads-base.jsonl) -ge 169 ] || \
  python -I $C/train_reader.py --stage base --rows $J/split/val.jsonl --out $RUN > $RUN/base.log 2>&1
echo "base rc=$? $(date -u +%T) $(wc -l < $RUN/reads-base.jsonl) reads"
if [ ! -f $RUN/adapter-final/adapter_config.json ]; then
  python -I $C/train_reader.py --stage train --rows $J/split/train.jsonl --out $RUN --max-steps 1500 --hours 3.5 > $RUN/train.log 2>&1
  echo "train rc=$? $(date -u +%T)"
fi
ad=$RUN/adapter-final
[ -f $ad/adapter_config.json ] || ad=$(ls -d $RUN/ckpt/checkpoint-* 2>/dev/null | sort -t- -k2 -n | tail -1)
[ -n "$ad" ] || { echo "no adapter: nothing to read"; exit 4; }
echo "adapter $ad"
for t in val:$J/split/val.jsonl valseg:$RUN/rows-valseg.jsonl test:$RUN/rows-test.jsonl; do
  python -I $C/train_reader.py --stage infer --adapter $ad --rows ${t#*:} --out $RUN --tag ft-${t%%:*} > $RUN/infer-${t%%:*}.log 2>&1
  echo "infer ${t%%:*} rc=$? $(date -u +%T) $(wc -l < $RUN/reads-ft-${t%%:*}.jsonl) reads"
done
nvidia-smi --query-gpu=memory.used --format=csv,noheader
echo "end $(date -u +%FT%TZ)"
