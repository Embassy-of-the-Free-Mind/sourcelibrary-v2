#!/bin/bash
# Guard for the first copy from Supabase (v3 #969), every 10 minutes on sl-pg-1 (sl-pg-live-copy-guard.timer).
# PRIOR ART: alarms/check.sh (same page-once/clear shape, same ntfy helper) watches the box and the physical
# replica; nothing watched a logical subscription, and nothing could stop one. This one can: each restart of a
# table copy is billed again by Supabase, so a loop must end by itself.
#
# Reads: pg_subscription_rel (states), pg_stat_subscription_stats (sync/apply errors), the postgres log (copy starts
# per table), bytes received on the public interface since the subscription was made, free disk; on Supabase,
# through the subscription's own connection (pub-psql.py), each slot's `behind` and wal_status.
# STOPS the copy (ALTER SUBSCRIPTION ... DISABLE) and pages at high priority when, before every table is `r`:
#   - one table's copy has started 3 times (restarted twice);
#   - RX_LIMIT_GB (170) has been received;
#   - free disk on / falls under MIN_FREE_GB (40).
# Pages (does not stop) when: the copy received under 50 MB in the last 30 min before all tables are `r`
# (stalled); the finisher's heartbeat is older than 30 min (finish.sh on main died or hangs); the guard cannot
# read the publisher. A stop is latched in $D/guard-tripped: the guard never enables the subscription again.
#   guard.sh            one round (the timer)
#   guard.sh status     print the last state
#   GUARD_TEST=1 guard.sh   page once that the guard runs (and clear), nothing else changes
set -uo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
D=${LIVE_COPY_DIR:-/var/lib/sl-postgres/live-copy}
SUB=sl_from_supabase
RX_LIMIT_GB=${RX_LIMIT_GB:-170}
MIN_FREE_GB=${MIN_FREE_GB:-40}
IFACE=${IFACE:-eth0}
PGLOG=/var/log/postgresql/postgresql-17-main.log
export NTFY_ENV_FILE=${NTFY_ENV_FILE:-/etc/sl-postgres/ntfy.env}
NTFY_LIB=${NTFY_LIB:-/opt/sl-postgres/ntfy.sh}
mkdir -p "$D"
HOST=$(hostname -s); now=$(date +%s); ts=$(date -u +%FT%TZ)

if [ "${1:-}" = status ]; then cat "$D/state.json" 2>/dev/null; [ -f "$D/guard-tripped" ] && echo "TRIPPED: $(cat "$D/guard-tripped")"; exit 0; fi

notify() { bash "$NTFY_LIB" -s -m 20 -H "Title: $HOST: $2" -H "Priority: $1" -H "Tags: rotating_light" \
  -d "$3 — owner: live copy from Supabase (v3 #969); runbook infrastructure/postgres-selfhost/live-copy/README.md" >/dev/null || true; }
cond() { local n=$1 p=$2 on=$3 msg=$4 f="$D/alarm-$1.firing"
  if [ "$on" = 1 ]; then
    if [ ! -f "$f" ] || [ $(( now - $(stat -c %Y "$f") )) -ge 21600 ]; then notify "$p" "$n" "$msg"; echo "$msg" > "$f"; fi
  elif [ -f "$f" ]; then notify 2 "$n cleared" "was: $(cat "$f")"; rm -f "$f"; fi; }
q() { timeout 60 sudo -u postgres psql -X -At -q -F'|' -d postgres -c "$1" 2>/dev/null; }

if [ -n "${GUARD_TEST:-}" ]; then notify 3 "live-copy guard test" "TEST (on purpose): the guard runs and can page"; echo "test page sent"; exit 0; fi

exists=$(q "select count(*) from pg_subscription where subname = '$SUB'")
[ "$exists" = 1 ] || { echo "{\"at\":\"$ts\",\"subscription\":false}" > "$D/state.json"; exit 0; }

# --- subscriber side
states=$(q "select coalesce(string_agg(s||':'||n, ' ' order by s), '') from (select srsubstate::text s, count(*) n from pg_subscription_rel r join pg_subscription p on p.oid=r.srsubid where p.subname='$SUB' group by 1) x")
total=$(q "select count(*) from pg_subscription_rel r join pg_subscription p on p.oid=r.srsubid where p.subname='$SUB'")
ready=$(q "select count(*) from pg_subscription_rel r join pg_subscription p on p.oid=r.srsubid where p.subname='$SUB' and srsubstate='r'")
copying=$(q "select coalesce(string_agg(srrelid::regclass::text||':'||srsubstate::text, ' '), '') from pg_subscription_rel r join pg_subscription p on p.oid=r.srsubid where p.subname='$SUB' and srsubstate in ('d','f','s')")
enabled=$(q "select subenabled from pg_subscription where subname='$SUB'")
read -r apply_err sync_err <<< "$(q "select apply_error_count||' '||sync_error_count from pg_stat_subscription_stats where subname='$SUB'" | tr '|' ' ')"
workers=$(q "select count(*) from pg_stat_subscription where subname='$SUB' and pid is not null")
all_ready=0; [ -n "$total" ] && [ "$total" -gt 0 ] && [ "$ready" = "$total" ] && all_ready=1

# bytes received on the public interface since the subscription was made (copy-start.json holds the baseline;
# a reboot resets the counter, so the guard keeps a running sum in rx.acc)
rx_now=$(cat /sys/class/net/$IFACE/statistics/rx_bytes)
[ -f "$D/rx.last" ] || echo "$rx_now" > "$D/rx.last"
[ -f "$D/rx.acc" ] || echo 0 > "$D/rx.acc"
rx_last=$(cat "$D/rx.last"); acc=$(cat "$D/rx.acc")
if [ "$rx_now" -ge "$rx_last" ]; then acc=$(( acc + rx_now - rx_last )); else acc=$(( acc + rx_now )); fi
echo "$acc" > "$D/rx.acc"; echo "$rx_now" > "$D/rx.last"
rx_gb=$(awk -v b="$acc" 'BEGIN{printf "%.1f", b/1e9}')
echo "$now $acc" >> "$D/rx.history"
rx_30=$(awk -v t=$(( now - 1800 )) '$1 <= t {b=$2} END{print b+0}' "$D/rx.history")
rx_gain30=$(( acc - rx_30 ))
free_gb=$(( $(df --output=avail -B1 / | tail -1) / 1000000000 ))

# copy starts per table, from the postgres log since the subscription was made
since=$(python3 -c "import json;print(json.load(open('$D/copy-start.json'))['at'])" 2>/dev/null || echo 1970-01-01T00:00:00Z)
since_l=$(date -u -d "$since" '+%Y-%m-%d %H:%M:%S')
maxstarts=$(cat "$PGLOG.1" "$PGLOG" 2>/dev/null | awk -v s="$since_l" '($1" "substr($2,1,8)) >= s' \
  | grep -oE 'table synchronization worker for subscription "'"$SUB"'", table "[^"]+" has started' \
  | sort | uniq -c | sort -rn | head -1 | awk '{c=$1; $1=""; sub(/.*table "/,""); sub(/" has started/,""); print c" "$0}')
starts=${maxstarts%% *}; starts=${starts:-0}; starts_tbl=${maxstarts#* }

# --- publisher side (read only), through the subscription's own connection
pub=$(timeout 60 python3 -I "$HERE/pub-psql.py" -XAt -F'|' -c "select coalesce(string_agg(slot_name||':'||active||':'||coalesce(wal_status,'?')||':'||coalesce(pg_wal_lsn_diff(pg_current_wal_lsn(), confirmed_flush_lsn),0)::bigint, ' '),'') from pg_replication_slots where slot_name = '$SUB' or slot_name like 'pg\_%\_sync\_%'" 2>/dev/null)
pub_ok=$?
maxbehind=$(echo "$pub" | tr ' ' '\n' | awk -F: '{if ($4+0 > m) m = $4+0} END{print m+0}')
lost=$(echo "$pub" | tr ' ' '\n' | grep -c ':lost:' || true)

tripped=""
[ -f "$D/guard-tripped" ] && tripped=$(cat "$D/guard-tripped")
reason=""
if [ "$all_ready" = 0 ] && [ -z "$tripped" ]; then
  [ "${starts:-0}" -ge 3 ] && reason="the copy of $starts_tbl has started $starts times (restarted twice)"
  [ -z "$reason" ] && awk -v g="$rx_gb" -v l="$RX_LIMIT_GB" 'BEGIN{exit !(g+0 >= l+0)}' && reason="$rx_gb GB received before every table is r (limit $RX_LIMIT_GB)"
  [ -z "$reason" ] && [ "$free_gb" -lt "$MIN_FREE_GB" ] && reason="free disk ${free_gb} GB (limit $MIN_FREE_GB)"
  if [ -n "$reason" ]; then
    q "alter subscription $SUB disable" >/dev/null
    enabled=$(q "select subenabled from pg_subscription where subname='$SUB'")
    echo "$ts $reason (subscription enabled=$enabled after DISABLE)" > "$D/guard-tripped"; tripped=$(cat "$D/guard-tripped")
    notify 5 "live copy STOPPED" "Guard disabled the subscription $SUB: $reason. Tables r $ready/$total, $rx_gb GB received. The slot on Supabase is kept (it holds WAL up to the 3 GB cap, then Supabase invalidates it): decide on #969 whether to resume (ALTER SUBSCRIPTION $SUB ENABLE) or drop it (live-copy/README.md, Stop)."
  fi
fi
# free disk under the limit pages even after every table is r (it no longer stops anything)
[ "$all_ready" = 1 ] && cond disk-low 5 $([ "$free_gb" -lt "$MIN_FREE_GB" ] && echo 1 || echo 0) "free disk ${free_gb} GB on $HOST"

# stalled copy: under 50 MB received in 30 min, the subscription enabled and the copy not finished
stall=0
if [ "$all_ready" = 0 ] && [ -z "$tripped" ] && [ "$enabled" = t ] && [ $(( now - $(head -1 "$D/rx.history" | cut -d' ' -f1) )) -ge 1800 ] && [ "$rx_gain30" -lt 50000000 ]; then stall=1; fi
cond copy-stalled 4 $stall "the copy received $(( rx_gain30 / 1000000 )) MB in 30 min; tables r $ready/$total; copying: $copying; workers $workers; sync errors $sync_err (tail $PGLOG)"
# the finisher (finish.sh on main) touches finisher.heartbeat every round
fh=$D/finisher.heartbeat; fstale=0
if [ ! -f "$D/finish-done.json" ] && [ -f "$fh" ] && [ $(( now - $(stat -c %Y "$fh") )) -gt 1800 ]; then fstale=1; fi
cond finisher-stale 4 $fstale "finish.sh on main has not reported for $(( (now - $(stat -c %Y "$fh" 2>/dev/null || echo $now)) / 60 )) min (ps on main; tail /root/.sl-pg/live-copy/finish.log)"
cond publisher-unreadable 3 $([ "$pub_ok" = 0 ] && echo 0 || echo 1) "the guard could not read Supabase's slots through the subscription's connection"

printf '{"at":"%s","enabled":"%s","tables":%s,"ready":%s,"states":"%s","copying":"%s","workers":%s,"sync_error_count":%s,"apply_error_count":%s,"max_copy_starts":%s,"max_copy_starts_table":"%s","rx_gb":%s,"rx_gain_30min_mb":%s,"free_gb":%s,"slots":"%s","max_behind_bytes":%s,"lost_slots":%s,"tripped":"%s"}\n' \
  "$ts" "$enabled" "${total:-0}" "${ready:-0}" "$states" "$copying" "${workers:-0}" "${sync_err:-0}" "${apply_err:-0}" "$starts" "${starts_tbl:-}" \
  "$rx_gb" "$(( rx_gain30 / 1000000 ))" "$free_gb" "$pub" "${maxbehind:-0}" "${lost:-0}" "$tripped" > "$D/state.json.tmp"
mv -f "$D/state.json.tmp" "$D/state.json"
cat "$D/state.json" >> "$D/guard.jsonl"
cat "$D/state.json"
