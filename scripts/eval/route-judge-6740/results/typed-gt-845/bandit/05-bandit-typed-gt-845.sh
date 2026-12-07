#!/usr/bin/env bash
# timeout: 2h
# issue: 845
# typed-gt-845 step 4: Bandit OCR (dhchoi/bandit-ocr, "Built with dots.mocr") over the 13 matched Korean test leaves (r2: smart_resize factor fix), transformers
# 4.51.3 in the job's own venv, bf16, greedy (the model card's recipe). Writes files only under /root/jobs/typed-gt-845/bandit/out.
# The model lives in this python process and exits with it; the card is checked before and after.
set -uo pipefail
J=/root/jobs/typed-gt-845
free=$(nvidia-smi --query-gpu=memory.free --format=csv,noheader,nounits | head -1)
echo "free VRAM before: ${free} MiB"
[ "${free:-0}" -lt 9000 ] && { echo "YIELDED: only ${free} MiB free"; exit 75; }
M=$(ls -d $J/hf/hub/models--dhchoi--bandit-ocr/snapshots/* | head -1)
HF_HOME=$J/hf HF_HUB_OFFLINE=1 $J/bvenv/bin/python $J/bin/bandit.py "$M" $J/bandit/items.jsonl $J/bandit/out
rc=$?
echo "rc=$rc; VRAM after: $(nvidia-smi --query-gpu=memory.used --format=csv,noheader,nounits | head -1) MiB"
exit $rc
