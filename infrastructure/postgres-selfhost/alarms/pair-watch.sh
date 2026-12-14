#!/bin/bash
# The watch on BOTH database boxes (v3 #1186), every 5 minutes from main's crontab. Pages when neither sl-pg-1 nor
# sl-pg-2 has left a heartbeat for 15 minutes: both boxes off, or both alarm timers stopped. Each box already pages
# when the OTHER goes silent (check.sh, peer-silent, #1155); when both are silent neither can, and this is the page.
# One silent box is not this check's page: the other box pages for it.
# PRIOR ART: alarms/check.sh — the page channel, its repeat, the Acknowledge button, the cleared line and the
# heartbeat read are the same shapes, copied rather than shared: check.sh is installed on the boxes and is not
# changed here (#1186). A later PR can move both onto one sourced file. Nothing on main read the heartbeats before.
#
# Runs on main, never on the pair: it reads the heartbeats from the control topic with ntfy's poll (no ssh, no new
# network door). Topic addresses: NTFY_PAGE_URL and NTFY_CTL_URL in /root/.sl-pg/page-topic.env (600 root), printed
# nowhere. The shared alarm topic (one line when the page starts and when it clears, and the "cannot read" line)
# is main's, through scripts/lib/ntfy.sh.
#
# The rule:
#   armed     on the first heartbeat seen from either box; until then it says so and pages nothing
#   page      both boxes' newest heartbeat more than 15 min old (a box never seen counts as old once armed):
#             priority 5 on the page channel, with an Acknowledge button, repeated every 10 min until a person
#             acknowledges or a heartbeat returns; the return is paged too (a cleared line)
#   unread    a control topic that cannot be read (no address, ntfy down, refused) is NOT a silent pair: no page,
#             nothing judged that run. After 30 min of failed reads, one line on the shared alarm topic says so,
#             and one more when reads work again.
#
#   pair-watch.sh                      one run (the crontab line)
#   pair-watch.sh --ack                acknowledge by hand: no more repeats for this outage
#   pair-watch.sh --test-page <min>    the next runs treat both heartbeats as stale for <min> minutes, under a
#                                      title that says TEST: page, repeat, acknowledge, clear. --test-page stop ends it.
# State: /var/lib/sl-pg-pair-watch/ (beat-<box> = newest heartbeat seen; page-pair-silent.* while paging;
# page-history.log, one line per finished outage). Test: alarms/test/pair-watch.sh.
set -uo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
NTFY_LIB=${NTFY_LIB:-$HERE/../../../scripts/lib/ntfy.sh}   # ALARM_*, PAIR_*, NTFY_*: for the test
PAGE_ENV=${PAIR_PAGE_ENV:-/root/.sl-pg/page-topic.env}
ST=${ALARM_STATE:-/var/lib/sl-pg-pair-watch}; mkdir -p "$ST"
HOST=${ALARM_HOST:-main}
read -r -a BOXES <<< "${PAIR_BOXES:-sl-pg-1 sl-pg-2}"
now=${ALARM_NOW:-$(date +%s)}
STALE_S=${PAIR_STALE_S:-900}
PAGE_REPEAT_S=${PAGE_REPEAT_S:-600}   # runs are 5 min apart and start a few seconds late or early: 60 s of slack
READ_FAIL_S=${READ_FAIL_S:-1800}
K=pair-silent
env_get() { sed -n -E "s/^[[:space:]]*(export[[:space:]]+)?$1=//p" "$PAGE_ENV" 2>/dev/null | tail -n 1 | tr -d "\"'"; }
PAGE_URL=${NTFY_PAGE_URL:-$(env_get NTFY_PAGE_URL)}
CTL_URL=${NTFY_CTL_URL:-$(env_get NTFY_CTL_URL)}
ntfy_to() { local u=$1; shift; bash "$NTFY_LIB" "--url=$u" "$@"; }   # ntfy_to <topic url> [--path=..] <curl args>
utc() { date -u -d "@$1" +'%H:%M UTC %d %b'; }
PAIR="${BOXES[*]}"; PAIR=${PAIR// / + }
# Wake or quiet (#1431): the both-silent line and its return go as class database-down (NTFY_WAKE on the call);
# "cannot read the heartbeats" and its return go to the quiet topic, which the morning digest reads.
notify() { # notify <priority> <title> <body> : the shared alarm topic (main's NTFY_URL)
  bash "$NTFY_LIB" -s -m 20 -o /dev/null -f -H "Title: $2" -H "Priority: $1" -H "Tags: rotating_light" \
    -d "$3 — owner: self-hosted Postgres (v3 #632, #1186), runbook infrastructure/postgres-selfhost/README.md, Alarms"; }

# ---- the page channel: the shapes of check.sh (#1155)
page_post() { # page_post <priority> <title> <body> [<ack body>] -> 0 when ntfy took it
  local act=() code
  [ -n "${4:-}" ] && [ -n "$CTL_URL" ] && act=(-H "Actions: http, Acknowledge, $CTL_URL, method=POST, headers.X-Tags=ack, body=$4, clear=true")
  code=$(ntfy_to "$PAGE_URL" -s -m 20 -o /dev/null -w '%{http_code}' -H "Title: $2" -H "Priority: $1" \
    -H "Tags: $([ "$1" = 5 ] && echo sos || echo white_check_mark)" "${act[@]}" -d "$3")
  [ "${code:0:1}" = 2 ] || { echo "page channel refused or unreachable (HTTP ${code:-none}): $2" >&2; return 1; }; }
page_acked() { # page_acked <who> [<when, epoch>]
  local d="$ST/page-$K" at=${2:-$now}
  echo "acknowledged $(date -u -d "@$at" +%FT%TZ) by $1" > "$d.ack"
  page_post 2 "$(cat "$d.title" 2>/dev/null || echo "$PAIR: $K"): acknowledged" "by $1 at $(utc "$at"); no more repeats for this outage" || true
  echo "acknowledged $K by $1"; }
ack_seen() { # ack_seen <since> : the Acknowledge button's post, read from the control topic; prints its time
  [ -n "$CTL_URL" ] || return 1
  ntfy_to "$CTL_URL" --path="/json?poll=1&since=$1&tags=ack" -s -m 20 -f 2>/dev/null | python3 -I -c '
import json,sys
want=sys.argv[1]
for l in sys.stdin:
    try: m=json.loads(l)
    except ValueError: continue
    if m.get("event")=="message" and (m.get("message") or "").strip()==want: print(m.get("time", 0)); sys.exit(0)
sys.exit(1)' "ack $HOST $K $1"; }
page_end() { # page_end <clear title> <clear body> : the clear, the outage into the history, the state gone (even when
  # the clear cannot be posted: an acknowledgement must never carry into the next outage)
  local d="$ST/page-$K" since n ack sent=delivered; since=$(cat "$d.since"); n=$(cat "$d.count" 2>/dev/null || echo 0)
  ack=$(cat "$d.ack" 2>/dev/null || echo "not acknowledged")
  page_post 3 "$1" "$2 at $(utc "$now"), after $(( (now - since) / 60 )) min ($n page(s), $ack)" || sent="NOT DELIVERED"
  echo "$(date -u -d "@$since" +%FT%TZ) $(date -u -d "@$now" +%FT%TZ) $K pages=$n $ack; clear $sent" >> "$ST/page-history.log"
  case "$(cat "$d.title" 2>/dev/null)" in *TEST*) ;; *) NTFY_WAKE=database-down NTFY_CLEARED=1 notify 3 "$PAIR: database boxes heard from again" "$2; was silent for $(( (now - since) / 60 )) min" || true ;; esac
  rm -f "$d.since" "$d.last" "$d.count" "$d.ack" "$d.title"; echo "PAGE $K cleared (clear $sent)"; }
page_cond() { # page_cond <on 0/1> <title> <body: @SINCE@ and @MIN@ filled in> <clear body>
  local on=$1 d="$ST/page-$K"
  [ -n "$PAGE_URL" ] || { [ "$on" = 1 ] && echo "NOT PAGED: no NTFY_PAGE_URL in $PAGE_ENV" >&2; return 0; }
  if [ "$on" = 1 ]; then
    # a cycle under another title (a TEST page ending as the real thing starts, or the reverse) is another outage
    [ -f "$d.since" ] && [ "$(cat "$d.title" 2>/dev/null)" != "$2" ] && page_end "$(cat "$d.title"): cleared" "ended (a new page follows)"
    if [ ! -f "$d.since" ]; then
      echo "$now" > "$d.since"; echo 0 > "$d.count"; echo "$2" > "$d.title"
      case "$2" in *TEST*) ;; *) NTFY_WAKE=database-down notify 5 "$PAIR: BOTH DATABASE BOXES SILENT" "neither box has left a heartbeat for $(( STALE_S / 60 )) min (watched from $HOST); paged on the database page channel until acknowledged" || true ;; esac
    fi
    local since n last at; since=$(cat "$d.since"); n=$(cat "$d.count" 2>/dev/null || echo 0); last=$(cat "$d.last" 2>/dev/null || echo 0)
    if [ ! -f "$d.ack" ] && at=$(ack_seen "$since"); then page_acked "the page's Acknowledge button" "$at"; fi
    if [ -f "$d.ack" ]; then echo "PAGE $K: acknowledged, not repeated ($(cat "$d.ack"))"; return 0; fi
    if [ "$n" = 0 ] || [ $(( now - last )) -ge $(( PAGE_REPEAT_S - 60 )) ]; then
      local body=${3//@SINCE@/$(utc "$since")}; body=${body//@MIN@/$(( (now - since) / 60 ))}
      [ "$n" -gt 0 ] && body="$body (page $(( n + 1 )), every $(( PAGE_REPEAT_S / 60 )) min until acknowledged)"
      page_post 5 "$2" "$body" "ack $HOST $K $since" && { echo "$now" > "$d.last"; echo $(( n + 1 )) > "$d.count"; echo "PAGED $K ($(( n + 1 )))"; }
    fi
  elif [ -f "$d.since" ]; then
    page_end "$(cat "$d.title" 2>/dev/null || echo "$PAIR: $K"): cleared" "$4"
  fi
  return 0; }

# ---- the two commands for a person on main
case "${1:-}" in
  --ack)
    [ -f "$ST/page-$K.since" ] || { echo "$K is not paging"; exit 1; }
    [ -f "$ST/page-$K.ack" ] && { echo "already: $(cat "$ST/page-$K.ack")"; exit 0; }
    page_acked "hand, ${SUDO_USER:-${USER:-root}} on $HOST"; exit 0 ;;
  --test-page)
    m=${2:?--test-page <minutes>, or --test-page stop}
    if [ "$m" = stop ]; then rm -f "$ST/page-test"; echo "test page stopped: the next run clears it"; exit 0; fi
    [[ "$m" =~ ^[0-9]+$ ]] || { echo "--test-page <minutes>: minutes as a whole number" >&2; exit 2; }
    echo "$(( now + m * 60 ))" > "$ST/page-test"
    echo "test page held for $m min: the next runs page as TEST"; exit 0 ;;
  "") ;;
  *) echo "pair-watch.sh [--ack | --test-page <minutes>|stop]" >&2; exit 2 ;;
esac
TESTING=0
if [ -f "$ST/page-test" ]; then
  if [ "$now" -lt "$(cat "$ST/page-test" 2>/dev/null || echo 0)" ]; then TESTING=1; else rm -f "$ST/page-test"; fi
fi

# ---- read both heartbeats (the beats check.sh posts: priority 1, tag beat, "beat <box> <epoch>")
read_fail() { # read_fail <why>
  echo "$(date -u -d "@$now" +%FT%TZ) control topic not read ($1): pair not judged this run" >&2
  [ -f "$ST/read-fail.since" ] || echo "$now" > "$ST/read-fail.since"
  local fs; fs=$(cat "$ST/read-fail.since")
  if [ $(( now - fs )) -ge "$READ_FAIL_S" ] && [ ! -f "$ST/read-fail.told" ]; then
    notify 4 "pair watch cannot read the database heartbeats" \
      "main has not read the control topic since $(utc "$fs") ($(( (now - fs) / 60 )) min; last: $1). Until it can, nobody is paged if both database boxes go off. Log: /var/log/sourcelibrary/pg-pair-watch.log on main" \
      && touch "$ST/read-fail.told"
  fi
  exit 0; }
[ -n "$CTL_URL" ] || read_fail "no NTFY_CTL_URL in $PAGE_ENV"
beats=$(ntfy_to "$CTL_URL" --path="/json?poll=1&since=1h&tags=beat" -s -m 20 -f 2>/dev/null | python3 -I -c '
import json,sys
t={b:0 for b in sys.argv[1:]}
for l in sys.stdin:
    try: m=json.loads(l)
    except ValueError: continue
    w=(m.get("message") or "").split()
    if m.get("event")=="message" and len(w)>=2 and w[0]=="beat" and w[1] in t: t[w[1]]=max(t[w[1]],int(m.get("time",0)))
for b in sys.argv[1:]: print(b, t[b])' "${BOXES[@]}") || read_fail "poll failed: ntfy down, or the read refused"
if [ -f "$ST/read-fail.since" ]; then
  [ -f "$ST/read-fail.told" ] && { notify 2 "pair watch reads the database heartbeats again" "since $(utc "$now")" || true; }
  rm -f "$ST/read-fail.since" "$ST/read-fail.told"
fi

# ---- judge
armed=0; stale=0; seen=""
while read -r b t; do
  [ "${t:-0}" -gt 0 ] && echo "$t" > "$ST/beat-$b"
  last=$(cat "$ST/beat-$b" 2>/dev/null || echo "")
  [ -n "$last" ] && armed=1
  { [ -z "$last" ] || [ $(( now - last )) -gt "$STALE_S" ]; } && stale=$(( stale + 1 ))
  seen="$seen${seen:+, nor from }$b since $([ -n "$last" ] && utc "$last" || echo "this watch started")"
done <<< "$beats"
tp=""; [ "$TESTING" = 1 ] && tp="TEST (on purpose) "
if [ "$armed" = 0 ] && [ -z "$tp" ]; then echo "no heartbeat from $PAIR seen yet; not armed"; exit 0; fi
on=0; [ "$stale" = "${#BOXES[@]}" ] && on=1; [ -n "$tp" ] && on=1
echo "$(date -u -d "@$now" +%FT%TZ) heartbeats: ${beats//$'\n'/; }; stale ${stale}/${#BOXES[@]}${tp:+; TEST held}"
page_cond $on "$PAIR: ${tp}BOTH DATABASE BOXES SILENT" \
  "${tp}No alarm run from $seen (watched from $HOST; silent since @SINCE@, @MIN@ min). Both boxes are off, or both alarm timers stopped: neither can page for itself. After the Supabase switch (#943) every search and app read fails. First: Hetzner console, are both running? Then on each: systemctl status sl-pg-alarms.timer postgresql@17-main (postgres-selfhost/README.md, Failover)." \
  "$([ -n "$tp" ] && echo "test over" || echo "a heartbeat from the pair is back")"
exit 0
