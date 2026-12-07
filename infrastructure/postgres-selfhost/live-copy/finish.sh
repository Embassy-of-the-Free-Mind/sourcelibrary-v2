#!/bin/bash
# The detached finisher of a copy from Supabase (v3 #969; again for #991), on main, as a transient systemd service so
# it outlives the session that started it and any dropped ssh:
#   systemd-run --unit=sl-live-copy-finish-<issue> --collect --property=Restart=no [--setenv=ISSUE=… NEXT_ISSUE=… NEXT_JOB=… NEXT_BRIEF=…] \
#     --setenv=HOME=/root --setenv=PATH=/root/.local/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin \
#     /root/.sl-pg/live-copy/finish.sh
# HOME is required: a transient unit has none, and without it `gh` is not logged in, so every comment on the
# issue fails without a sign (found 2026-11-25 by running `gh` in a bare unit on main).
# PRIOR ART: none for a logical copy; restore/post-data.sh is the step it starts on the box.
#
# Every 5 min: reads guard.sh's state on sl-pg-1 over ssh, writes $ST/progress.json on main, touches
# finisher.heartbeat on the box (the guard pages if it goes stale). When all 89 tables are `r`: starts
# post-copy.sh on the box (detached there), waits for post-copy.json, resumes the paused rewriters (main here;
# the other boxes through box.sh start, only where something was paused), comments on $ISSUE, and only if
# every step succeeded starts the next job ($NEXT_JOB). On any failure: pages, comments on $ISSUE what failed, starts nothing.
#   finish.sh status     print progress.json
set -uo pipefail
ST=${ST:-/root/.sl-pg/live-copy}
BOX_DIR=/var/lib/sl-postgres/live-copy
KIT=/opt/sl-postgres/src/postgres-selfhost
REPO=Embassy-of-the-Free-Mind/sourcelibrary-v3
# Which copy this is, from the environment (defaults: the first copy, 2026-11-25 morning). The second copy (#991)
# ran with ISSUE=991 NEXT_ISSUE=1007 NEXT_JOB=pg-recopy-finish-1007 NEXT_BRIEF=/root/claude-jobs/pending/pg-recopy-finish-1007.txt
ISSUE=${ISSUE:-969}
NEXT_ISSUE=${NEXT_ISSUE:-968}
NEXT_JOB=${NEXT_JOB:-pg-live-copy-finish-968}
NEXT_BRIEF=${NEXT_BRIEF:-/root/claude-jobs/pending/pg-live-copy-finish-968.txt}
# where the pause jobs on the other boxes left their lists (paused-<box>.txt), and the marker rewriters.sh writes
PAUSED_DIR=${PAUSED_DIR:-/root/jobs/pg-live-copy-969}
MAX_H=${MAX_H:-96}
mkdir -p "$ST"; chmod 700 "$ST"
LOG=$ST/finish.log
log() { echo "$(date -u +%FT%TZ) $*" >> "$LOG"; }
[ "${1:-}" = status ] && { cat "$ST/progress.json" 2>/dev/null; echo; tail -5 "$LOG" 2>/dev/null; exit 0; }

box_ip() { set -a; . /root/.hcloud.env; set +a
  curl -s -m 20 -H "Authorization: Bearer $HCLOUD_TOKEN" "https://api.hetzner.cloud/v1/servers?name=sl-pg-1" \
    | python3 -c 'import json,sys;print(json.load(sys.stdin)["servers"][0]["public_net"]["ipv4"]["ip"])'; }
P1=""
rsh() { [ -n "$P1" ] || P1=$(box_ip 2>/dev/null); timeout 120 ssh -o BatchMode=yes -o ConnectTimeout=15 -o ServerAliveInterval=15 "root@$P1" "$@"; }
page() { bash /root/sourcelibrary/scripts/lib/ntfy.sh -s -m 20 -H "Title: main: live copy (#$ISSUE): $1" -H "Priority: ${2:-5}" \
  -H "Tags: rotating_light" -d "$3 — owner: live copy from Supabase (v3 #$ISSUE); finish.sh on main, log $LOG" >/dev/null || true; }
comment() { local f; f=$(mktemp "$ST/comment.XXXXXX"); printf '%s\n' "$1" > "$f"
  gh api "repos/$REPO/issues/$ISSUE/comments" -F "body=@$f" --jq .html_url >> "$LOG" 2>&1 || log "comment failed"; rm -f "$f"; }
failed() { log "FAILED: $1"; page "FAILED" 5 "$1. Nothing further is started."
  comment "**Live copy (#$ISSUE), finisher: FAILED.** $1

Nothing further was started (not #$NEXT_ISSUE). State on main: \`$ST/finish.sh status\`; on the box: \`$BOX_DIR/\` (guard.jsonl, post-copy.log). Paused rewriters were $( [ "${resumed:-0}" = 1 ] && echo resumed || echo 'NOT resumed: resume by hand (live-copy/README.md, Resume)')."
  echo "{\"at\":\"$(date -u +%FT%TZ)\",\"phase\":\"failed\",\"why\":\"$1\"}" > "$ST/progress.json"; exit 1; }

# PHASE=post T_READY=<iso> restarts the finisher after the copy, when post-copy.sh was already started on the box
# (2026-11-25: the finisher had exited on a false failure; the rest of post-copy was started by hand)
start=$(date +%s); ssh_fail_since=0; phase=${PHASE:-copy}; resumed=0; t_ready=${T_READY:-}; post_since=$(date +%s)
log "start (pid $$)"
while :; do
  now=$(date +%s)
  [ $(( now - start )) -gt $(( MAX_H * 3600 )) ] && failed "the copy did not finish in ${MAX_H} h"
  s=$(rsh "touch $BOX_DIR/finisher.heartbeat; echo @@state; cat $BOX_DIR/state.json; echo; echo @@cstart; cat $BOX_DIR/copy-start.json 2>/dev/null; echo; echo @@post; cat $BOX_DIR/post-copy.json 2>/dev/null; echo" 2>>"$LOG")
  if [ -z "$s" ]; then
    [ "$ssh_fail_since" = 0 ] && ssh_fail_since=$now
    [ $(( now - ssh_fail_since )) -gt 3600 ] && { page "cannot reach sl-pg-1" 4 "ssh to sl-pg-1 has failed for an hour; still trying"; ssh_fail_since=$now; }
    P1=""; sleep 300; continue
  fi
  ssh_fail_since=0
  # Each file is its own marked section (a file may end in a newline, be missing, or span lines).
  pick() { echo "$s" | awk -v k="@@$1" '/^@@/{cur=$0; next} cur==k && NF' | tr -d '\n'; }
  state=$(pick state); cstart=$(pick cstart); post=$(pick post)
  printf '{"at":"%s","phase":"%s","guard":%s,"post_copy":%s}\n' "$(date -u +%FT%TZ)" "$phase" "${state:-null}" "${post:-null}" > "$ST/progress.json"
  tripped=$(echo "$state" | python3 -c 'import json,sys;print(json.load(sys.stdin).get("tripped",""))' 2>/dev/null)
  [ -n "$tripped" ] && failed "the guard stopped the copy: $tripped"
  ready=$(echo "$state" | python3 -c 'import json,sys;d=json.load(sys.stdin);print(d.get("ready",0),d.get("tables",0))' 2>/dev/null)

  if [ "$phase" = copy ] && [ "$ready" = "89 89" ]; then
    t_ready=$(date -u +%FT%TZ); log "all 89 tables r at $t_ready; starting post-copy.sh on the box"
    # the redirections are on the subshell: a backgrounded `cd && cmd > out` leaves the subshell holding ssh's
    # stdout, ssh then never returns, and timeout turns a good start into a failure (2026-11-25 09:05 UTC)
    rsh "( cd $KIT && setsid nohup bash live-copy/post-copy.sh ) > $BOX_DIR/post-copy.out 2>&1 < /dev/null & echo started" >> "$LOG" 2>&1 \
      || failed "could not start post-copy.sh on sl-pg-1"
    phase=post; post_since=$(date +%s)
  elif [ "$phase" = post ] && [ -z "$post" ] && [ $(( now - post_since )) -gt 21600 ]; then
    failed "post-copy.sh on sl-pg-1 has not finished in 6 h (tail $BOX_DIR/post-copy.log)"
  elif [ "$phase" = post ] && [ -n "$post" ]; then
    ok=$(echo "$post" | python3 -c 'import json,sys;print(json.load(sys.stdin).get("ok"))' 2>/dev/null)
    [ "$ok" = True ] || failed "post-copy.sh on sl-pg-1: $(echo "$post" | python3 -c 'import json,sys;print(json.load(sys.stdin).get("failed","unreadable post-copy.json"))' 2>/dev/null)"
    # resume the rewriters: main here; another box only if its pause job paused something there
    out=$(bash "$ST/rewriters.sh" resume 2>&1); log "main rewriters: $out"
    resumed_boxes="main"
    for b in gex45 l7a cloudlayer; do
      f=$PAUSED_DIR/paused-$b.txt
      if [ -f "$f" ] && grep -qF '# paused-for-969 ' "$f"; then
        printf "Lands: #$ISSUE\\nPR: no\\nRoute: none — un-comments cron lines only\\nOwner: v3#$ISSUE\\n\\n# Resume the rewriters paused for the copy from Supabase (#$ISSUE)\\n"'\nThe copy is finished. On this box run, as root:\n\n    crontab -l > /root/crontab.pre-resume-969.$(date -u +%%s); crontab -l | sed "s|^# paused-for-969 ||" | crontab -\n\nThen show `crontab -l | grep -c "paused-for-969"` is 0, comment one line on #'"$ISSUE"' naming this box and the lines resumed, and finish. Nothing else.\n' \
          | /root/bin/box.sh "$b" start "pg-resume-rewriters-$ISSUE-$b" >> "$LOG" 2>&1 && resumed_boxes="$resumed_boxes, $b (job pg-resume-rewriters-$ISSUE-$b)" \
          || failed "could not start the resume job on $b"
      fi
    done
    resumed=1
    rx=$(echo "$state" | python3 -c 'import json,sys;print(json.load(sys.stdin).get("rx_gb"))' 2>/dev/null)
    t0=$(echo "$cstart" | python3 -c 'import json,sys;print(json.load(sys.stdin)["at"])' 2>/dev/null)
    hours=$(python3 -c "import datetime as d;a=d.datetime.fromisoformat('$t0'.replace('Z','+00:00'));b=d.datetime.fromisoformat('$t_ready'.replace('Z','+00:00'));print(round((b-a).total_seconds()/3600,1))" 2>/dev/null)
    pc=$(echo "$post" | python3 -c 'import json,sys;d=json.load(sys.stdin);h=d.get("hnsw_s",{});print("; ".join("%s %d min %d s"%(k,v//60,v%60) for k,v in h.items())+" | held post-data %s min, %s errors | ANALYZE %s min | %s public indexes, database %s"%(d.get("held_min"),d.get("held_errors"),d.get("analyze_min"),d.get("public_indexes"),d.get("database_size")))' 2>/dev/null)
    page "copy finished" 3 "all 89 tables r, indexes built, PostgREST up; starting $NEXT_JOB"
    comment "**Live copy (#$ISSUE), finisher: done.** All 89 tables reached \`r\` at $t_ready, **$hours h** after the subscription was made; **$rx GB** received on sl-pg-1's public interface before then.

- Indexes: $pc
- ANALYZE done; PostgREST started; the backup timer is back on (the new full backup is #$NEXT_ISSUE's).
- Rewriters resumed: $resumed_boxes.
- The guard (\`sl-pg-live-copy-guard.timer\`) and the \`logical-lag\` alarm keep running.

Starting the next job: \`$NEXT_JOB\` (#$NEXT_ISSUE)."
    if /root/bin/claude-job.sh start "$NEXT_JOB" "$NEXT_BRIEF" >> "$LOG" 2>&1; then log "started $NEXT_JOB"
    else page "could not start $NEXT_JOB" 4 "claude-job.sh start $NEXT_JOB failed (see $LOG)"; comment "Starting \`$NEXT_JOB\` failed on main: start it by hand (\`/root/bin/claude-job.sh start $NEXT_JOB $NEXT_BRIEF\`)."; fi
    rsh "date -u +%FT%TZ > $BOX_DIR/finish-done.json" >> "$LOG" 2>&1
    printf '{"at":"%s","phase":"done","guard":%s,"post_copy":%s}\n' "$(date -u +%FT%TZ)" "${state:-null}" "${post:-null}" > "$ST/progress.json"
    log "done"; exit 0
  fi
  sleep 300
done
