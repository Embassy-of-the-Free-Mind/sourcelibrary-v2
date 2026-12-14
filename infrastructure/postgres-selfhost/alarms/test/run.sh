#!/bin/bash
# The page channel's test, one command (v3 #1155): alarms/check.sh ITSELF against a scratch Postgres and a stand-in
# for ntfy on 127.0.0.1 (test/fake-ntfy.py), with the clock moved forward by hand (ALARM_NOW and the stand-in's clock
# file), so ten minutes take a second. The phone's Acknowledge button is played by posting exactly what the page's
# Actions header says to post.
# PRIOR ART: front/test/run.sh (the scratch cluster as `nobody`, binaries unpacked from PGDG; fetch_pg is a copy of
# its shape, without pgvector/pg_cron which check.sh does not need). Nothing tested check.sh before this.
# Section 11 (v3 #1179): the front-down page, with stand-ins for PostgREST and Caddy (test/fake-front.py) and a
# stand-in systemctl that says on which box postgrest.service is enabled.
# Section 12 (v3 #632): disk-75-data, with a stand-in df that says where the database is and how full that is.
#
#   infrastructure/postgres-selfhost/alarms/test/run.sh                 # from the repo root, as root
#   CHECK=/path/to/an/older/check.sh infrastructure/.../run.sh          # the negative control: every line must FAIL
# PG_BIN: a directory with postgres, initdb, pg_ctl (and psql, else the one on PATH); fetched when not given.
# KEEP=1 leaves the scratch directory. Exit 0 = every line passed.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
KIT="$(cd "$HERE/../.." && pwd)"
REPO="$(cd "$KIT/../.." && pwd)"
CHECK=${CHECK:-$KIT/alarms/check.sh}
[ "$(id -u)" = 0 ] || { echo "run as root (the scratch cluster runs as nobody through setpriv)" >&2; exit 2; }
S="$(mktemp -d "${TMPDIR:-/tmp}/sl-pg-alarm-test.XXXXXX")"; chmod 711 "$S"
PGRUN=(setpriv --reuid=nobody --regid=nogroup --clear-groups --)
FAKE_PID=""; FRONT_PIDS=""
cleanup() {
  local rc=$?
  [ -n "$FAKE_PID" ] && kill "$FAKE_PID" 2>/dev/null || true
  for p in $FRONT_PIDS; do kill "$p" 2>/dev/null || true; done
  [ -d "$S/data" ] && "${PGRUN[@]}" "$PG_BIN/pg_ctl" -D "$S/data" -m immediate stop >/dev/null 2>&1 || true
  if [ "${KEEP:-0}" = 1 ]; then echo "kept: $S"; else rm -rf "$S"; fi
  exit $rc
}
trap cleanup EXIT

fetch_pg() {
  local deb_arch; case "$(uname -m)" in aarch64) deb_arch=arm64 ;; x86_64) deb_arch=amd64 ;; *) echo "arch" >&2; exit 1 ;; esac
  local base=https://apt.postgresql.org/pub/repos/apt
  mkdir -p "$S/dl" "$S/pg"
  curl -fsSL "$base/dists/noble-pgdg/main/binary-$deb_arch/Packages.gz" | gzip -dc > "$S/dl/Packages"
  for pkg in postgresql-17 postgresql-client-17 libpq5; do
    read -r file sha < <(awk -v p="$pkg" 'BEGIN{RS=""} $0 ~ "\nPackage: "p"\n" || $0 ~ "^Package: "p"\n" {
        v=""; f=""; s=""; n=split($0, L, "\n"); for (i=1;i<=n;i++) { if (L[i] ~ /^Version: /) v=substr(L[i],10);
        if (L[i] ~ /^Filename: /) f=substr(L[i],11); if (L[i] ~ /^SHA256: /) s=substr(L[i],9) } print v" "f" "s }' "$S/dl/Packages" \
      | sort -V | tail -1 | cut -d' ' -f2-)
    [ -n "$file" ] || { echo "no $pkg in PGDG" >&2; exit 1; }
    curl -fsSL -o "$S/dl/$pkg.deb" "$base/$file"
    echo "$sha  $S/dl/$pkg.deb" | sha256sum -c --quiet
    dpkg-deb -x "$S/dl/$pkg.deb" "$S/pg"
  done
  PG_BIN="$S/pg/usr/lib/postgresql/17/bin"
  export LD_LIBRARY_PATH="$S/pg/usr/lib/$(uname -m)-linux-gnu${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}"
}
[ -n "${PG_BIN:-}" ] || { echo "fetching Postgres 17 (PGDG, unpacked into the scratch directory)"; fetch_pg; }
PSQL_BIN="$PG_BIN/psql"; [ -x "$PSQL_BIN" ] || PSQL_BIN=$(command -v psql)

# ---- the scratch cluster, on a socket in the scratch directory only (no TCP listener)
mkdir -p "$S/data" "$S/sock"; chown nobody:nogroup "$S/data" "$S/sock"
"${PGRUN[@]}" "$PG_BIN/initdb" -D "$S/data" -A trust -U postgres >/dev/null
PGPORT=$(python3 -I -c 'import socket;s=socket.socket();s.bind(("127.0.0.1",0));print(s.getsockname()[1])')
pg_up()   { "${PGRUN[@]}" "$PG_BIN/pg_ctl" -D "$S/data" -s -w -l "$S/data/../sock/pg.log" -o "-c listen_addresses= -k $S/sock -p $PGPORT" start; }
pg_down() { "${PGRUN[@]}" "$PG_BIN/pg_ctl" -D "$S/data" -s -w -m fast stop; }
pg_up

# ---- the stand-in for ntfy
NPORT=$(python3 -I -c 'import socket;s=socket.socket();s.bind(("127.0.0.1",0));print(s.getsockname()[1])')
T0=$(( $(date +%s) / 60 * 60 )); echo "$T0" > "$S/clock"
python3 -I "$HERE/fake-ntfy.py" "$NPORT" "$S/clock" & FAKE_PID=$!
N=http://127.0.0.1:$NPORT
for _ in $(seq 50); do curl -fs "$N/_all" >/dev/null && break; sleep 0.1; done
cat > "$S/ntfy.env" <<EOF
NTFY_URL=$N/shared
NTFY_TOKEN=test-token-not-a-secret
NTFY_PAGE_URL=$N/page
NTFY_CTL_URL=$N/ctl
EOF
chmod 600 "$S/ntfy.env"

# ---- the front (v3 #1179): stand-ins for PostgREST and Caddy (test/fake-front.py, each answers what its mode file
# says), their addresses where check.sh reads them on a box, and a systemctl that says postgrest is enabled on a box
# while $S/enabled-<box> exists (none at first: the lines above run as before, with no front)
free_port() { python3 -I -c 'import socket;s=socket.socket();s.bind(("127.0.0.1",0));print(s.getsockname()[1])'; }
RPORT=$(free_port); CPORT=$(free_port)
echo 401 > "$S/mode-pgrst"; echo 401 > "$S/mode-caddy"
python3 -I "$HERE/fake-front.py" "$RPORT" "$S/mode-pgrst" & FRONT_PIDS="$FRONT_PIDS $!"
python3 -I "$HERE/fake-front.py" "$CPORT" "$S/mode-caddy" & FRONT_PIDS="$FRONT_PIDS $!"
printf 'server-host = "127.0.0.1"\nserver-port = %s\n' "$RPORT" > "$S/postgrest.conf"
echo "FRONT_PORT=$CPORT" > "$S/front.env"
printf '#!/bin/bash\n[ "$1 $2 $3" = "is-enabled -q postgrest" ] && [ -e "%s/enabled-$ALARM_HOST" ] && exit 0\nexit 1\n' "$S" > "$S/systemctl"
chmod 755 "$S/systemctl"
# df as check.sh calls it: / is always 10% full; the database's disk is what $S/datadisk says ("<mount> <pct> <free>G")
echo "/ 10% 270G" > "$S/datadisk"
printf '#!/bin/bash\n[ "$1" = --output=pcent ] && { printf "Use%%%%\\n 10%%%%\\n"; exit; }\necho Header; cat "%s/datadisk"\n' "$S" > "$S/df"; chmod 755 "$S/df"
# PostgREST's own session in Postgres (its LISTEN pgrst connection), played by a psql that sleeps under its name
SESS_PID=""
sess_on()  { "${PGRUN[@]}" env PGAPPNAME="PostgREST 16.6" "$PSQL_BIN" -X -q -h "$S/sock" -p "$PGPORT" -U postgres -d postgres \
               -c "select pg_sleep(3600)" >/dev/null 2>&1 & SESS_PID=$!; FRONT_PIDS="$FRONT_PIDS $SESS_PID"
             for _ in $(seq 50); do [ "$("${PGRUN[@]}" "$PSQL_BIN" -X -At -h "$S/sock" -p "$PGPORT" -U postgres -d postgres -c "select count(*) from pg_stat_activity where application_name like 'PostgREST%'")" = 1 ] && break; sleep 0.1; done; }
sess_off() { "${PGRUN[@]}" "$PSQL_BIN" -X -q -At -h "$S/sock" -p "$PGPORT" -U postgres -d postgres \
               -c "select pg_terminate_backend(pid) from pg_stat_activity where application_name like 'PostgREST%'" >/dev/null
             [ -n "$SESS_PID" ] && { wait "$SESS_PID" 2>/dev/null || true; }; SESS_PID=""; return 0; }
for _ in $(seq 50); do curl -s -o /dev/null "http://127.0.0.1:$CPORT/" && curl -s -o /dev/null "http://127.0.0.1:$RPORT/" && break; sleep 0.1; done

# run_at <minutes after T0> <box> [args]: check.sh as that box, with its own state directory
run_at() { local m=$1 box=$2; shift 2; local t=$(( T0 + m * 60 )); echo "$t" > "$S/clock"
  local peer=sl-pg-2; [ "$box" = sl-pg-2 ] && peer=sl-pg-1
  ALARM_STATE="$S/state-$box" ALARM_HOST="$box" PG_PEER="$peer" ALARM_NOW="$t" NTFY_ENV_FILE="$S/ntfy.env" \
    NTFY_LIB="$REPO/scripts/lib/ntfy.sh" PG_AS="${PGRUN[*]}" PSQL="$PSQL_BIN" PG_HOST="$S/sock" PG_PORT="$PGPORT" \
    PGUSER=postgres PG_RETRY_S=0 SYSTEMCTL="$S/systemctl" FRONT_ENV="$S/front.env" PGRST_CONF="$S/postgrest.conf" FRONT_GRACE_S="${GRACE:-0}" DF="$S/df" \
    bash "$CHECK" "$@" > "$S/last.log" 2>&1 || true; cat "$S/last.log" >> "$S/check.log"; }
# msgs <python filter over m> -> how many messages match
msgs() { curl -fs "$N/_all" | python3 -I -c 'import json,sys; ms=json.load(sys.stdin); print(sum(1 for m in ms if eval(sys.argv[1])))' "$1"; }
DOWN1='m["topic"]=="page" and m["priority"]==5 and m["title"]=="sl-pg-1: DATABASE DOWN"'
# press <title>: the newest page with that title, its Acknowledge action done as the phone would do it
press() { curl -fs "$N/_all" | python3 -I -c '
import json,sys,urllib.request
ms=[m for m in json.load(sys.stdin) if m["topic"]=="page" and m["title"]==sys.argv[1] and m["actions"]]
a=dict(p.strip().split("=",1) for p in ms[-1]["actions"].split(",")[3:])
req=urllib.request.Request(ms[-1]["actions"].split(",")[2].strip(), data=a["body"].encode(), method=a["method"],
    headers={k[8:]:v for k,v in a.items() if k.startswith("headers.")})
urllib.request.urlopen(req, timeout=5).read()' "$1"; }

FAILS=0; LINES=0
line() { LINES=$(( LINES + 1 )); if eval "$2"; then echo "PASS  $1"; else echo "FAIL  $1"; FAILS=$(( FAILS + 1 )); fi; }
st1="$S/state-sl-pg-1"

# 1. a healthy run pages nothing and leaves a heartbeat
run_at 0 sl-pg-1
line "up: no page, and one heartbeat from sl-pg-1 on the control topic" \
  '[ "$(msgs "m[\"topic\"]==\"page\"")" = 0 ] && [ "$(msgs "m[\"topic\"]==\"ctl\" and m[\"message\"].startswith(\"beat sl-pg-1 \") and m[\"priority\"]==1 and m[\"auth\"]")" = 1 ]'

# 2. Postgres stops: one page at priority 5 with an Acknowledge button, and the shared topic's one line as before
pg_down
run_at 5 sl-pg-1
line "fire: one priority-5 DATABASE DOWN page with an Acknowledge button; the shared topic still gets its line" \
  '[ "$(msgs "$DOWN1 and \"Acknowledge\" in m[\"actions\"] and \"systemctl status postgresql@17-main\" in m[\"message\"]")" = 1 ] && [ "$(msgs "m[\"topic\"]==\"shared\" and \"postgres-down\" in m[\"title\"]")" = 1 ]'
run_at 10 sl-pg-1
line "not before 10 minutes: still one page 5 minutes later" '[ "$(msgs "$DOWN1")" = 1 ]'
run_at 15 sl-pg-1
line "repeat: a second page 10 minutes after the first, nobody having acknowledged" '[ "$(msgs "$DOWN1")" = 2 ]'

# 3. the phone's button
press "sl-pg-1: DATABASE DOWN" || echo "(no page to press)"
run_at 20 sl-pg-1; run_at 25 sl-pg-1; run_at 30 sl-pg-1; run_at 35 sl-pg-1
line "acknowledged by the button: no page after it (still 2 after 20 more minutes); the ack's state holds the time it was pressed" \
  '[ "$(msgs "$DOWN1")" = 2 ] && grep -q "^acknowledged $(date -u -d "@$(( T0 + 900 ))" +%FT%TZ) by the page.s Acknowledge button" "$st1/page-postgres-down.ack"'

# 4. Postgres back: a clear on the page channel, the outage in the history with who acknowledged
pg_up
run_at 40 sl-pg-1
line "clear: a cleared line on the page channel; history has the outage and the acknowledgement; state empty" \
  '[ "$(msgs "m[\"topic\"]==\"page\" and m[\"title\"]==\"sl-pg-1: DATABASE DOWN: cleared\"")" = 1 ] && grep -q "postgres-down pages=2 acknowledged" "$st1/page-history.log" && [ ! -e "$st1/page-postgres-down.since" ]'

# 5. a second outage pages again (the first one's acknowledgement does not carry over), and a hand ack stops it
pg_down
run_at 45 sl-pg-1
line "second outage: pages again" '[ "$(msgs "$DOWN1")" = 3 ]'
run_at 46 sl-pg-1 --ack postgres-down
run_at 55 sl-pg-1; run_at 65 sl-pg-1
line "hand acknowledgement (check.sh --ack): recorded as hand, no repeat after it" \
  '[ "$(msgs "$DOWN1")" = 3 ] && grep -q "by hand" "$st1/page-postgres-down.ack"'
pg_up
run_at 70 sl-pg-1

# 6. the watch on the watcher: sl-pg-2 beats, then goes quiet
run_at 70 sl-pg-2
run_at 75 sl-pg-1
line "fresh peer heartbeat: watch armed, no BOX SILENT page" \
  '[ -s "$st1/peer-last" ] && [ "$(msgs "m[\"title\"]==\"sl-pg-2: DATABASE BOX SILENT\"")" = 0 ]'
run_at 80 sl-pg-1
line "peer heartbeat 10 min old: still no page" '[ -s "$st1/peer-last" ] && [ "$(msgs "m[\"title\"]==\"sl-pg-2: DATABASE BOX SILENT\"")" = 0 ]'
run_at 86 sl-pg-1
line "stale peer heartbeat (16 min): sl-pg-1 pages that sl-pg-2 is silent, priority 5, with a button" \
  '[ "$(msgs "m[\"topic\"]==\"page\" and m[\"priority\"]==5 and m[\"title\"]==\"sl-pg-2: DATABASE BOX SILENT\" and \"watched from sl-pg-1\" in m[\"message\"] and \"Acknowledge\" in m[\"actions\"]")" = 1 ]'
run_at 96 sl-pg-1
line "peer still silent, not acknowledged: repeated at 10 min" '[ "$(msgs "m[\"title\"]==\"sl-pg-2: DATABASE BOX SILENT\" and m[\"priority\"]==5")" = 2 ]'
run_at 100 sl-pg-2; run_at 101 sl-pg-1
line "peer heartbeat back: a cleared line" '[ "$(msgs "m[\"title\"]==\"sl-pg-2: DATABASE BOX SILENT: cleared\"")" = 1 ]'

# 7. the held test through the timer path: pages as TEST, repeats, clears on its own when the minutes are over
run_at 102 sl-pg-1 --test-page postgres-down 12
run_at 103 sl-pg-1; run_at 113 sl-pg-1; run_at 118 sl-pg-1
line "held test page: TEST in the title, repeated at 10 min, cleared after its 12 minutes" \
  '[ "$(msgs "m[\"title\"]==\"sl-pg-1: TEST (on purpose) DATABASE DOWN\" and m[\"priority\"]==5")" = 2 ] && [ "$(msgs "m[\"title\"]==\"sl-pg-1: TEST (on purpose) DATABASE DOWN: cleared\"")" = 1 ]'

# 8. the one-run test (ALARM_TEST) also reaches the page channel and clears in the same run
ALARM_TEST=postgres-down run_at 120 sl-pg-1
line "ALARM_TEST=postgres-down: one TEST page and its clear, in one run" \
  '[ "$(msgs "m[\"title\"]==\"sl-pg-1: TEST (on purpose) DATABASE DOWN\" and m[\"priority\"]==5")" = 3 ] && [ "$(msgs "m[\"title\"]==\"sl-pg-1: TEST (on purpose) DATABASE DOWN: cleared\"")" = 2 ]'

# 9. found in review: an acknowledged TEST page must not silence a real outage that starts as the test ends
run_at 130 sl-pg-1 --test-page postgres-down 6
run_at 131 sl-pg-1; run_at 132 sl-pg-1 --ack postgres-down
pg_down
run_at 140 sl-pg-1
line "real outage right after an acknowledged held test: the test cycle ends and the real one pages" \
  '[ "$(msgs "$DOWN1")" = 4 ] && grep -q "TEST (on purpose)" <(curl -fs "$N/_all" | python3 -I -c "import json,sys; print([m[\"title\"] for m in json.load(sys.stdin) if m[\"title\"].endswith(\": cleared\")][-1])")'

# 10. found in review: a clear that ntfy refuses must still end the outage, so its acknowledgement does not carry over
run_at 141 sl-pg-1 --ack postgres-down
pg_up; touch "$S/clock.refuse"; run_at 145 sl-pg-1; rm -f "$S/clock.refuse"
pg_down; run_at 150 sl-pg-1
line "clear refused by ntfy: history says so, and the next outage pages again" \
  'grep -q "clear NOT DELIVERED" "$st1/page-history.log" && [ "$(msgs "$DOWN1")" = 5 ]'
pg_up; run_at 155 sl-pg-1

# 11. the front (v3 #1179): PostgREST or Caddy not answering while Postgres does, on the box where the front is enabled
FRONT1='m["topic"]=="page" and m["priority"]==5 and m["title"]=="sl-pg-1: API FRONT DOWN"'
touch "$S/enabled-sl-pg-1"; sess_on
run_at 160 sl-pg-1
line "front up: no front page, and check.sh says it asked PostgREST and Caddy" \
  '[ "$(msgs "$FRONT1")" = 0 ] && grep -q "front: PostgREST and Caddy answer on loopback" "$S/last.log"'
echo drop > "$S/mode-pgrst"; run_at 165 sl-pg-1
line "PostgREST stopped, Postgres up: one priority-5 API FRONT DOWN page with a button and the first command; the shared topic's line" \
  '[ "$(msgs "$FRONT1 and \"Acknowledge\" in m[\"actions\"] and \"while Postgres on sl-pg-1 is up\" in m[\"message\"] and \"PostgREST on loopback answers nothing\" in m[\"message\"] and \"systemctl start postgrest\" in m[\"message\"]")" = 1 ] && [ "$(msgs "m[\"topic\"]==\"shared\" and m[\"title\"]==\"sl-pg-1: front-down\" and m[\"priority\"]==5")" = 1 ]'
run_at 170 sl-pg-1
line "not before 10 minutes: still one front page 5 minutes later" '[ "$(msgs "$FRONT1")" = 1 ]'
run_at 175 sl-pg-1
line "front still down, not acknowledged: repeated at 10 min" '[ "$(msgs "$FRONT1")" = 2 ]'
echo 401 > "$S/mode-pgrst"; run_at 180 sl-pg-1
line "PostgREST back: the clear is paged, the outage is in the history" \
  '[ "$(msgs "m[\"topic\"]==\"page\" and m[\"title\"]==\"sl-pg-1: API FRONT DOWN: cleared\"")" = 1 ] && grep -q "front-down pages=2 not acknowledged" "$st1/page-history.log"'
echo 502 > "$S/mode-caddy"; run_at 185 sl-pg-1
line "Caddy alone answering 502 (PostgREST fine): a page that names Caddy" \
  '[ "$(msgs "$FRONT1 and \"Caddy on loopback answers HTTP 502\" in m[\"message\"]")" = 1 ]'
run_at 186 sl-pg-1 --ack front-down; echo 200 > "$S/mode-caddy"; run_at 196 sl-pg-1
line "hand acknowledgement holds; Caddy answering 200 with no key (the #976 fall-through) still counts as down" \
  '[ "$(msgs "$FRONT1")" = 3 ] && grep -q "FIRING front-down: .*Caddy on loopback answers HTTP 200" "$S/last.log"'
echo 401 > "$S/mode-caddy"; run_at 200 sl-pg-1
echo flap > "$S/mode-pgrst"; run_at 205 sl-pg-1
line "one failed probe, then an answer (asked twice): no page" \
  '[ "$(msgs "$FRONT1")" = 3 ] && grep -q "asked again: it answers" "$S/last.log" && [ ! -e "$st1/page-front-down.since" ]'
d0=$(msgs "$DOWN1"); pg_down; echo drop > "$S/mode-pgrst"; run_at 210 sl-pg-1
line "Postgres down too: DATABASE DOWN pages; the front is not judged and does not page" \
  '[ "$(msgs "$DOWN1")" = $(( d0 + 1 )) ] && [ "$(msgs "$FRONT1")" = 3 ] && grep -q "front: not judged while Postgres does not answer" "$S/last.log"'
pg_up; sess_on; echo 401 > "$S/mode-pgrst"; run_at 215 sl-pg-1
# the standby: postgrest.service is disabled there, so a stopped PostgREST is not a page; once enabled (a failover), it is
echo drop > "$S/mode-pgrst"; run_at 216 sl-pg-2
line "standby (postgrest disabled), PostgREST not answering: no page from sl-pg-2, and it says the front is not watched there" \
  '[ "$(msgs "m[\"title\"]==\"sl-pg-2: API FRONT DOWN\"")" = 0 ] && grep -q "front: not enabled on sl-pg-2" "$S/last.log"'
touch "$S/enabled-sl-pg-2"; run_at 217 sl-pg-2
line "the same box once postgrest is enabled there (a failover): it pages" '[ "$(msgs "m[\"title\"]==\"sl-pg-2: API FRONT DOWN\" and m[\"priority\"]==5")" = 1 ]'
echo 401 > "$S/mode-pgrst"; run_at 218 sl-pg-2; rm -f "$S/enabled-sl-pg-2"
# PostgREST alive (its 401 needs no database) but not connected: on 27 Nov it answered 401 all through a Postgres stop
sess_off; GRACE=100000 run_at 219 sl-pg-1
line "PostgREST with no session, Postgres only just up (inside the grace): not a page" \
  '[ "$(msgs "$FRONT1")" = 3 ] && grep -q "front: PostgREST and Caddy answer on loopback" "$S/last.log"'
run_at 220 sl-pg-1
line "PostgREST answers 401 but holds no session in Postgres: a page that says it is not connected" \
  '[ "$(msgs "$FRONT1 and \"holds no session in Postgres\" in m[\"message\"]")" = 1 ]'
sess_on; run_at 225 sl-pg-1
# the held test through the timer path, as the real page on the box is not (that one stops PostgREST)
run_at 230 sl-pg-1 --test-page front-down 6
run_at 231 sl-pg-1; run_at 237 sl-pg-1
line "held test page front-down: TEST in the title, cleared when its minutes are over" \
  '[ "$(msgs "m[\"title\"]==\"sl-pg-1: TEST (on purpose) API FRONT DOWN\" and m[\"priority\"]==5")" = 1 ] && [ "$(msgs "m[\"title\"]==\"sl-pg-1: TEST (on purpose) API FRONT DOWN: cleared\"")" = 1 ]'

# 12. the database's own disk (v3 #632): sl-pg-2's data is on a volume, and / alone says nothing about it. Quiet topic: a full disk does not wake anyone (#1431)
DISK='m["topic"]=="shared-quiet" and m["title"]=="sl-pg-2: disk-75-data"'
run_at 240 sl-pg-2
line "database on /: no data-disk alarm" '[ "$(msgs "$DISK")" = 0 ] && ! grep -q "data disk is not judged" "$S/last.log"'
echo "/var/lib/postgresql/17 75% 99G" > "$S/datadisk"; run_at 245 sl-pg-2
line "volume at 75%: not above the line, no alarm" '[ "$(msgs "$DISK")" = 0 ]'
echo "/var/lib/postgresql/17 76% 94G" > "$S/datadisk"; run_at 250 sl-pg-2; run_at 255 sl-pg-2
line "volume at 76% while / is at 10%: one priority-4 line that names the mount and the space left, not repeated in 5 min" \
  '[ "$(msgs "$DISK and m[\"priority\"]==4 and \"/var/lib/postgresql/17 at 76%, 94 GB free\" in m[\"message\"]")" = 1 ] && [ "$(msgs "$DISK")" = 1 ] && [ "$(msgs "m[\"title\"]==\"sl-pg-2: disk-75\"")" = 0 ]'
echo "/var/lib/postgresql/17 60% 160G" > "$S/datadisk"; run_at 260 sl-pg-2
line "volume back under the line: a cleared line" '[ "$(msgs "m[\"title\"]==\"sl-pg-2: disk-75-data cleared\"")" = 1 ]'

echo "$(( LINES - FAILS ))/$LINES passed ($CHECK)"
[ "$FAILS" = 0 ] || { echo "--- check.sh output (last 40 lines)"; tail -40 "$S/check.log"; exit 1; }
