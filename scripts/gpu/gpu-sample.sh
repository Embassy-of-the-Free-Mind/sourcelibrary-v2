#!/usr/bin/env bash
# gpu-sample.sh — one line a minute of what the GPU is doing, on gex45 (v3 #630 step 4).
#
# PRIOR ART: scripts/maintenance/gex45-idle-alert.sh and the mesh's `gpu-probe` verb read the card ONCE, to page
# when it has been idle for hours; scripts/workers/gpu-queue.sh logs when a queue task starts and ends. Neither
# records how busy the card is between those events, so "is the GPU being used" had no answer: a queue task can
# hold the card for three hours at 13% utilisation (2026-11-20, the zh-shi-ji Paddle chunks).
#
# Cron on gex45, every minute (infrastructure/gex45-crontab):
#   * * * * * bash /root/sourcelibrary/scripts/gpu/gpu-sample.sh >> /var/log/sourcelibrary/gpu-sample.log 2>&1
# Appends one tab-separated line to /var/log/sourcelibrary/gpu-use/YYYY-MM-DD.tsv (UTC day):
#   time  util%  mem_used_MiB  mem_total_MiB  queue_task  gpu_lock  filler  processes  load5  cores
#   queue_task  the task in /root/gpu-queue/running (the job that holds the card through the queue), or -
#   gpu_lock    held | free: /root/gpu.lock, which queue tasks and Claude GPU jobs take
#   filler      the kind of ocr-filler.sh's last log line: queued | none (no route has pages) | disk | busy | held | other
#   processes   name*count of the card's compute processes, ';'-separated, or -
# Keeps 8 days of files. Reads only; about 0.2 s of CPU a run. scripts/lib/gpu-use.mjs summarises the files, and the
# box's work-board push puts the summary on its machine heartbeat (situation, /admin/work).
set -u
D=${GPU_USE_DIR:-/var/log/sourcelibrary/gpu-use}
Q=${GPU_QUEUE_DIR:-/root/gpu-queue}
FILLER_LOG=${GPU_FILLER_LOG:-/var/log/sourcelibrary/ocr-filler.log}
command -v nvidia-smi >/dev/null || { echo "$(date -u +%FT%TZ) no nvidia-smi"; exit 0; }
mkdir -p "$D"
ts=$(date -u +%FT%TZ)
g=$(timeout 20 nvidia-smi --query-gpu=utilization.gpu,memory.used,memory.total --format=csv,noheader,nounits 2>/dev/null | head -1 | tr -d ' ')
IFS=, read -r util mem total <<<"${g:-,,}"
procs=$(timeout 20 nvidia-smi --query-compute-apps=process_name --format=csv,noheader 2>/dev/null | xargs -r -n1 basename 2>/dev/null | sort | uniq -c | awk '{printf "%s%s*%s", s, $2, $1; s=";"}')
task=$(ls -1 "$Q"/running 2>/dev/null | grep '\.sh$' | head -1 | sed 's/\.sh$//')
if [ -e /root/gpu.lock ] && ! flock -n /root/gpu.lock true 2>/dev/null; then lock=held; else lock=free; fi
last=$(tail -n 1 "$FILLER_LOG" 2>/dev/null)
case "$last" in
  *"nothing to queue"*) filler=none ;;
  *queued*) filler=queued ;;
  *"root disk"*|*"disk "*"queueing nothing"*) filler=disk ;;
  *"card holds"*|*"held outside"*) filler=held ;;
  *pending*|*running*) filler=busy ;;
  "") filler=- ;;
  *) filler=other ;;
esac
printf '%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\n' "$ts" "${util:--}" "${mem:--}" "${total:--}" "${task:--}" "$lock" "$filler" "${procs:--}" \
  "$(cut -d' ' -f2 /proc/loadavg)" "$(nproc)" >> "$D/$(date -u +%F).tsv"
find "$D" -name '*.tsv' -mtime +8 -delete 2>/dev/null
exit 0
