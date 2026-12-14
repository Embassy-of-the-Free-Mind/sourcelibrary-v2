#!/bin/bash
# Alarms for the self-hosted MongoDB box (#346), every 5 minutes from sl-alarms.timer, to ntfy.
# PRIOR ART: scripts/maintenance/*-alarm*.sh and the uptime lanes page the same ntfy topic for Atlas-era
# services; none checks a mongod, a follower, mongot or PBM, so this is new.
#
# Each condition pages once when it starts, again every REPEAT_H hours while it lasts, and once when it
# clears. State: /var/lib/sl-alarms/<name>.firing.
# Test a condition on purpose: ALARM_TEST=<name> check.sh   (names below; it fires that one and clears it)
# Dry run that pages nobody and leaves the real state alone (after a change to this file):
#   cp -a /var/lib/sl-alarms /tmp/al; ALARM_STATE=/tmp/al NTFY=http://127.0.0.1:9/x bash check.sh
set -uo pipefail
# Alarm topic and token (#444): the repo's one shell helper (scripts/lib/ntfy.sh, copied to /opt/sl-mongo/ntfy.sh)
# reads NTFY_URL and NTFY_TOKEN from /etc/sl-mongo/ntfy.env (600 root). NTFY=<url> still sends somewhere else.
export NTFY_ENV_FILE=${NTFY_ENV_FILE:-/etc/sl-mongo/ntfy.env}
NTFY_LIB=${NTFY_LIB:-/opt/sl-mongo/ntfy.sh}
ntfy_send() { # curl arguments; the topic URL is added last
  if [ -r "$NTFY_LIB" ]; then bash "$NTFY_LIB" ${NTFY:+"--url=$NTFY"} "$@"
  elif [ -n "${NTFY:-}" ]; then curl "$@" "$NTFY"   # a dry run's own url (header), no token
  # no helper and no NTFY: say so and fail; there is no built-in topic to fall back to (#1793)
  else echo "ntfy: $NTFY_LIB is missing or unreadable and NTFY is not set; this alarm was NOT sent (#1793)" >&2; return 78; fi; }
ST=${ALARM_STATE:-/var/lib/sl-alarms}; mkdir -p "$ST"   # ALARM_STATE=<a copy> with NTFY=<elsewhere> is a dry run
REPEAT_H=${REPEAT_H:-6}
HOST=$(hostname -s)
TEST=${ALARM_TEST:-}
now=$(date +%s)

# Wake or quiet (#1431, Derek 2026-12-11): only "the database is down" wakes the phone. These conditions (and their
# all-clears, at low) go to the alarm topic as class database-down; every other one goes to the quiet topic, which
# the morning digest reads. Needs the #1431 copy of /opt/sl-mongo/ntfy.sh; an older copy ignores NTFY_WAKE and sends
# everything to the alarm topic, as before.
WAKE_CONDS="mongod-down member-down listener-down"
notify() { # notify <priority> <title> <body>
  local n=${2% cleared} wake="" cl=""
  case " $WAKE_CONDS " in *" $n "*) wake=database-down; [ "$n" != "$2" ] && cl=1 ;; esac
  NTFY_WAKE=$wake NTFY_CLEARED=$cl ntfy_send -s -m 20 -H "Title: $HOST: $2" -H "Priority: $1" -H "Tags: rotating_light" \
    -d "$3 — owner: self-hosted MongoDB (v3 #346), runbook infrastructure/mongo-selfhost/README.md" >/dev/null || true; }
# Planned work (README "Patching"): `echo $(( $(date +%s) + 900 )) > /var/lib/sl-alarms/quiet-until` on a box
# holds back NEW pages from that box until then. 60 minutes at most: a later or unreadable value is ignored, so a
# forgotten file cannot switch the alarms off. A condition that is still true when the quiet ends pages then.
QUIET=0; qu=$(cat "$ST/quiet-until" 2>/dev/null | tr -dc 0-9)
[ -n "$qu" ] && [ "$qu" -gt "$now" ] && [ $(( qu - now )) -le 3600 ] && QUIET=1
# cond <name> <priority> <is-firing 0/1> <message> [repeat hours, default REPEAT_H]
cond() { local n=$1 p=$2 on=$3 msg=$4 f="$ST/$1.firing" rep=${5:-$REPEAT_H}
  [ "$TEST" = "$n" ] && { on=1; msg="TEST FIRING (on purpose): $msg"; }
  if [ "$on" = 1 ]; then
    if [ "$QUIET" = 1 ] && [ "$TEST" != "$n" ] && [ ! -f "$f" ]; then echo "QUIET (planned work) $n: $msg"; return 0; fi
    if [ ! -f "$f" ] || [ $(( now - $(stat -c %Y "$f") )) -ge $(( rep * 3600 )) ]; then notify "$p" "$n" "$msg"; echo "$msg" > "$f"; fi
    echo "FIRING $n: $msg"
  elif [ -f "$f" ]; then notify 2 "$n cleared" "was: $(cat "$f")"; rm -f "$f"; echo "cleared $n"; fi
  [ "$TEST" = "$n" ] && [ "$3" != 1 ] && { notify 2 "$n cleared" "test over"; rm -f "$f"; }
  return 0; }
q() { # mongosh as the monitor user (read-only roles); password read inside mongosh
  timeout 60 mongosh --quiet "mongodb://127.0.0.1:27017/?directConnection=true" \
    --eval "db.getSiblingDB('admin').auth('monitor', fs.readFileSync('/etc/sl-mongo/monitor.pw','utf8').trim()); void 0" --eval "$1" 2>/dev/null; }
age() { [ -f "$1" ] && echo $(( now - $(date -d "$(python3 -c "import json,sys;print(json.load(open('$1'))['$2'])" 2>/dev/null || echo 1970-01-01)" +%s) )) || echo 999999999; }

# mongod
ok=$(q 'print(db.adminCommand({ping:1}).ok)')
[ "$ok" = 1 ] && down=0 || down=1
cond mongod-down 5 $down "mongod does not answer on 127.0.0.1:27017 (systemctl status mongod)"

# the set (2026-11-17, three members): reported by the PRIMARY only, so one event pages once; with no
# primary at all every member reports it. STARTUP2 (initial sync) counts as healthy, not behind.
set=$(q 'const s=rs.status(); const me=s.members.find(m=>m.self); const p=s.members.find(m=>m.state===1);
  if (!p) { print("NOPRIMARY"); } else if (me.state===1) { const bad=[], slow=[];
    for (const m of s.members) { if (m.health!==1 || ![1,2,5,7].includes(m.state)) bad.push(m.name+":"+m.stateStr);
      else if (m.state===2) { const lag=(p.optimeDate-m.optimeDate)/1000; if (lag>300) slow.push(m.name+":"+Math.round(lag)+"s"); } }
    print("BAD="+bad.join(",")+";SLOW="+slow.join(",")); } else { print("SECONDARY"); }')
case "$set" in
  NOPRIMARY) cond member-down 5 1 "replica set has NO primary (rs.status() from $HOST)" ;;
  BAD=*) bad=${set#BAD=}; bad=${bad%%;*}; slow=${set##*SLOW=}
    cond member-down 5 $([ -n "$bad" ] && echo 1 || echo 0) "replica set member(s) not healthy: $bad"
    cond member-behind 4 $([ -n "$slow" ] && echo 1 || echo 0) "secondary more than 5 min behind the primary: $slow" ;;
  *) cond member-down 5 0 ""; cond member-behind 4 0 "" ;;   # a secondary, or no answer (mongod-down covers that)
esac

# follower and backups run on one box only (README); members skip those checks
# Watched only while a follower is ENABLED. Since the way back to Atlas ended (2026-12-08, reverse follower
# stopped and disabled on Derek's yes) both are disabled on purpose; without this the check fell back to the
# forward follower, off since the 2026-11-24 switch, and paged "follower not running" every 6 h. Any
# follower alarm still firing is cleared once.
if [ -f /etc/systemd/system/sl-follower-apply.service ] && ! systemctl -q is-enabled sl-reverse-apply 2>/dev/null \
   && ! systemctl -q is-enabled sl-follower-apply 2>/dev/null; then
  for c in follower-stopped follower-behind follower-gap; do cond "$c" 4 0 ""; done
elif [ -f /etc/systemd/system/sl-follower-apply.service ]; then
# follower: both halves running, heartbeats fresh, not behind, no gap, not stopped on an event
# after cutover the reverse follower (our set -> Atlas) is the one enabled and watched instead (README, "Reverse follower")
if [ "$(systemctl is-enabled sl-reverse-apply 2>/dev/null)" = enabled ]; then FD=/var/lib/sl-reverse; FU=sl-reverse; else FD=/var/lib/sl-follower; FU=sl-follower; fi
R=$FD/journal/recorder-state.json; A=$FD/apply-state.json
rs=$(systemctl is-active $FU-record); as=$(systemctl is-active $FU-apply)
rage=$(age $R heartbeat); aage=$(age $A heartbeat)
stopped=0; why=""
[ "$rs" != active ] && { stopped=1; why+="recorder $rs; "; }
[ "$as" != active ] && { stopped=1; why+="applier $as; "; }
[ "$rage" -gt 180 ] && { stopped=1; why+="recorder heartbeat ${rage}s old; "; }
[ "$aage" -gt 180 ] && { stopped=1; why+="applier heartbeat ${aage}s old; "; }
cond follower-stopped 5 $stopped "follower not running: ${why:-ok}"
behind=$(python3 -c "import json;print(json.load(open('$A')).get('behind_s',0))" 2>/dev/null || echo 0)
# events Atlas has that the recorder has not seen show as recorder lag; the applier's own backlog as behind_s
last_ev=$(age $R last_event_t)
cond follower-behind 4 $([ "${behind:-0}" -gt 300 ] && echo 1 || echo 0) "follower ${behind}s behind the journal (5 min allowed); last Atlas event seen ${last_ev}s ago"
gap=$(python3 -c "import json;s=json.load(open('$R'));print(1 if s.get('gap_open') else 0)" 2>/dev/null || echo 0)
stopr=$(python3 -c "import json;print(json.load(open('$A')).get('stopped_reason') or '')" 2>/dev/null)
cond follower-gap 5 $([ "$gap" = 1 ] || [ -n "$stopr" ] && echo 1 || echo 0) "follower reports a gap or stopped on an event it will not guess at: ${stopr:-oplog history lost (README, Gap)}"
# warnings the applier logged (e.g. a search index change on Atlas), each paged once
AL=$FD/alerts.ndjson; seen=$ST/alerts.seen; [ "$FU" = sl-reverse ] && seen=$ST/alerts.seen.reverse
if [ -f "$AL" ]; then n=$(wc -l < "$AL"); s=$(cat "$seen" 2>/dev/null || echo 0)
  [ "$n" -gt "$s" ] && { notify 4 "follower warning" "$(tail -n $(( n - s )) "$AL" | head -c 600)"; echo "$n" > "$seen"; }; fi
fi

# disk
pct=$(df --output=pcent / | tail -1 | tr -dc 0-9)
cond disk-75 4 $([ "$pct" -gt 75 ] && echo 1 || echo 0) "disk / at ${pct}% (alarm above 75%; STOP rule: under 60 GB free)"

# a restart that has waited too long (#724; README "Patching"): unattended upgrades install a kernel or a library
# and nothing restarts into it. reboot-required's own date moves with every new update, so the box's uptime is the clock.
up_d=$(( $(cut -d. -f1 /proc/uptime) / 86400 ))
cond restart-waiting 3 $([ -f /var/run/reboot-required ] && [ "$up_d" -ge 30 ] && echo 1 || echo 0) \
  "an installed update needs a restart and this box has been up ${up_d} days (30 allowed): rolling restart, one member at a time (README, Patching)" 168

# connections and cache pressure (#724): one serverStatus read.
# Cache: WiredTiger makes the callers' own threads evict at 95 % full or 20 % dirty, which is when queries stall;
# two runs in a row (5 min apart) so one checkpoint or one large scan does not page.
read -r ccur cmax cfill cdirty <<< "$(q 'const s=db.adminCommand({serverStatus:1}); const c=s.wiredTiger.cache, m=c["maximum bytes configured"]; print([s.connections.current, s.connections.current+s.connections.available, Math.round(100*c["bytes currently in the cache"]/m), Math.round(100*c["tracked dirty bytes in the cache"]/m)].join(" "))')"
case "$ccur$cmax$cfill$cdirty" in ''|*[!0-9]*) ccur=0; cmax=1; cfill=0; cdirty=0 ;; esac   # no answer: mongod-down covers it
chigh=0; cwhy="mongod ${ccur} of ${cmax}"
[ $(( ccur * 100 / cmax )) -ge 75 ] && chigh=1
if [ -r /etc/sl-mongo/listener.env ] && systemctl is-enabled -q haproxy 2>/dev/null; then
  LPORT=$(sed -n 's/^LISTEN_PORT=//p' /etc/sl-mongo/listener.env | tr -dc 0-9)
  lmax=$(awk '$1=="maxconn"{print $2; exit}' /etc/haproxy/haproxy.cfg); lcur=$(ss -Htn state established "( sport = :$LPORT )" 2>/dev/null | wc -l)
  [ -n "$lmax" ] && [ "$lmax" -gt 0 ] && { cwhy+=", listener ${lcur} of ${lmax}"; [ $(( lcur * 100 / lmax )) -ge 75 ] && chigh=1; }
fi
cond connections-high 4 $chigh "connections at 75 % of a limit or more: $cwhy (haproxy refuses new callers at its maxconn; README, Listener)"
cf=$ST/cache-high.count
if [ "$cfill" -ge 95 ] || [ "$cdirty" -ge 20 ]; then echo $(( $(cat "$cf" 2>/dev/null || echo 0) + 1 )) > "$cf"; else rm -f "$cf"; fi
cond cache-pressure 4 $([ "$(cat "$cf" 2>/dev/null || echo 0)" -ge 2 ] && echo 1 || echo 0) \
  "WiredTiger cache ${cfill}% full, ${cdirty}% dirty for two runs (queries stall at 95 % full or 20 % dirty): find the scan in mongod.log (Slow query, COLLSCAN) or the write storm"

# the public TLS listener (sl-db-2 and sl-db-3 only; README "Listener"). mongod can be healthy while no outside
# caller reaches it, so this asks the way a caller does: this member's public name, TLS, the certificate, haproxy,
# mongod's proxy port. The hello needs no password. One retry, so a single lost packet or DNS answer does not page.
if [ -r /etc/sl-mongo/listener.env ] && systemctl is-enabled -q haproxy 2>/dev/null; then
  LNAME=$(sed -n 's/^LISTEN_NAME=//p' /etc/sl-mongo/listener.env | tr -d '"'"'"' ')
  lhello() { timeout 20 mongosh --quiet "mongodb://$LNAME:$LPORT/?tls=true&directConnection=true&serverSelectionTimeoutMS=8000" --eval 'print("HELLO"+db.hello().ok)' 2>/dev/null | grep -c HELLO1; }
  lwhy=""
  [ "$(systemctl is-active haproxy)" = active ] || lwhy+="haproxy $(systemctl is-active haproxy); "
  hs=$(echo | timeout 10 openssl s_client -connect "127.0.0.1:$LPORT" -servername "$LNAME" 2>/dev/null)
  echo "$hs" | grep -q 'Verify return code: 0 (ok)' || lwhy+="TLS handshake on the listener port fails or the certificate does not verify; "
  if [ -z "$lwhy" ]; then [ "$(lhello)" = 1 ] || { sleep 5; [ "$(lhello)" = 1 ] || lwhy+="TLS works but no hello from mongod through the listener (its proxy port, or this box cannot resolve its own listener name); "; }; fi
  cond listener-down 5 $([ -n "$lwhy" ] && echo 1 || echo 0) "outside callers (the website) cannot reach this member: ${lwhy}systemctl status haproxy; journalctl -u haproxy -n 50"
  # the certificate is renewed on main about 30 days before it ends and pushed here; under 21 days means that failed
  cend=$(echo "$hs" | openssl x509 -noout -enddate 2>/dev/null | cut -d= -f2)
  [ -n "$cend" ] || cend=$(openssl x509 -noout -enddate -in /etc/haproxy/certs/listener.pem 2>/dev/null | cut -d= -f2)
  cdays=$(( ( $(date -d "${cend:-now}" +%s) - now ) / 86400 ))
  cond listener-cert 4 $([ -n "$cend" ] && [ "$cdays" -lt 21 ] && echo 1 || echo 0) \
    "the listener certificate ends in ${cdays} days (21 allowed); every outside caller refuses it after that. On main: systemctl status certbot.timer; certbot renew (README, Listener)" 24
fi

# oplog window
win=$(q 'const o=db.getSiblingDB("local").oplog.rs; const f=o.find({},{ts:1}).sort({$natural:1}).limit(1).next().ts, l=o.find({},{ts:1}).sort({$natural:-1}).limit(1).next().ts; print(Math.floor((l.getHighBits()-f.getHighBits())/3600))')
# a freshly built set has a short window because it is young, not because the oplog is small
born=$(q 'print(Math.floor(db.getSiblingDB("local").oplog.rs.find({},{ts:1}).sort({$natural:1}).limit(1).next().ts.getHighBits()))')
young=$([ -n "$born" ] && [ $(( now - born )) -lt 90000 ] && echo 1 || echo 0)
cond oplog-window 4 $([ -n "$win" ] && [ "$win" -lt 24 ] && [ "$young" = 0 ] && echo 1 || echo 0) "oplog window ${win:-?} h (under 24 h): raise oplogSizeMB or find the write storm"

# backups (only on the box whose timers take them)
if systemctl is-enabled -q sl-backup-fallback.timer 2>/dev/null; then
# both kinds: the PBM backup (PITR base) and the mongodump fallback (the one the restore test restores)
bage=$(age /var/lib/sl-backup/last-backup.json at); fage=$(age /var/lib/sl-backup/last-fallback.json at)
[ "$fage" -gt "$bage" ] && { bage=$fage; bwhich="fallback dump (journalctl -u sl-backup-fallback)"; } || bwhich="PBM backup (journalctl -u sl-backup-daily)"
cond backup-old 4 $([ "$bage" -gt $(( 26 * 3600 )) ] && echo 1 || echo 0) "newest good $bwhich is $(( bage / 3600 )) h old (26 h allowed)"
# the monthly copy (v3 #942): from the 3rd of a month that month's copy must be there, before it the previous month's
if systemctl is-enabled -q sl-monthly-copy.timer 2>/dev/null; then
mmiss=$(python3 - /var/lib/sl-backup/last-monthly.json <<'PY' 2>/dev/null || echo "unreadable last-monthly.json"
import json, sys, datetime
d = datetime.datetime.now(datetime.timezone.utc).date()
want = d.strftime('%Y-%m') if d.day >= 3 else (d.replace(day=1) - datetime.timedelta(days=1)).strftime('%Y-%m')
try: m = json.load(open(sys.argv[1]))
except FileNotFoundError: m = {}
if not m.get('ok'): print('last monthly copy failed: %s' % m.get('note', 'never ran')[:160] if m else 'no monthly copy recorded')
elif m.get('month', '') < want: print('newest monthly copy is %s, %s expected' % (m.get('month'), want))
PY
)
cond monthly-copy-missing 3 $([ -n "$mmiss" ] && echo 1 || echo 0) "$mmiss (journalctl -u sl-monthly-copy; monthly/ in the bucket)" 24
fi
rt=/var/lib/sl-backup/restore-test.json
# Since 2026-11-22 the test runs on sl-web-4 (README "Restore test"), which puts its result in the bucket as
# restore-tests/latest.json. While this box's own timer is off, copy that here every 30 min, so this alarm and the
# readers of $rt (data-registry-check, the reliability audit) see the newest result wherever the test ran.
if ! systemctl is-enabled -q sl-restore-test.timer 2>/dev/null && [ -r /etc/sl-mongo/s3.env ]; then
  if [ ! -f "$rt.fetched" ] || [ $(( now - $(stat -c %Y "$rt.fetched") )) -ge 1800 ]; then
    ( set -a; . /etc/sl-mongo/s3.env; set +a
      timeout 60 aws --endpoint-url "$S3_ENDPOINT" s3 cp --only-show-errors "s3://$S3_BUCKET/restore-tests/latest.json" "$rt.new" ) >/dev/null 2>&1 \
      && python3 -c "import json,sys;json.load(open(sys.argv[1]))['ok']" "$rt.new" 2>/dev/null && mv "$rt.new" "$rt"
    rm -f "$rt.new"; touch "$rt.fetched"; fi
  # the test runs twice a week (Wed, Sun): a result over 4.5 days old means the restore box stopped running it
  rtage=$(age "$rt" at)
  [ "$rtage" -gt $(( 108 * 3600 )) ] && python3 -c "import json,sys;json.dump({'at':'1970-01-01T00:00:00Z','ok':False,'note':'no restore test result for %d h (sl-web-4: systemctl status sl-restore-test; restore-tests/latest.json in the bucket)'%(int(sys.argv[2])//3600)},open(sys.argv[1]+'.stale','w'))" "$rt" "$rtage" && rt=$rt.stale
fi
rtok=$(python3 -c "import json;print(1 if json.load(open('$rt'))['ok'] else 0)" 2>/dev/null || echo 1)
cond restore-test-failed 4 $([ "$rtok" = 0 ] && echo 1 || echo 0) "last restore test failed: $(python3 -c "import json;print(json.load(open('$rt'))['note'][:200])" 2>/dev/null)"
fi

# logs copied off the box (#833), on every member whose timer is on. backup/ship-logs.sh pages its own failures;
# this is for the timer that never ran. One missed night heals itself on the next run, so it waits for two.
if systemctl is-enabled -q sl-ship-logs.timer 2>/dev/null; then
lage=$(age /var/lib/sl-backup/last-logship.json at)
cond logs-not-copied 3 $([ "$lage" -gt $(( 50 * 3600 )) ] && echo 1 || echo 0) "mongod logs were last copied to the bucket $(( lage / 3600 )) h ago (50 h allowed; journalctl -u sl-ship-logs)"
fi

# mongot and the four search indexes
h=$(curl -s -m 10 127.0.0.1:8080/health)
cond mongot-down 4 $(echo "$h" | grep -q SERVING && echo 0 || echo 1) "mongot health: ${h:-no answer} (systemctl status mongot)"
notready=$(q 'const want={books:"books_search",pages:"pages_search",gallery_images:"gallery_search",entities:"entities_search"}; const bad=[];
for (const [c,n] of Object.entries(want)) { let s; try { s=db.getSiblingDB("bookstore").getCollection(c).aggregate([{$listSearchIndexes:{name:n}}]).toArray()[0]; } catch(e) { s=null; }
  if (!s || s.status!=="READY") bad.push(n+":"+(s?s.status:"missing")); if (!s) break; } print(bad.length ? bad.join(" ") : "OK")')
# an empty answer is a failed or timed-out query (each lookup takes ~20 s to fail while mongot is down), not "all READY"
[ "$notready" = OK ] && notready="" || notready=${notready:-"no answer from \$listSearchIndexes"}
[ -f "$ST/search-expected" ] || notready=""   # armed once the indexes are first built (README, Search)
cond search-not-ready 4 $([ -n "$notready" ] && echo 1 || echo 0) "search index not READY: $notready"
exit 0
