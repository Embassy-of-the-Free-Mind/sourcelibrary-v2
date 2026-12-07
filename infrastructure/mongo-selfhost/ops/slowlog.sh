#!/bin/bash
# One member's slow operations for one UTC day, as query SHAPES, plus its $queryStats and $indexStats (v3 #833 item 2).
# Read-only. Not installed on the members: ops/slow-digest.mjs on main sends this file over ssh once a day, with
# DAY=YYYY-MM-DD and the parser (ops/slowlog.mjs) in SLOWLOG_JS put in front of it, so the copy in the repo is the copy
# that runs. Query VALUES never leave the member: slowlog.mjs reduces every line to field names and operators here.
# Prints three JSON lines and no password, address or hostname:
#   FILES {...}   which log files held DAY (logrotate turns mongod.log over at 00:00 UTC; older days are .N.gz)
#   SLOW  {...}   the day's "Slow query" lines grouped by shape, each with its callers (from slowlog.mjs)
#   STATS {...}   $queryStats top shapes since restart, every index's use counter since restart, the restart time
# With HOUR=YYYY-MM-DDTHH (ops/slow-points.mjs, hourly, v3 #1469): SLOW holds that hour only, with single operations
# for the page's scatter, and STATS is skipped (the indexes and $queryStats are the daily run's).
# The profiler is never touched and mongod.conf is not read or changed: the 100 ms slow-op log is the source.
# PRIOR ART: ops/metrics.sh (the same ssh path, every 5 min, numbers only).
set -uo pipefail
: "${DAY:?DAY=YYYY-MM-DD}" "${SLOWLOG_JS:?SLOWLOG_JS (put in front by slow-digest.mjs)}"
L=${SLOWLOG_LOG_DIR:-/var/log/mongodb}   # overridable for tests/unit/slow-query-digest.test.ts only
prev=$(date -u -d "$DAY -1 day" +%F)
first_t() { case "$1" in *.gz) zcat -f "$1" 2>/dev/null | head -c 300 ;; *) head -c 300 "$1" ;; esac | sed -n 's/^{"t":{"$date":"\([^"]*\)".*/\1/p' | head -1; }
files=()
for f in "$L/mongod.log" "$L/mongod.log.1" $(ls "$L"/mongod.log.*.gz 2>/dev/null | sort -t. -k3 -n); do
  [ -r "$f" ] || continue
  t=$(first_t "$f")
  # A file holds DAY when it began on DAY, or began in the last minutes of the day before (a late rotation).
  if [[ "$t" == "$DAY"* ]] || [[ "$t" > "${prev}T23:55" && "$t" < "${DAY}T00:00" ]]; then files+=("$f"); fi
done
names=$(for f in "${files[@]}"; do printf '"%s",' "$(basename "$f")"; done)
echo "FILES {\"day\":\"$DAY\",\"files\":[${names%,}]}"
if [ ${#files[@]} -eq 0 ]; then
  echo 'SLOW {"error":"no log file for that day"}'
else
  # Judged by the parser's own line, not the pipeline's status: grep exits 1 when it matches nothing, which is a day
  # with no slow operations, not a failure.
  slow=$(for f in "${files[@]}"; do zcat -f "$f"; done \
    | LC_ALL=C nice -n 19 grep -F -e '"Slow query"' -e '"client metadata"' -e 'Successfully authenticated' \
    | SLOWLOG_RUN=1 SLOWLOG_DAY="$DAY" SLOWLOG_HOUR="${HOUR:-}" nice -n 19 node --input-type=module -e "$SLOWLOG_JS" 2>/dev/null | grep '^SLOW ' | tail -1)
  if [ -n "$slow" ]; then echo "$slow"; else echo 'SLOW {"error":"parser failed"}'; fi
fi
[ -n "${HOUR:-}" ] && exit 0
out=$(timeout 240 mongosh --quiet "mongodb://127.0.0.1:27017/?directConnection=true&serverSelectionTimeoutMS=8000" \
  --eval "db.getSiblingDB('admin').auth('monitor', fs.readFileSync('/etc/sl-mongo/monitor.pw','utf8').trim()); void 0" --eval '
const o = { qs: [], idx: [] };
const s = db.adminCommand({ serverStatus: 1 });
o.uptime_s = Math.round(Number(s.uptime)); o.restarted_at = new Date(Date.now() - o.uptime_s * 1000).toISOString();
try { o.state = db.adminCommand({ replSetGetStatus: 1 }).members.find((m) => m.self).stateStr; } catch (e) {}
try {
  // Values in $queryStats keys are already replaced by their type; only counters and the hash leave here.
  o.qs = db.getSiblingDB("admin").aggregate([{ $queryStats: {} },
    { $project: { _id: 0, h: "$queryShapeHash", coll: "$key.queryShape.cmdNs.coll", db: "$key.queryShape.cmdNs.db", cmd: "$key.queryShape.command",
      exec: "$metrics.execCount", us: "$metrics.totalExecMicros.sum" } },
    { $sort: { us: -1 } }, { $limit: 400 }], { maxTimeMS: 60000 }).toArray()
    .map((r) => ({ h: r.h, ns: r.db + "." + r.coll, cmd: r.cmd, exec: Number(r.exec || 0), ms: Math.round(Number(r.us || 0) / 1000) }));
} catch (e) { o.qs_error = String(e.codeName || e.message).slice(0, 80); }
const b = db.getSiblingDB("bookstore");
for (const c of b.getCollectionInfos({ type: "collection" }, { nameOnly: true })) {
  if (c.name.startsWith("system.")) continue;
  try {
    const st = b.getCollection(c.name).aggregate([{ $indexStats: {} }], { maxTimeMS: 20000 }).toArray();
    let sizes = {};
    try { sizes = b.runCommand({ collStats: c.name, scale: 1 }).indexSizes || {}; } catch (e) {}
    for (const i of st) o.idx.push({ coll: c.name, name: i.name, ops: Number(i.accesses.ops), since: i.accesses.since,
      ttl: i.spec.expireAfterSeconds != null, unique: !!i.spec.unique, hidden: !!i.spec.hidden, mb: Math.round(Number(sizes[i.name] || 0) / 1e5) / 10 });
  } catch (e) { o.idx_error = (o.idx_error || 0) + 1; }
}
print("STATS " + JSON.stringify(o));
' 2>&1 | grep '^STATS ' | tail -1)
if [ -n "$out" ]; then echo "$out"; else echo 'STATS {"error":"mongod did not answer"}'; fi
