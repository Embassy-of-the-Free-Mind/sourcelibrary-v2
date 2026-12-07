#!/bin/bash
# CUTOVER.md "Staying current" step 6, on sl-pg-1 as root (v3 #969): once every table is `r`, the held-back
# post-data, the two HNSW indexes (CONCURRENTLY, so the apply worker is not blocked on page_translations), ANALYZE,
# the backup timer back on, PostgREST started. finish.sh on main starts it detached and reads post-copy.json.
# PRIOR ART: restore/post-data.sh (post-data of a dump restore, timed); this one runs while the subscription
# applies, splits out the HNSW builds and does not switch conf profiles (the steady profile is already on).
#
#   ( setsid nohup bash live-copy/post-copy.sh ) > /var/lib/sl-postgres/live-copy/post-copy.out 2>&1 < /dev/null &
#   post-copy.sh --resume     after a failed run: the held post-data is not repeated once it has finished, a valid
#                             HNSW index is kept, an invalid one is dropped and built again
#
# Build memory: a parallel HNSW build takes its whole maintenance_work_mem as shared memory at once, whatever the
# table's size, and shared_buffers is shared memory too. On 2026-11-25 this script asked for a fixed 45GB (measured
# on 21 November under the load profile, shared_buffers 4GB) while the steady profile held 15GB: 60 GB of shared
# memory on a 61 GB box with no swap. The kernel killed the checkpointer and Postgres was down for 83 minutes.
# So each build's memory is now worked out from the box: never more than RAM - shared_buffers - 8 GB, and no
# more than the table needs.
set -uo pipefail
D=/var/lib/sl-postgres/live-copy
SUB=sl_from_supabase
KITDIR="$(cd "$(dirname "$0")/.." && pwd)"   # before the cd: $0 may be relative
cd /tmp
q() { sudo -u postgres psql -X -At -q -d postgres -c "$1"; }
step() { echo "$(date -u +%FT%TZ) $*" | tee -a "$D/post-copy.log"; }
fail() { step "FAILED: $*"; printf '{"at":"%s","ok":false,"failed":"%s"}\n' "$(date -u +%FT%TZ)" "$*" > "$D/post-copy.json"; exit 1; }
RESUME=0; [ "${1:-}" = --resume ] && RESUME=1
# only a live process that IS post-copy.sh counts: after a reboot the number can belong to anything
if [ -f "$D/post-copy.pid" ] && tr '\0' ' ' < "/proc/$(cat "$D/post-copy.pid")/cmdline" 2>/dev/null | grep -q 'post-copy\.sh'; then
  echo "post-copy.sh is running (pid $(cat "$D/post-copy.pid"))" >&2; exit 2
fi
if [ -f "$D/post-copy.json" ]; then
  if [ "$RESUME" = 1 ] && grep -q '"ok":false' "$D/post-copy.json"; then mv "$D/post-copy.json" "$D/post-copy.failed-$(date -u +%Y%m%dT%H%M%SZ).json"
  else echo "post-copy.json exists: already ran (--resume continues a failed run)" >&2; exit 2; fi
fi
# #983 item 2: this step runs code in `public` as the superuser; refuse while a box login could have changed that code
sudo -u postgres psql -X -At -d postgres -f "$KITDIR/front/sql/box-login-closed.sql" >/dev/null \
  || { echo "box login open: close it for this step (front/sql/box-login-closed.sql, header)" >&2; exit 2; }
echo $$ > "$D/post-copy.pid"

total=$(q "select count(*) from pg_subscription_rel r join pg_subscription p on p.oid=r.srsubid where p.subname='$SUB'")
ready=$(q "select count(*) from pg_subscription_rel r join pg_subscription p on p.oid=r.srsubid where p.subname='$SUB' and srsubstate='r'")
[ "$total" = 89 ] && [ "$ready" = 89 ] || fail "tables r $ready of $total (want 89 of 89)"

t0=$(date +%s)
# a failed run from before held.done existed (2026-11-25) left its proof in the log instead
if [ "$RESUME" = 1 ] && [ ! -f "$D/held.done" ]; then
  old=$(grep -E 'held post-data done in [0-9]+ min' "$D/post-copy.log" 2>/dev/null | tail -1)
  [ -n "$old" ] && echo "$(echo "$old" | cut -d' ' -f1) $(echo "$old" | grep -oE 'done in [0-9]+' | cut -d' ' -f3)" > "$D/held.done"
fi
if [ "$RESUME" = 1 ] && [ -f "$D/held.done" ]; then
  step "resume: held post-data already ran ($(cat "$D/held.done")); not repeated"
  held_min=$(cut -d' ' -f2 "$D/held.done")
else
  step "held post-data: $(grep -c '^-- Name:' "$D/held.sql") entries"
  # ON_ERROR_STOP=0: a failed statement is counted below and the rest still run. psql itself ends non-zero only
  # when it lost the server, and then the held step is NOT done: no held.done, so --resume runs it again.
  { echo '\timing on'; cat "$D/held.sql"; } | sudo -u postgres psql -X -e -v ON_ERROR_STOP=0 -d postgres > "$D/held.log" 2>&1 \
    || fail "held post-data: psql lost the server part-way (tail $D/held.log)"
  awk '/^(CREATE|ALTER|GRANT|REVOKE|REFRESH|COMMENT|SELECT|SET|SECURITY)/{h=substr($0,1,160)} /^Time: /{print $2 "\t" h}' "$D/held.log" | sort -rn > "$D/held-timings.tsv"
  grep ERROR "$D/held.log" > "$D/held-errors.txt" || true
  held_min=$(( ($(date +%s) - t0) / 60 ))
  echo "$(date -u +%FT%TZ) $held_min" > "$D/held.done"
  step "held post-data done in $held_min min, $(wc -l < "$D/held-errors.txt") errors"
fi

# What one build may take: RAM minus shared_buffers minus 8 GB for the backends, the apply worker and the kernel.
ram_gb=$(awk '/MemTotal/{print int($2/1048576)}' /proc/meminfo)
sb_gb=$(q "select ceil(setting::bigint * 8192 / 1073741824.0)::int from pg_settings where name = 'shared_buffers'")
# an empty answer (Postgres restarting) would count as 0 and bring back the over-ask this sum exists to prevent
[[ "$ram_gb" =~ ^[0-9]+$ && "$sb_gb" =~ ^[0-9]+$ ]] || fail "could not read RAM ('$ram_gb') or shared_buffers ('$sb_gb')"
budget=$(( ram_gb - sb_gb - 8 ))
[ "$budget" -ge 2 ] || fail "no memory for an index build: RAM ${ram_gb} GB, shared_buffers ${sb_gb} GB"
step "HNSW: $(grep -c 'CREATE INDEX CONCURRENTLY' "$D/hnsw.sql") indexes; RAM ${ram_gb} GB, shared_buffers ${sb_gb} GB, so at most ${budget}GB a build"
hnsw_report=""
hnsw_from=$(( $(wc -l < "$D/hnsw.log" 2>/dev/null || echo 0) + 1 ))
while IFS= read -r stmt; do
  name=$(echo "$stmt" | grep -oE 'CONCURRENTLY [^ ]+' | cut -d' ' -f2)
  table=$(echo "$stmt" | grep -oE ' ON [^ ]+' | cut -d' ' -f3)
  valid=$(q "select i.indisvalid from pg_index i join pg_class c on c.oid = i.indexrelid where c.relname = '$name' and c.relnamespace = 'public'::regnamespace")
  [ "$valid" = t ] && { step "HNSW $name: already valid, kept"; hnsw_report="$hnsw_report${hnsw_report:+, }\"$name\": 0"; continue; }
  [ "$valid" = f ] && { step "HNSW $name: dropping the invalid index an earlier run left"; q "drop index concurrently if exists public.$name" || fail "drop invalid $name"; }
  # the graph is about the size of the table it indexes or smaller: the table's size plus 2 GB, capped at the budget. A graph
  # that outgrows its memory still builds (pgvector goes on on disk, slower, and says so in hnsw.log).
  mem=$(q "select least($budget, greatest(2, ceil(pg_table_size('$table'::regclass) / 1073741824.0)::int + 2))")
  [ -n "$mem" ] || fail "HNSW $name: could not size table $table"
  avail=$(awk '/MemAvailable/{print int($2/1048576)}' /proc/meminfo)
  [ "$avail" -ge $(( mem + 4 )) ] || fail "HNSW $name wants ${mem}GB and ${avail} GB is available (4 GB must stay free on top)"
  step "HNSW $name: maintenance_work_mem ${mem}GB (${avail} GB available)"
  s=$(date +%s)
  # a failed CONCURRENTLY build leaves an INVALID index behind: drop it and fail
  if ! { echo "SET maintenance_work_mem = '${mem}GB';"; echo "SET max_parallel_maintenance_workers = 8;"; echo "SET search_path = public, extensions;"; echo "$stmt"; } \
       | sudo -u postgres psql -X -v ON_ERROR_STOP=1 -d postgres >> "$D/hnsw.log" 2>&1; then
    q "drop index concurrently if exists public.$name" >/dev/null 2>&1
    fail "HNSW $name (see $D/hnsw.log)"
  fi
  m=$(( ($(date +%s) - s) ))
  step "HNSW $name: $(( m / 60 )) min $(( m % 60 )) s"
  hnsw_report="$hnsw_report${hnsw_report:+, }\"$name\": $m"
done < <(python3 -I - "$D/hnsw.sql" <<'PY'
import re, sys
txt = open(sys.argv[1]).read()
for m in re.finditer(r"^CREATE INDEX CONCURRENTLY[^;]*;", txt, re.M | re.S):
    print(" ".join(m.group(0).split()))
PY
)
tail -n "+$hnsw_from" "$D/hnsw.log" 2>/dev/null | grep -q -i "no longer fits" && step "NOTE: a graph outgrew its memory (hnsw.log): that build went on on disk, slower"
invalid=$(q "select count(*) from pg_index i join pg_class c on c.oid=i.indexrelid join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and not i.indisvalid")
[ "$invalid" = 0 ] || fail "$invalid invalid indexes in public"
t2=$(date +%s)

step "ANALYZE"
sudo -u postgres vacuumdb --analyze-only --jobs=8 -d postgres > "$D/analyze.log" 2>&1 || fail "vacuumdb --analyze-only (see $D/analyze.log)"
t3=$(date +%s)

# a schema-only dump creates the 10 materialized views unpopulated; fill them so a read on ours answers (they are
# not replicated: the CUTOVER window refreshes them again, and pg_cron keeps them fresh after the switch)
for mv in $(q "select format('%I.%I', schemaname, matviewname) from pg_matviews where schemaname='public'"); do
  q "refresh materialized view $mv" >/dev/null 2>> "$D/matview-errors.txt" || step "matview $mv refresh failed (not fatal)"
done

step "backup timer back on (the full backup of the new copy is #968's), PostgREST started"
touch /var/lib/sl-pg-alarms/backup-expected
systemctl enable --now sl-pg-backup.timer
systemctl start postgrest; sleep 3
systemctl is-active --quiet postgrest || fail "PostgREST did not start"

idx=$(q "select count(*) from pg_indexes where schemaname='public'")
size=$(q "select pg_size_pretty(pg_database_size('postgres'))")
printf '{"at":"%s","ok":true,"held_min":%s,"held_errors":%s,"hnsw_s":{%s},"analyze_min":%s,"public_indexes":%s,"database_size":"%s"}\n' \
  "$(date -u +%FT%TZ)" "$held_min" "$(wc -l < "$D/held-errors.txt")" "$hnsw_report" "$(( (t3 - t2) / 60 ))" "$idx" "$size" > "$D/post-copy.json"
step "done: $(cat "$D/post-copy.json")"
