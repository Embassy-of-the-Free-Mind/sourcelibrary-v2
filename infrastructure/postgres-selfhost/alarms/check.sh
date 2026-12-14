#!/bin/bash
# Alarms for the self-hosted Postgres boxes (v3 #632), every 5 minutes from sl-pg-alarms.timer, to ntfy.
# PRIOR ART: infrastructure/mongo-selfhost/alarms/check.sh — the same shape (page once when a condition
# starts, again every REPEAT_H hours while it lasts, once when it clears), for mongod. Nothing in the repo
# watches a self-hosted Postgres, a streaming replica or pgBackRest.
#
# Runs on the primary and on the replica; each checks what is true of its own role (pg_is_in_recovery()).
#   postgres-down        Postgres does not answer on 127.0.0.1:5432
#   replica-lag          primary: a replica more than 5 min / 1 GB behind, or no replica streaming while
#                        /etc/sl-postgres/expect-replica exists; replica: not streaming, or replay 5 min behind
#                        the primary's last write
#   disk-75              / above 75 %
#   disk-75-data         the volume the database lives on, where that is not / (sl-pg-2 since 2026-12-11), above 75 %
#   wal-archive          primary: a WAL archive failure newer than the last success, a WAL segment waiting
#                        more than 30 min to be archived, or archive_mode not on (an idle primary writes no
#                        WAL and archives nothing: silence alone is not a failure)
#   backup-old           primary: the newest full or differential backup is more than 26 h old
#   restore-test-failed  replica: the last restore drill (backup/restore-drill.sh) failed or is > 35 days old (verify is monthly)
#   logship-old          the nightly log copy (logs/ship-logs.sh) has not succeeded for 50 h, or never, while its
#                        timer is enabled (v3 #1000)
#   logical-lag          primary, where the subscription from Supabase exists (v3 #969): its slot on Supabase more than
#                        1 GB behind (2 GB, unreserved, lost or disabled: high), an apply error, or 10 min silent
# Test one on purpose: ALARM_TEST=<name> check.sh   (it fires that one and clears it). Only the alarms of the
# box's role can fire: wal-archive and backup-old are primary-only.
# State: /var/lib/sl-pg-alarms/<name>.firing.
#
# THE PAGE CHANNEL (v3 #1155). The two alarms that mean "the database is gone for callers" also go to a topic of
# their own (NTFY_PAGE_URL in the ntfy env file), at priority 5, and REPEAT every 10 minutes until a person
# acknowledges or the condition clears; a clear is paged too. The shared topic keeps its one line as above.
#   postgres-down   this box: Postgres does not answer (asked twice, PG_RETRY_S apart, so a restart is not a page)
#   peer-silent     the OTHER database box (PG_PEER; sl-pg-1 <-> sl-pg-2) left no heartbeat for 15 min: it is off,
#                   or its alarm timer stopped, so its own postgres-down cannot fire
#   front-down      (v3 #1179) where the front is enabled (postgrest.service enabled: the primary; the standby's is
#                   disabled until a failover), while Postgres answers: PostgREST does not answer on its loopback
#                   address, or Caddy (cloudflared's door to it) does not give its no-key 401. Asked twice,
#                   FRONT_RETRY_S apart. Not judged while Postgres is down: DATABASE DOWN is that page.
# Heartbeat: every run posts one priority-1 line tagged `beat` to the control topic (NTFY_CTL_URL); the peer reads
# it back with ntfy's poll (no new network door between the boxes). The watch arms on the first heartbeat seen.
# Both boxes off: neither can page. Nothing off the pair watches them (#1155, DECISION there).
# Acknowledge: the page's Acknowledge button posts `ack <box> <kind> <outage start>` (tag `ack`) to the control
# topic, read on the next run; or by hand on the box:   check.sh --ack postgres-down|peer-silent|front-down
# An acknowledgement holds for that outage only. State: /var/lib/sl-pg-alarms/page-<kind>.{since,last,count,ack};
# every finished outage is one line in page-history.log (start, end, pages sent, who acknowledged and when).
# Test the page through the installed timer:   check.sh --test-page postgres-down|peer-silent|front-down <minutes>
# (the timer's runs then page, repeat, read acknowledgements and clear when the minutes are over; --test-page stop).
set -uo pipefail
# Alarm topic and token (#444): the repo's one shell helper (scripts/lib/ntfy.sh, copied to /opt/sl-postgres/ntfy.sh)
# reads NTFY_URL and NTFY_TOKEN from /etc/sl-postgres/ntfy.env (600 root).
export NTFY_ENV_FILE=${NTFY_ENV_FILE:-/etc/sl-postgres/ntfy.env}
NTFY_LIB=${NTFY_LIB:-/opt/sl-postgres/ntfy.sh}
ntfy_send() { bash "$NTFY_LIB" ${NTFY:+"--url=$NTFY"} "$@"; }
ST=${ALARM_STATE:-/var/lib/sl-pg-alarms}; mkdir -p "$ST"   # ALARM_STATE, PG_*, ALARM_NOW/HOST: for the test (alarms/test/run.sh)
REPEAT_H=${REPEAT_H:-6}
HOST=${ALARM_HOST:-$(hostname -s)}
TEST=${ALARM_TEST:-}
now=${ALARM_NOW:-$(date +%s)}
ntfy_to() { local u=$1; shift; bash "$NTFY_LIB" "--url=$u" "$@"; }   # ntfy_to <topic url> [--path=..] <curl args>
env_get() { sed -n -E "s/^[[:space:]]*(export[[:space:]]+)?$1=//p" "$NTFY_ENV_FILE" 2>/dev/null | tail -n 1 | tr -d "\"'"; }
PAGE_URL=${NTFY_PAGE_URL:-$(env_get NTFY_PAGE_URL)}
CTL_URL=${NTFY_CTL_URL:-$(env_get NTFY_CTL_URL)}
PAGE_REPEAT_S=${PAGE_REPEAT_S:-600}   # runs are 5 min apart and start a few seconds late or early: 60 s of slack
PEER_STALE_S=${PEER_STALE_S:-900}
PEER=${PG_PEER:-$(case "$HOST" in sl-pg-1) echo sl-pg-2 ;; sl-pg-2) echo sl-pg-1 ;; esac)}
utc() { date -u -d "@$1" +'%H:%M UTC %d %b'; }

page_post() { # page_post <priority> <title> <body> [<ack body>] -> 0 when ntfy took it
  local act=() code
  [ -n "${4:-}" ] && [ -n "$CTL_URL" ] && act=(-H "Actions: http, Acknowledge, $CTL_URL, method=POST, headers.X-Tags=ack, body=$4, clear=true")
  code=$(ntfy_to "$PAGE_URL" -s -m 20 -o /dev/null -w '%{http_code}' -H "Title: $2" -H "Priority: $1" \
    -H "Tags: $([ "$1" = 5 ] && echo sos || echo white_check_mark)" "${act[@]}" -d "$3")
  [ "${code:0:1}" = 2 ] || { echo "page channel refused or unreachable (HTTP ${code:-none}): $2" >&2; return 1; }; }
page_acked() { # page_acked <kind> <who> [<when, epoch>] : record it, tell the channel quietly
  local d="$ST/page-$1" at=${3:-$now}
  echo "acknowledged $(date -u -d "@$at" +%FT%TZ) by $2" > "$d.ack"
  page_post 2 "$(cat "$d.title" 2>/dev/null || echo "$HOST: $1"): acknowledged" "by $2 at $(utc "$at"); no more repeats for this outage" || true
  echo "acknowledged $1 by $2"; }
ack_seen() { # ack_seen <kind> <since> : the Acknowledge button's post, read from the control topic; prints its time
  [ -n "$CTL_URL" ] || return 1
  ntfy_to "$CTL_URL" --path="/json?poll=1&since=$2&tags=ack" -s -m 20 -f 2>/dev/null | python3 -I -c '
import json,sys
want=sys.argv[1]
for l in sys.stdin:
    try: m=json.loads(l)
    except ValueError: continue
    if m.get("event")=="message" and (m.get("message") or "").strip()==want: print(m.get("time", 0)); sys.exit(0)
sys.exit(1)' "ack $HOST $1 $2"; }
page_end() { # page_end <kind> <clear title> <clear body> : the clear, then the outage into the history and its state gone.
  # The state goes even when the clear cannot be posted: an acknowledgement must never carry into the next outage.
  local k=$1 d="$ST/page-$1" since n ack sent=delivered; since=$(cat "$d.since"); n=$(cat "$d.count" 2>/dev/null || echo 0)
  ack=$(cat "$d.ack" 2>/dev/null || echo "not acknowledged")
  page_post 3 "$2" "$3 at $(utc "$now"), after $(( (now - since) / 60 )) min ($n page(s), $ack)" || sent="NOT DELIVERED"
  echo "$(date -u -d "@$since" +%FT%TZ) $(date -u -d "@$now" +%FT%TZ) $k pages=$n $ack; clear $sent" >> "$ST/page-history.log"
  rm -f "$d.since" "$d.last" "$d.count" "$d.ack" "$d.title"; echo "PAGE $k cleared (clear $sent)"; }
# page_cond <kind> <on 0/1> <title> <body: @SINCE@ and @MIN@ are filled in> <clear body>
page_cond() { local k=$1 on=$2 d="$ST/page-$1"
  [ -n "$PAGE_URL" ] || { [ "$on" = 1 ] && echo "NOT PAGED: no NTFY_PAGE_URL in $NTFY_ENV_FILE ($k)" >&2; return 0; }
  if [ "$on" = 1 ]; then
    # a cycle under another title (a TEST page ending while the real thing starts, or the reverse) is a different
    # outage: end it, so its acknowledgement does not silence this one
    [ -f "$d.since" ] && [ "$(cat "$d.title" 2>/dev/null)" != "$3" ] && page_end "$k" "$(cat "$d.title" 2>/dev/null || echo "$HOST: $k"): cleared" "ended (a new page follows)"
    [ -f "$d.since" ] || { echo "$now" > "$d.since"; echo 0 > "$d.count"; echo "$3" > "$d.title"; }
    local since n last; since=$(cat "$d.since"); n=$(cat "$d.count" 2>/dev/null || echo 0); last=$(cat "$d.last" 2>/dev/null || echo 0)
    local at; if [ ! -f "$d.ack" ] && at=$(ack_seen "$k" "$since"); then page_acked "$k" "the page's Acknowledge button" "$at"; fi
    if [ -f "$d.ack" ]; then echo "PAGE $k: acknowledged, not repeated ($(cat "$d.ack"))"; return 0; fi
    if [ "$n" = 0 ] || [ $(( now - last )) -ge $(( PAGE_REPEAT_S - 60 )) ]; then
      local body=${4//@SINCE@/$(utc "$since")}; body=${body//@MIN@/$(( (now - since) / 60 ))}
      [ "$n" -gt 0 ] && body="$body (page $(( n + 1 )), every $(( PAGE_REPEAT_S / 60 )) min until acknowledged)"
      page_post 5 "$3" "$body" "ack $HOST $k $since" && { echo "$now" > "$d.last"; echo $(( n + 1 )) > "$d.count"; echo "PAGED $k ($(( n + 1 )))"; }
    fi
  elif [ -f "$d.since" ]; then
    page_end "$k" "$(cat "$d.title" 2>/dev/null || echo "$HOST: $k"): cleared" "$5"
  fi
  return 0; }

# the two commands for a person on the box
case "${1:-}" in
  --ack)
    k=${2:?--ack postgres-down|peer-silent|front-down}
    [ -f "$ST/page-$k.since" ] || { echo "$k is not paging on $HOST"; exit 1; }
    [ -f "$ST/page-$k.ack" ] && { echo "already: $(cat "$ST/page-$k.ack")"; exit 0; }
    page_acked "$k" "hand, ${SUDO_USER:-${USER:-root}} on $HOST"; exit 0 ;;
  --test-page)
    k=${2:?--test-page postgres-down|peer-silent|front-down <minutes>, or --test-page stop}
    if [ "$k" = stop ]; then rm -f "$ST/page-test"; echo "test page stopped: the next run clears it"; exit 0; fi
    case "$k" in postgres-down|peer-silent|front-down) ;; *) echo "--test-page postgres-down|peer-silent|front-down <minutes>" >&2; exit 2 ;; esac
    m=${3:-}; [[ "$m" =~ ^[0-9]+$ ]] || { echo "--test-page $k <minutes>: minutes as a whole number" >&2; exit 2; }
    echo "$k $(( now + m * 60 ))" > "$ST/page-test"
    echo "test page $k held for $m min: start sl-pg-alarms.service, or wait for the timer"; exit 0 ;;
esac
PAGE_TEST=""
if [ -f "$ST/page-test" ]; then
  read -r pk puntil < "$ST/page-test"
  if [ "$now" -lt "${puntil:-0}" ]; then PAGE_TEST=$pk; else rm -f "$ST/page-test"; fi
fi

# Wake or quiet (#1431, Derek 2026-12-11): on the shared topic only "the database is down" wakes the phone; these
# (and their all-clears, at low) go as class database-down, the rest to the quiet topic the morning digest reads.
# The page channel (page_post, NTFY_PAGE_URL) and the control topic are other urls and are not touched. Needs the
# #1431 copy of /opt/sl-postgres/ntfy.sh; an older copy ignores NTFY_WAKE and sends everything to the alarm topic.
WAKE_CONDS="postgres-down front-down"
notify() { # notify <priority> <title> <body>
  local n=${2% cleared} wake="" cl=""
  case " $WAKE_CONDS " in *" $n "*) wake=database-down; [ "$n" != "$2" ] && cl=1 ;; esac
  NTFY_WAKE=$wake NTFY_CLEARED=$cl ntfy_send -s -m 20 -H "Title: $HOST: $2" -H "Priority: $1" -H "Tags: rotating_light" \
    -d "$3 — owner: self-hosted Postgres (v3 #632), runbook infrastructure/postgres-selfhost/README.md" >/dev/null || true; }
# cond <name> <priority> <is-firing 0/1> <message>
cond() { local n=$1 p=$2 on=$3 msg=$4 f="$ST/$1.firing"
  [ "$TEST" = "$n" ] && { on=1; msg="TEST FIRING (on purpose): $msg"; }
  if [ "$on" = 1 ]; then
    if [ ! -f "$f" ] || [ $(( now - $(stat -c %Y "$f") )) -ge $(( REPEAT_H * 3600 )) ]; then notify "$p" "$n" "$msg"; echo "$msg" > "$f"; fi
    echo "FIRING $n: $msg"
  elif [ -f "$f" ]; then notify 2 "$n cleared" "was: $(cat "$f")"; rm -f "$f"; echo "cleared $n"; fi
  [ "$TEST" = "$n" ] && [ "$3" != 1 ] && { notify 2 "$n cleared" "test over"; rm -f "$f"; }
  return 0; }
# shellcheck disable=SC2086  # PG_AS is a command prefix, split on purpose
q() { timeout 30 ${PG_AS:-sudo -u postgres} "${PSQL:-psql}" -X -At -q ${PG_HOST:+-h "$PG_HOST"} -p "${PG_PORT:-5432}" -d postgres -c "$1" 2>/dev/null; }

# Postgres
ok=$(q 'select 1')
[ "$ok" = 1 ] || { sleep "${PG_RETRY_S:-20}"; ok=$(q 'select 1'); }   # asked again before it counts (#1155)
cond postgres-down 5 $([ "$ok" = 1 ] && echo 0 || echo 1) "Postgres does not answer on 127.0.0.1:5432 (systemctl status postgresql@17-main; README, Failover)"
[ "$ok" = 1 ] && q 'select pg_is_in_recovery()' > "$ST/role.tmp" && mv "$ST/role.tmp" "$ST/role"
case "$(cat "$ST/role" 2>/dev/null)" in
  f) callers="It is the primary: after the Supabase switch (#943) every search and app read through pg-api fails." ;;
  t) callers="It is the standby: readers are not hit, but the primary has no failover target." ;;
  *) callers="Its role is not known yet." ;;
esac
tp=""; [ "$TEST" = postgres-down ] || [ "$PAGE_TEST" = postgres-down ] && tp="TEST (on purpose) "
pdown=1; [ "$ok" = 1 ] && pdown=0; [ -n "$tp" ] && pdown=1
page_cond postgres-down $pdown "$HOST: ${tp}DATABASE DOWN" \
  "${tp}Postgres on $HOST has not answered since @SINCE@ (@MIN@ min). $callers First: on $HOST, systemctl status postgresql@17-main (postgres-selfhost/README.md, Failover)." \
  "Postgres on $HOST answers again"
[ "$TEST" = postgres-down ] && [ "$ok" = 1 ] && page_cond postgres-down 0 "" "" "test over: Postgres on $HOST answers"
if [ "$ok" = 1 ]; then
  rec=$(q 'select pg_is_in_recovery()')
  if [ "$rec" = f ]; then
    # primary: every replica streaming and close; and one present if this box expects one
    lag=$(q "select coalesce(string_agg(application_name||':'||state||':'||coalesce(extract(epoch from replay_lag)::int,0)||'s:'||pg_size_pretty(pg_wal_lsn_diff(pg_current_wal_lsn(), replay_lsn)), ' '), '')
             from pg_stat_replication where state <> 'streaming' or replay_lag > interval '5 min'
                or pg_wal_lsn_diff(pg_current_wal_lsn(), replay_lsn) > 1073741824")
    n=$(q "select count(*) from pg_stat_replication where state = 'streaming'")
    if [ -n "$lag" ]; then cond replica-lag 4 1 "replica behind or not streaming: $lag"
    elif [ -f /etc/sl-postgres/expect-replica ] && [ "${n:-0}" = 0 ]; then cond replica-lag 4 1 "no replica is streaming from this primary (README, Replica)"
    else cond replica-lag 4 0 "replica check (every replica streaming, under 5 min / 1 GB behind)"; fi
    # WAL archive to the bucket. Silence is not a failure: an idle primary writes no WAL, and archive_timeout
    # (60 s) switches a segment only when something was written (2026-11-22: it paged for 7 h over an idle box).
    # Bad = a failure newer than the last success, or a finished segment (pg_wal/archive_status/*.ready) that
    # has waited more than 30 min, or archive_mode not on. Every case leaves WAL that the bucket does not have.
    arch=$(q "select coalesce(extract(epoch from now()-a.last_archived_time)::int, -1)||' '||
             (coalesce(a.last_failed_time > coalesce(a.last_archived_time, 'epoch'), false))::int||' '||
             (select count(*) from pg_ls_archive_statusdir() where name like '%.ready')||' '||
             coalesce((select extract(epoch from now()-min(modification))::int from pg_ls_archive_statusdir()
                       where name like '%.ready'), 0)||' '||current_setting('archive_mode')
             from pg_stat_archiver a")
    read -r asince afail aready aoldest amode <<< "${arch:--1 0 0 0 unknown}"
    abad=0; [ "${afail:-0}" = 1 ] && abad=1; [ "${aoldest:-0}" -gt "${ARCHIVE_WAIT_S:-1800}" ] && abad=1; [ "$amode" = on ] || abad=1
    [ -f "$ST/archive-expected" ] || abad=0   # armed once the stanza exists (README, Backups)
    cond wal-archive 4 $abad "WAL not reaching the bucket: failure newer than last success=${afail}, ${aready} segment(s) waiting (oldest ${aoldest}s), archive_mode=${amode}, last success ${asince}s ago (select * from pg_stat_archiver; /var/log/pgbackrest)"
    # backups: newest full/diff/incr
    last=$(timeout 120 sudo -u postgres pgbackrest --stanza=sl --output=json info 2>/dev/null \
      | python3 -c 'import json,sys; b=json.load(sys.stdin)[0].get("backup",[]); print(max([x["timestamp"]["stop"] for x in b], default=0))' 2>/dev/null || echo 0)
    bage=$(( now - ${last:-0} ))
    [ -f "$ST/backup-expected" ] || bage=0
    cond backup-old 4 $([ "$bage" -gt $(( 26 * 3600 )) ] && echo 1 || echo 0) "newest pgBackRest backup is $(( bage / 3600 )) h old (26 h allowed; journalctl -u sl-pg-backup)"
  else
    # replica: streaming, and not far behind the primary's last write
    st=$(q "select coalesce((select status from pg_stat_wal_receiver), 'none')")
    behind=$(q "select coalesce(extract(epoch from (now() - pg_last_xact_replay_timestamp()))::int, 0)
               * (pg_last_wal_receive_lsn() <> pg_last_wal_replay_lsn())::int")
    if [ "$st" != streaming ]; then cond replica-lag 4 1 "this replica is not streaming (wal receiver: $st)"
    elif [ "${behind:-0}" -gt 300 ]; then cond replica-lag 4 1 "this replica replays ${behind}s behind what it has received"
    else cond replica-lag 4 0 "replica check (streaming, replaying under 5 min behind)"; fi
  fi
fi

# front-down (v3 #1179): the HTTP front on the box where it is enabled. On 26 Nov PostgREST stayed stopped for 72 min
# after a Postgres stop and start, the front answered 502 to everything, and the page above cleared at once because
# Postgres answered. "Enabled" is postgrest.service enabled: the primary (the standby's is disabled until a failover,
# README "Replica and failover", so a standby never pages for it). Unreadable addresses count as down: a probe
# that cannot be made must not read as a front that answers.
#   PostgREST  any HTTP answer below 500 on server-host:server-port (with no key and no anon role it is a 401), and,
#              once Postgres has been up FRONT_GRACE_S (120 s), a session of its own in pg_stat_activity
#   Caddy      exactly its own 401 on /rest/v1/ with no key (front/Caddyfile); a 200 there is the #976 fall-through
FRONT_ENV_F=${FRONT_ENV:-/etc/sl-postgres/front.env}; PGRST_CONF_F=${PGRST_CONF:-/etc/sl-postgres/postgrest.conf}
ftp=""; [ "$TEST" = front-down ] || [ "$PAGE_TEST" = front-down ] && ftp="TEST (on purpose) "
front_probe() { # prints what is wrong; nothing when both answer
  local h p fp c
  h=$(sed -nE 's/^server-host *= *"([^"]+)".*/\1/p' "$PGRST_CONF_F" 2>/dev/null | tail -n 1)
  p=$(sed -nE 's/^server-port *= *([0-9]+).*/\1/p' "$PGRST_CONF_F" 2>/dev/null | tail -n 1)
  if [ -z "$h" ] || [ -z "$p" ]; then echo "PostgREST's address could not be read from $PGRST_CONF_F;"
  else c=$(curl -s -m 10 -o /dev/null -w '%{http_code}' "http://$h:$p/" 2>/dev/null); c=${c:-000}
    if [ "$c" = 000 ] || [ "$c" -ge 500 ]; then echo "PostgREST on loopback answers $([ "$c" = 000 ] && echo nothing || echo "HTTP $c");"
    else
      # A 401 needs no database: PostgREST gave it all through Postgres's 42 s stop on 27 Nov. What does need one is
      # its listener (LISTEN pgrst), a session it holds open and re-opens with a backoff up to 32 s (23 s after the
      # start, measured). Postgres up FRONT_GRACE_S and no such session = PostgREST is not connected.
      local up n; up=$(q "select extract(epoch from now() - pg_postmaster_start_time())::int")
      n=$(q "select count(*) from pg_stat_activity where application_name like 'PostgREST%'")
      [ -n "$up" ] && [ "$up" -gt "${FRONT_GRACE_S:-120}" ] && [ "${n:-0}" = 0 ] \
        && echo "PostgREST answers on loopback but holds no session in Postgres (up ${up}s): it is not connected;"
    fi; fi
  fp=$(sed -nE "s/^[[:space:]]*(export[[:space:]]+)?FRONT_PORT=[\"']?([0-9]+).*/\2/p" "$FRONT_ENV_F" 2>/dev/null | tail -n 1)
  if [ -z "$fp" ]; then echo "Caddy's port could not be read from $FRONT_ENV_F;"
  else c=$(curl -s -m 10 -o /dev/null -w '%{http_code}' "http://127.0.0.1:$fp/rest/v1/" 2>/dev/null); c=${c:-000}
    [ "$c" = 401 ] || echo "Caddy on loopback answers $([ "$c" = 000 ] && echo nothing || echo "HTTP $c") to a request with no key (401 expected);"; fi
  return 0; }
if ${SYSTEMCTL:-systemctl} is-enabled -q postgrest 2>/dev/null || [ -n "$ftp" ]; then
  if [ "$ok" = 1 ]; then
    fwhy=$(front_probe)
    if [ -n "$fwhy" ]; then sleep "${FRONT_RETRY_S:-${PG_RETRY_S:-20}}"; f1=$fwhy; fwhy=$(front_probe)   # asked again before it counts
      [ -z "$fwhy" ] && echo "front: one probe failed ($f1), asked again: it answers"; fi
    fbad=0; [ -n "$fwhy" ] && fbad=1
    fwhy=$(printf '%s' "$fwhy" | tr '\n' ' '); fwhy=${fwhy%;}   # one line, no trailing semicolon: it is read on a phone
    [ "$fbad" = 0 ] && echo "front: PostgREST and Caddy answer on loopback"
    cond front-down 5 $fbad "the HTTP front does not answer while Postgres does: $fwhy. (systemctl status postgrest caddy; README, Front)"
    fdown=$fbad; [ -n "$ftp" ] && fdown=1
    page_cond front-down $fdown "$HOST: ${ftp}API FRONT DOWN" \
      "${ftp}The HTTP front on $HOST (PostgREST behind Caddy and the tunnel) has not answered since @SINCE@ (@MIN@ min), while Postgres on $HOST is up: ${fwhy:-test, nothing is down}. $callers First: on $HOST, systemctl status postgrest caddy; if postgrest is inactive, systemctl start postgrest (postgres-selfhost/README.md, Front)." \
      "The HTTP front on $HOST answers again"
    [ "$TEST" = front-down ] && [ "$fbad" = 0 ] && page_cond front-down 0 "" "" "test over: the front on $HOST answers"
  else echo "front: not judged while Postgres does not answer (DATABASE DOWN is the page)"; fi
else echo "front: not enabled on $HOST (postgrest.service disabled): not watched"; fi

# logical-lag (v3 #969, CUTOVER.md "Lag"): the subscription that keeps this box current from Supabase. Only where
# one exists. Supabase is read through the subscription's own connection (live-copy/pub-psql.py), read only.
# Supabase invalidates a slot 3 GB behind (max_slot_wal_keep_size), and a lost slot means a fresh ~150 GB copy.
#   priority 4: behind > 1 GB, an apply error since the last run, or no report from the publisher for 10 min
#   priority 5: behind > 2 GB, wal_status unreserved or lost, or the subscription disabled
# Primary only: a standby holds a copy of pg_subscription's rows, but no subscription runs there (sl-pg-2 would
# page "slot could not be read" every run: found installing #1155).
if [ "$ok" = 1 ] && [ "${rec:-}" = f ] && [ "$(q "select count(*) from pg_subscription where subname = 'sl_from_supabase'")" = 1 ] || [ "$TEST" = logical-lag ]; then
  HERE_A="$(cd "$(dirname "$0")" && pwd)"
  sub=$(q "select s.subenabled||' '||coalesce(st.apply_error_count,0)||' '||coalesce(extract(epoch from now() - (select max(latest_end_time) from pg_stat_subscription w where w.subid = s.oid and w.relid is null))::int, -1)
           from pg_subscription s left join pg_stat_subscription_stats st on st.subid = s.oid where s.subname = 'sl_from_supabase'")
  read -r sen serr ssince <<< "${sub:-f 0 -1}"
  slot=$(timeout 60 python3 -I "$HERE_A/../live-copy/pub-psql.py" -XAt -F' ' -c "select coalesce(wal_status,'none')||' '||coalesce(pg_wal_lsn_diff(pg_current_wal_lsn(), confirmed_flush_lsn),0)::bigint from pg_replication_slots where slot_name = 'sl_from_supabase'" 2>/dev/null)
  read -r wst behind <<< "${slot:-unreadable 0}"
  lastf=$ST/logical-lag.apply-errors; perr=$(cat "$lastf" 2>/dev/null || echo "$serr"); echo "$serr" > "$lastf"
  pri=4; lon=0; why=""
  [ "${behind:-0}" -gt 1073741824 ] && { lon=1; why="$why behind $(( behind / 1048576 )) MB;"; }
  [ "${serr:-0}" -gt "${perr:-0}" ] && { lon=1; why="$why apply errors $perr -> $serr;"; }
  [ "${ssince:--1}" -gt 600 ] && { lon=1; why="$why no report from Supabase for ${ssince}s;"; }
  [ "$wst" = unreadable ] && { lon=1; why="$why Supabase's slot could not be read;"; }
  { [ "${behind:-0}" -gt 2147483648 ] || [ "$wst" = unreserved ] || [ "$wst" = lost ] || [ "$sen" = f ]; } && { lon=1; pri=5; why="$why wal_status $wst, enabled $sen;"; }
  cond logical-lag $pri $lon "subscription sl_from_supabase:$why (cap 3 GB; CUTOVER.md, Lag; live-copy/README.md)"
fi

# disk
DF=${DF:-df}; DISK_MAX=${DISK_MAX:-75}   # both for the test, and for showing the message without a full disk (README, Alarms)
pct=$("$DF" --output=pcent / | tail -1 | tr -dc 0-9)
cond disk-75 4 $([ "$pct" -gt "$DISK_MAX" ] && echo 1 || echo 0) "disk / at ${pct}% (alarm above ${DISK_MAX}%)"
# The database's own disk, where it is a volume and not /: a full one stops Postgres while / reads nearly empty.
# Volume not mounted: Postgres cannot start (postgresql@17-main's drop-in), and postgres-down is that page.
PGD=${PG_DATA_DIR:-/var/lib/postgresql/17}
read -r dmnt dpct davail <<< "$("$DF" -BG --output=target,pcent,avail "$PGD" 2>/dev/null | tail -1)"
if [ -z "${dpct:-}" ]; then echo "disk: $PGD could not be read; the data disk is not judged this run" >&2
elif [ "$dmnt" = / ]; then cond disk-75-data 4 0 "the database is on /, which disk-75 watches"
else cond disk-75-data 4 $([ "${dpct%\%}" -gt "$DISK_MAX" ] && echo 1 || echo 0) "database disk $dmnt at ${dpct}, ${davail%G} GB free (alarm above ${DISK_MAX}%; Postgres stops when it is full)"
fi

# the nightly log copy (v3 #1000): armed by its timer; the run itself pages on a failure, this on a run that stopped
if systemctl is-enabled -q sl-pg-ship-logs.timer 2>/dev/null || [ "$TEST" = logship-old ]; then
  ls_f=${LOGSHIP_STAMP:-/var/lib/sl-postgres/last-logship.json}
  ls_age=$(python3 -c "import json,sys,time,calendar;d=json.load(open(sys.argv[1]));print(int(time.time()-calendar.timegm(time.strptime(d['at'],'%Y-%m-%dT%H:%M:%SZ'))))" "$ls_f" 2>/dev/null || echo -1)
  ls_bad=0; { [ "$ls_age" = -1 ] || [ "$ls_age" -gt $(( 50 * 3600 )) ]; } && ls_bad=1
  cond logship-old 3 $ls_bad "the nightly log copy last succeeded $([ "$ls_age" = -1 ] && echo never || echo "$(( ls_age / 3600 )) h ago") (50 h allowed; journalctl -u sl-pg-ship-logs; README, Logs)"
fi

# restore drill (on the box that runs it: the replica)
rt=/var/lib/sl-postgres/restore-drill.json
if [ -f "$rt" ]; then
  r=$(python3 -c "import json,time,calendar;d=json.load(open('$rt'));age=time.time()-calendar.timegm(time.strptime(d['at'],'%Y-%m-%dT%H:%M:%SZ'));print(('1' if d['ok'] else '0')+' '+str(int(age))+' '+d.get('note','')[:200])" 2>/dev/null || echo "0 0 unreadable $rt")
  rok=${r%% *}; rest=${r#* }; rage=${rest%% *}; rnote=${rest#* }
  rbad=0; [ "$rok" = 0 ] && rbad=1; [ "$rage" -gt $(( 35 * 86400 )) ] && rbad=1
  cond restore-test-failed 4 $rbad "last restore drill failed or is $(( rage / 86400 )) days old: $rnote"
elif [ "$TEST" = restore-test-failed ]; then cond restore-test-failed 4 0 "no drill has run on this box"
fi

# the watch on the watcher (v3 #1155): read the peer's heartbeat, then leave this run's own
if [ -n "$CTL_URL" ] && [ -n "$PEER" ]; then
  pt=$(ntfy_to "$CTL_URL" --path="/json?poll=1&since=1h&tags=beat" -s -m 20 -f 2>/dev/null | python3 -I -c '
import json,sys
peer=sys.argv[1]; t=0
for l in sys.stdin:
    try: m=json.loads(l)
    except ValueError: continue
    if m.get("event")=="message" and (m.get("message") or "").split()[:2]==["beat",peer]: t=max(t,int(m.get("time",0)))
print(t)' "$PEER") || pt=""
  if [ -z "$pt" ]; then echo "peer watch: the control topic could not be read; $PEER not judged this run" >&2
  else
    [ "$pt" -gt 0 ] && echo "$pt" > "$ST/peer-last"
    plast=$(cat "$ST/peer-last" 2>/dev/null || echo "")
    tq=""; [ "$TEST" = peer-silent ] || [ "$PAGE_TEST" = peer-silent ] && tq="TEST (on purpose) "
    if [ -z "$plast" ] && [ -z "$tq" ]; then echo "peer watch: no heartbeat from $PEER seen yet; not armed"
    else
      psil=0; [ -n "$plast" ] && [ $(( now - plast )) -gt "$PEER_STALE_S" ] && psil=1; [ -n "$tq" ] && psil=1
      page_cond peer-silent $psil "$PEER: ${tq}DATABASE BOX SILENT" \
        "${tq}No alarm run from $PEER since $( [ -n "$plast" ] && utc "$plast" || echo never) (watched from $HOST): the box is off or its alarm timer stopped, so its own DATABASE DOWN page cannot fire. Callers on $PEER may be failing. First: Hetzner console, is $PEER running? Then on it: systemctl status sl-pg-alarms.timer postgresql@17-main." \
        "$PEER's heartbeat is back"
      [ "$TEST" = peer-silent ] && page_cond peer-silent 0 "" "" "test over"
    fi
  fi
fi
[ -n "$CTL_URL" ] && { ntfy_to "$CTL_URL" -s -m 20 -o /dev/null -H "Priority: 1" -H "Tags: beat" -d "beat $HOST $now" \
  || echo "heartbeat not posted" >&2; }
exit 0
