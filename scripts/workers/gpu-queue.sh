#!/usr/bin/env bash
# gpu-queue.sh — keep the GEX45 GPU busy with queued work, one task at a time, without a Claude session holding it (#6871).
#
# PRIOR ART: scripts/maintenance/gex45-idle-alert.sh (pages when the box is idle; queues nothing),
# scripts/gpu/idle-poweroff.sh (rented Scaleway GPUs; powers off) and scripts/audit/gpu-queue-5660.mjs (counts OCR
# owed to a GPU lane; runs nothing). None of them RUNS work. Jobs so far held /root/gpu.lock from inside a Claude
# session, which ends when the session ends: a 10 h training run or a whole-class read needs a runner that outlives it.
#
# Installed at /root/bin/gpu-queue.sh on gex45 (copy from the checkout). Cron, every 5 min (infrastructure/gex45-crontab):
#   */5 * * * * /root/bin/gpu-queue.sh run >> /var/log/sourcelibrary/gpu-queue.log 2>&1
#
#   gpu-queue.sh add <task.sh> [name]   queue a task (copied into pending/, runs in name order: prefix NN- to order)
#   gpu-queue.sh list                   pending / running / last 10 finished
#   gpu-queue.sh run                    (cron) start the first pending task if nothing is running
#   gpu-queue.sh requeue <prefix>       put a held batch back in pending/ (held/ -> pending/) and clear its streak
#
# A task is a bash script. Optional header lines:  `# timeout: 10h`  (default 6h)   `# issue: 5664`  (for the page)
# It runs with cwd /root/jobs/gpu-queue/<name>/ (watched by gex45-idle-alert.sh) under `flock /root/gpu.lock`, so it
# waits for any Claude job holding the card and they for it. It must stop every model it starts; the runner checks
# the card is back under 500 MiB afterwards and says so in the page if not. Nothing here writes to Mongo.
set -uo pipefail
Q=${GPU_QUEUE_DIR:-/root/gpu-queue}; OUT=${GPU_QUEUE_OUT:-/root/jobs/gpu-queue}
TOPIC=${NTFY_TOPIC:-}
for NTFY_LIB in ${GPU_QUEUE_NTFY_LIB:-} "$(cd "$(dirname "$0")" 2>/dev/null && pwd)/../lib/ntfy.sh" /root/sourcelibrary/scripts/lib/ntfy.sh /data/scratch/sl/sourcelibrary/scripts/lib/ntfy.sh; do [ -f "$NTFY_LIB" ] && break; done  # alarm topic + token (#444)
mkdir -p "$Q"/pending "$Q"/running "$Q"/done "$Q"/failed "$Q"/held "$OUT"
# Batch circuit breaker. On 2026-11-28 one broken batch (zz-page-class-5122-cNNN) failed every chunk in 0 minutes and
# sent 41 high-priority pushes, one per chunk. After this many failures in a row inside one batch (tasks sharing a name
# prefix, the name minus its last "-segment"), the rest of that batch's pending tasks are moved to held/ and ONE alarm is
# sent. Set 2026-11-30 to cut ntfy noise; only that batch's own tasks are set aside.
BATCH_FAIL_LIMIT=${GPU_QUEUE_BATCH_FAIL_LIMIT:-3}
STREAK="$Q/batch-streak"   # "<prefix> <consecutive failures>"; any success, yield or other batch resets it
batch_prefix() {   # a retry suffix (-r1, -r2) is not a batch boundary: zz-x-c031-r1 and zz-x-c032-r1 share "zz-x-"
  local n=$1; [[ $n =~ -r[0-9]+$ ]] && n=${n%-r*}
  case "$n" in *-*) echo "${n%-*}-" ;; *) echo "" ;; esac; }
now() { date -u +%Y-%m-%dT%H:%M:%SZ; }
page() { bash "$NTFY_LIB" ${TOPIC:+"--url=$TOPIC"} -fsS -m 15 -H "Title: $1" -H "Priority: ${3:-low}" -H "Tags: gpu" -d "$2" >/dev/null 2>&1 || true; }

case "${1:-}" in
  add)
    src=${2:?usage: gpu-queue.sh add <task.sh> [name]}; name=${3:-$(basename "$src" .sh)}
    [ -f "$src" ] || { echo "no such file: $src" >&2; exit 2; }
    for d in pending running done failed; do [ -e "$Q/$d/$name.sh" ] && { echo "name already used ($d): $name" >&2; exit 2; }; done
    cp "$src" "$Q/pending/$name.sh"; chmod +x "$Q/pending/$name.sh"; echo "queued $name ($(ls "$Q"/pending | wc -l) pending)" ;;
  list)
    echo "running:"; ls -1 "$Q"/running | sed 's/^/  /'
    echo "pending:"; ls -1 "$Q"/pending | sed 's/^/  /'
    echo "finished (last 10):"; ls -1t "$Q"/done "$Q"/failed 2>/dev/null | grep '\.sh$' | head -10 | sed 's/^/  /' ;;
  requeue)
    pre=${2:?usage: gpu-queue.sh requeue <prefix>}; n=0
    for f in "$Q"/held/"$pre"*.sh; do [ -e "$f" ] || continue; mv "$f" "$Q/pending/"; n=$((n+1)); done
    rm -f "$STREAK"; echo "requeued $n task(s) matching $pre*" ;;
  run)
    exec 9>/tmp/gpu-queue-runner.lock; flock -n 9 || exit 0   # one runner; it holds this lock for the task's whole run
    for st in "$Q"/running/*.sh; do   # we hold the runner lock, so anything still in running/ died with an earlier runner
      [ -e "$st" ] || continue; mv "$st" "$Q/failed/"; echo "$(now) stale $(basename "$st") moved to failed/"
      page "GPU task died: $(basename "$st" .sh)" "Found in running/ with no runner (reboot or kill). Moved to failed/; re-add it to retry." high
    done
    task=$(ls -1 "$Q"/pending | grep '\.sh$' | head -1); [ -z "$task" ] && exit 0
    name=${task%.sh}; mv "$Q/pending/$task" "$Q/running/$task"; mkdir -p "$OUT/$name"
    t=$(sed -n 's/^# timeout: *\([0-9]*[smhd]\).*/\1/p' "$Q/running/$task" | head -1); t=${t:-6h}
    iss=$(sed -n 's/^# issue: *#*\([0-9]*\).*/\1/p' "$Q/running/$task" | head -1)
    echo "$(now) start $name timeout=$t"
    start=$(date +%s)
    ( cd "$OUT/$name" && flock /root/gpu.lock timeout --kill-after=2m "$t" bash "$Q/running/$task" ) > "$OUT/$name/task.log" 2>&1
    rc=$?; mins=$(( ($(date +%s) - start) / 60 ))
    vram=$(nvidia-smi --query-gpu=memory.used --format=csv,noheader,nounits 2>/dev/null | head -1); vram=${vram:-?}
    left=""; case "$vram" in ''|*[!0-9]*) ;; *) [ "$vram" -gt 500 ] && left=" GPU still holds ${vram} MiB after the task: stop its model." ;; esac
    # A task that stopped on purpose to let a waiting task have the card (exit 75 + a YIELDED line, e.g. the SigLIP
    # chunks, scripts/gpu/siglip2-6871) still lands in failed/, where its re-queuer looks, but is not paged as a
    # failure: on 2026-10-29 one yield paged HIGH "FAILED rc=75" with nothing wrong. The OCR filler's recorded skip
    # (exit 75 + an OCR-FILLER-SKIP line: nothing staged, disk low, card busy; scripts/gpu/ocr-filler.sh) is the
    # same kind of stop and is treated the same way: on 2026-12-08 an empty queue paged HIGH "FAILED rc=75" three times.
    yielded=""; skipped=""
    if [ $rc -eq 75 ]; then
      grep -q '^YIELDED' "$OUT/$name/task.log" 2>/dev/null && yielded=1
      grep -q '^OCR-FILLER-SKIP' "$OUT/$name/task.log" 2>/dev/null && { yielded=1; skipped=1; }
    fi
    if [ $rc -eq 0 ]; then dest=done; verdict=done
    elif [ -n "$skipped" ]; then dest=failed; verdict="skipped (rc=75, nothing to do)"
    elif [ -n "$yielded" ]; then dest=failed; verdict="yielded (rc=75, resumable)"
    else dest=failed; verdict="FAILED rc=$rc$([ $rc -eq 124 ] && echo ' (timeout)')"; fi
    # touch: mv keeps the mtime cp gave the file at queue time, and gex45-idle-alert.sh / box-rpc gpu-probe read the
    # newest done/failed mtime as "last task finished". Untouched, a 3 h chunk that ended 2 min ago read as finished
    # 3 h ago, and a steward started in the gap before the filler queued the next chunk (2026-11-12, #6871).
    mv "$Q/running/$task" "$Q/$dest/$task"; touch "$Q/$dest/$task"
    echo "$(now) $verdict $name ${mins}m vram=${vram}MiB"
    prio=$({ [ $rc -eq 0 ] || [ -n "$yielded" ]; } && [ -z "$left" ] && echo low || echo high)
    # Streak of real failures within one batch (a yield is not a failure; a success resets).
    pre=$(batch_prefix "$name"); cnt=0
    if [ "$dest" = failed ] && [ -z "$yielded" ] && [ -n "$pre" ]; then
      read -r spre scnt < "$STREAK" 2>/dev/null || { spre=""; scnt=0; }
      [ "$spre" = "$pre" ] && cnt=$((scnt + 1)) || cnt=1
      echo "$pre $cnt" > "$STREAK"
    else rm -f "$STREAK"; fi
    if [ "$cnt" -ge "$BATCH_FAIL_LIMIT" ]; then
      held=0; for f in "$Q"/pending/"$pre"*.sh; do [ -e "$f" ] || continue; mv "$f" "$Q/held/"; held=$((held+1)); done
      rm -f "$STREAK"; echo "$(now) batch $pre held after $cnt failures: $held task(s) set aside"
      page "GPU batch $pre held" "GPU batch $pre held after $cnt failures in a row: $held task(s) set aside in held/. Log: gex45:$OUT/$name/task.log${iss:+ (#$iss)}. Requeue: gpu-queue.sh requeue $pre" high
    else
      page "GPU task $verdict: $name" "${mins} min.$left Log: gex45:$OUT/$name/task.log${iss:+ (#$iss)}. Next: $(n=$(ls -1 "$Q"/pending | head -1); n=${n%.sh}; echo "${n:-queue empty}")" "$prio"
    fi ;;
  *) sed -n '2,17p' "$0"; exit 2 ;;
esac
