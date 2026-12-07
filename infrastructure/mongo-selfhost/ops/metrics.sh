#!/bin/bash
# The numbers behind the database page, from ONE member, as two JSON lines (v3 #833 item 1). Read-only.
# Not installed on the members: ops/collect.mjs on main sends this file over ssh every 5 minutes
# (`ssh <member> bash -s < metrics.sh`), so the copy in the repo is the copy that runs.
# Prints no password, address or hostname.
#   BOX   {...}   the machine: uptime, disk, load, memory, units, alarms firing, listener, backups
#   MONGO {...}   mongod: set state, lag, oplog window, connections, cache, counters, sign-ins, data size,
#                 latency per class, query targeting, per-collection lock time (`top`)
# A member whose mongod does not answer still prints BOX, and MONGO {"error":"..."}.
# Counters (ops, net, conn.created, auth, cum, lat, docs, top, cache.read_bytes/pages_*) count from mongod's start; the page shows differences.
# PRIOR ART: ops/health.sh prints the same values as text for a person, once; alarms/check.sh compares them
# with thresholds and keeps nothing. Neither keeps a history, which is what this feeds.
set -uo pipefail
num() { local v; v=$(tr -dc '0-9.' <<<"${1:-}"); echo "${v:-null}"; }
now=$(date +%s)
firing=$(ls /var/lib/sl-alarms 2>/dev/null | sed -n 's/^\([a-z0-9-]*\)\.firing$/"\1"/p' | paste -sd, -)
last=$(systemctl show sl-alarms.service -p ExecMainExitTimestamp --value 2>/dev/null)
units=""; for n in mongod mongot pbm-agent haproxy sl-alarms.timer sl-backup-daily.timer sl-backup-fallback.timer sl-reverse-record sl-reverse-apply; do
  [ "$(systemctl is-enabled "$n" 2>/dev/null)" = enabled ] && units+="\"$n\":\"$(systemctl is-active "$n" | tr -dc 'a-z')\","; done
extra=""
if [ -r /etc/sl-mongo/listener.env ] && systemctl is-enabled -q haproxy 2>/dev/null; then
  P=$(sed -n 's/^LISTEN_PORT=//p' /etc/sl-mongo/listener.env | tr -dc 0-9); N=$(sed -n 's/^LISTEN_NAME=//p' /etc/sl-mongo/listener.env | tr -d '"'"'"' ')
  hs=$(echo | timeout 10 openssl s_client -connect "127.0.0.1:$P" -servername "$N" 2>/dev/null)
  e=$(echo "$hs" | openssl x509 -noout -enddate 2>/dev/null | cut -d= -f2)
  src=$(ss -Htn state established "( sport = :$P )" | awk '{print $4}' | sed -E 's/:[0-9]+$//' | sort | uniq -c | sort -rn)
  extra+=",\"listener\":{\"conns\":$(echo "$src" | awk '{s+=$1} END{print s+0}'),\"addresses\":$(echo "$src" | grep -c .),\"largest\":$(echo "$src" | head -1 | awk '{print $1+0}'),\"maxconn\":$(num "$(awk '$1=="maxconn"{print $2; exit}' /etc/haproxy/haproxy.cfg)"),\"cert_ok\":$(echo "$hs" | grep -c 'Verify return code: 0 (ok)'),\"cert_days\":$([ -n "$e" ] && echo $(( ( $(date -d "$e" +%s) - now ) / 86400 )) || echo null)}"
fi
if systemctl is-enabled -q sl-backup-fallback.timer 2>/dev/null; then
  b=""; for k in last-backup last-fallback restore-test; do f=/var/lib/sl-backup/$k.json
    [ -f "$f" ] && b+="\"${k//-/_}_age_h\":$(( ( now - $(stat -c %Y "$f") ) / 3600 )),"; done
  extra+=",\"backup\":{${b%,}}"
fi
case "$(curl -s -m 4 127.0.0.1:8080/health 2>/dev/null)" in *NOT_SERVING*) mt=false ;; *SERVING*) mt=true ;; *) mt=false ;; esac
echo "BOX {\"t\":$now,\"uptime_s\":$(cut -d. -f1 /proc/uptime),\"disk_pct\":$(num "$(df --output=pcent / | tail -1)"),\"disk_avail_gb\":$(( $(df --output=avail -k / | tail -1) / 1048576 )),\"load1\":$(num "$(cut -d' ' -f1 /proc/loadavg)"),\"mem_avail_mb\":$(( $(awk '/^MemAvailable:/{print $2}' /proc/meminfo) / 1024 )),\"reboot_required\":$([ -f /var/run/reboot-required ] && echo true || echo false),\"failed_units\":$(systemctl --failed --no-legend --plain 2>/dev/null | grep -c .),\"alarm_run_age_s\":$([ -n "$last" ] && echo $(( now - $(date -d "$last" +%s) )) || echo null),\"alarms_firing\":[${firing}],\"units\":{${units%,}},\"mongot_serving\":${mt}${extra}}"
out=$(timeout 60 mongosh --quiet "mongodb://127.0.0.1:27017/?directConnection=true&serverSelectionTimeoutMS=8000" \
  --eval "db.getSiblingDB('admin').auth('monitor', fs.readFileSync('/etc/sl-mongo/monitor.pw','utf8').trim()); void 0" --eval '
const n = (x) => (x == null ? null : Number(x)), o = {};
try {
  const st = db.adminCommand({ replSetGetStatus: 1 }), me = st.members.find((m) => m.self), p = st.members.find((m) => m.stateStr == "PRIMARY");
  o.state = me.stateStr; o.has_primary = !!p; o.lag_s = p ? Math.max(0, Math.round((p.optimeDate - me.optimeDate) / 1000)) : null;
  o.healthy = st.members.filter((m) => m.health == 1).length; o.members = st.members.length;
} catch (e) { o.set_error = String(e.codeName || e.message).slice(0, 60); }
const s = db.adminCommand({ serverStatus: 1 });
o.version = s.version; o.uptime_s = Math.round(n(s.uptime));
o.conn = { current: n(s.connections.current), available: n(s.connections.available), active: n(s.connections.active), rejected: n(s.connections.rejected || 0), created: n(s.connections.totalCreated) };
const c = s.wiredTiger.cache, m = n(c["maximum bytes configured"]);
o.cache = { max_gib: +(m / 2 ** 30).toFixed(1), used_pct: +((100 * n(c["bytes currently in the cache"])) / m).toFixed(1), dirty_pct: +((100 * n(c["tracked dirty bytes in the cache"])) / m).toFixed(2),
  // Counters (v3 #1469): bytes and pages read from disk into the cache, and pages requested from it (hit ratio).
  read_bytes: n(c["bytes read into cache"]), pages_read: n(c["pages read into cache"]), pages_req: n(c["pages requested from the cache"]) };
o.ops = {}; for (const k of ["insert", "query", "update", "delete", "getmore", "command"]) o.ops[k] = n(s.opcounters[k]);
o.net = { in: n(s.network.bytesIn), out: n(s.network.bytesOut) };
o.cum = { scan_and_order: n(s.metrics.operation.scanAndOrder), write_conflicts: n(s.metrics.operation.writeConflicts), cursors_timed_out: n(s.metrics.cursor.timedOut), user_asserts: n(s.asserts.user) };
// Activity (v3 #1469): latency per class [total µs, ops], documents returned/changed and index keys / documents read
// by queries (the targeting ratio), and per-collection lock time from `top` (ms, count; bookstore only, busiest 40).
try { const l = s.opLatencies; o.lat = { r: [n(l.reads.latency), n(l.reads.ops)], w: [n(l.writes.latency), n(l.writes.ops)], c: [n(l.commands.latency), n(l.commands.ops)] }; } catch (e) {}
try { const d = s.metrics.document, q = s.metrics.queryExecutor; o.docs = { returned: n(d.returned), inserted: n(d.inserted), updated: n(d.updated), deleted: n(d.deleted), keys: n(q.scanned), objs: n(q.scannedObjects) }; } catch (e) {}
try {
  const r = [];
  for (const [ns, v] of Object.entries(db.adminCommand({ top: 1 }).totals || {})) {
    const c = ns.startsWith("bookstore.") ? ns.slice(10) : null;
    const rl = v.readLock || {}, wl = v.writeLock || {};
    if (!c || c.startsWith("system.") || !/^[A-Za-z0-9_.-]{1,80}$/.test(c) || !(n(rl.count) + n(wl.count))) continue;
    r.push([c, Math.round(n(rl.time || 0) / 1000), n(rl.count || 0), Math.round(n(wl.time || 0) / 1000), n(wl.count || 0)]);
  }
  o.top = r.sort((a, b) => b[1] + b[3] - a[1] - a[3]).slice(0, 40);
} catch (e) { o.top_error = String(e.codeName || e.message).slice(0, 60); }
try { const a = s.security.authentication.mechanisms["SCRAM-SHA-256"].ingress.authenticate; o.auth = { tried: n(a.total), ok: n(a.successful) }; } catch (e) {}
try { const ol = db.getSiblingDB("local").oplog.rs, f = ol.find().sort({ $natural: 1 }).limit(1).next().ts.t, l = ol.find().sort({ $natural: -1 }).limit(1).next().ts.t; o.oplog_h = +((l - f) / 3600).toFixed(1); } catch (e) {}
try { const d = db.getSiblingDB("bookstore").stats(); o.data = { gb: +(n(d.dataSize) / 1e9).toFixed(2), storage_gb: +(n(d.storageSize) / 1e9).toFixed(2), index_gb: +(n(d.indexSize) / 1e9).toFixed(2), objects: n(d.objects), collections: n(d.collections) }; } catch (e) {}
print("MONGO " + JSON.stringify(o));
' 2>&1 | grep '^MONGO ' | tail -1)
if [ -n "$out" ]; then echo "$out"; else echo 'MONGO {"error":"mongod did not answer"}'; fi
