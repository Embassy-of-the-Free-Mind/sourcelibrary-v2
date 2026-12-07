#!/bin/bash
# One-screen health report for a member of the self-hosted MongoDB set (#346; README "Upkeep"). Read-only.
# Run ON a member:  bash /opt/sl-mongo/ops/health.sh      Prints no password, address or hostname.
# PRIOR ART: alarms/check.sh pages on thresholds every 5 min; this prints the VALUES behind them (and a few it
# does not watch) for the weekly look and for before/after a restart. listener/check-listener.mjs proves the
# listener's access rules, which this does not repeat.
set -uo pipefail
q() { timeout 90 mongosh --quiet "mongodb://127.0.0.1:27017/?directConnection=true" \
  --eval "db.getSiblingDB('admin').auth('monitor', fs.readFileSync('/etc/sl-mongo/monitor.pw','utf8').trim()); void 0" --eval "$1" 2>&1 | tail -20; }
echo "== $(hostname -s)  $(date -u +'%F %T') UTC"
echo "box: up $(( $(cut -d. -f1 /proc/uptime) / 86400 )) days, kernel $(uname -r), restart needed: $([ -f /var/run/reboot-required ] && echo yes || echo no), services waiting for a restart: $(needrestart -b 2>/dev/null | grep -c NEEDRESTART-SVC)"
echo "disk /: $(df --output=pcent,avail -h / | tail -1 | xargs)  (alarm above 75 %)"
u=""; for n in mongod mongot pbm-agent haproxy sl-alarms.timer sl-backup-daily.timer sl-backup-fallback.timer sl-follower-record sl-follower-apply sl-reverse-record sl-reverse-apply; do
  [ "$(systemctl is-enabled "$n" 2>/dev/null)" = enabled ] && u+="$n=$(systemctl is-active "$n") "; done
echo "enabled units: $u"
echo "failed units: $(systemctl --failed --no-legend --plain 2>/dev/null | awk '{print $1}' | tr '\n' ' ')"
echo "alarms firing now: $(ls /var/lib/sl-alarms 2>/dev/null | grep '\.firing$' | sed 's/\.firing$//' | tr '\n' ' ')  | last alarm run: $(systemctl show sl-alarms.service -p ExecMainExitTimestamp --value), result $(systemctl show sl-alarms.service -p Result --value)"
q '
const st=db.adminCommand({replSetGetStatus:1}), me=st.members.find(m=>m.self), p=st.members.find(m=>m.stateStr=="PRIMARY");
print("set: this member "+me.stateStr+", "+(p?Math.max(0,Math.round((p.optimeDate-me.optimeDate)/1000))+" s behind the primary":"NO PRIMARY")+"; members "+st.members.map(m=>m.stateStr+(m.health==1?"":"(unhealthy)")).join(", "));
const cfg=db.adminCommand({replSetGetConfig:1}).config; print("set config v"+cfg.version+": "+cfg.members.map(m=>"priority "+m.priority+" votes "+m.votes+(m.hidden?" hidden":"")).join(" | "));
const s=db.adminCommand({serverStatus:1});
const ol=db.getSiblingDB("local").oplog.rs, f=ol.find().sort({$natural:1}).limit(1).next().ts.t, l=ol.find().sort({$natural:-1}).limit(1).next().ts.t;
print("oplog window: "+((l-f)/3600).toFixed(1)+" h  (alarm under 24 h)");
print("mongod "+s.version+", up "+(s.uptime/86400).toFixed(1)+" days; connections "+s.connections.current+" of "+(s.connections.current+s.connections.available)+" ("+s.connections.active+" active), rejected "+(s.connections.rejected||0));
const c=s.wiredTiger.cache, m=c["maximum bytes configured"];
print("cache: "+Math.round(100*c["bytes currently in the cache"]/m)+" % of "+(m/2**30).toFixed(0)+" GiB full, "+(100*c["tracked dirty bytes in the cache"]/m).toFixed(1)+" % dirty  (alarm at 95 % full or 20 % dirty)");
print("since start: sorts without an index "+s.metrics.operation.scanAndOrder+", write conflicts "+s.metrics.operation.writeConflicts+", cursors timed out "+s.metrics.cursor.timedOut+", user asserts "+s.asserts.user);
try { const si=db.getSiblingDB("bookstore").getCollectionNames().length; print("bookstore collections: "+si); } catch(e) { print("bookstore collections: "+e.codeName); }
'
echo "mongot: $(curl -s -m 4 127.0.0.1:8080/health 2>/dev/null | grep -o 'SERVING\|NOT_SERVING' || echo 'no answer')"
if [ -r /etc/sl-mongo/listener.env ] && systemctl is-enabled -q haproxy 2>/dev/null; then
  P=$(sed -n 's/^LISTEN_PORT=//p' /etc/sl-mongo/listener.env | tr -dc 0-9); N=$(sed -n 's/^LISTEN_NAME=//p' /etc/sl-mongo/listener.env | tr -d '"'"'"' ')
  hs=$(echo | timeout 10 openssl s_client -connect "127.0.0.1:$P" -servername "$N" 2>/dev/null)
  e=$(echo "$hs" | openssl x509 -noout -enddate 2>/dev/null | cut -d= -f2)
  src=$(ss -Htn state established "( sport = :$P )" | awk '{print $4}' | sed -E 's/:[0-9]+$//' | sort | uniq -c | sort -rn)
  echo "listener: $(echo "$src" | awk '{s+=$1} END{print s+0}') connections of $(awk '$1=="maxconn"{print $2; exit}' /etc/haproxy/haproxy.cfg) from $(echo "$src" | grep -c .) addresses, the largest holds $(echo "$src" | head -1 | awk '{print $1+0}') (limit per address 400; alarm at 75 % of the total); certificate verifies: $(echo "$hs" | grep -c 'Verify return code: 0 (ok)'), ends in $(( ( $(date -d "${e:-now}" +%s) - $(date +%s) ) / 86400 )) days (alarm under 21)"
fi
if systemctl is-enabled -q sl-backup-fallback.timer 2>/dev/null; then
  b=""; for f in /var/lib/sl-backup/last-backup.json /var/lib/sl-backup/last-fallback.json /var/lib/sl-backup/restore-test.json; do
    [ -f "$f" ] && b+="$(basename "$f" .json) written $(( ( $(date +%s) - $(stat -c %Y "$f") ) / 3600 )) h ago; "; done
  echo "backups (alarm: a backup over 26 h old, a restore test over 108 h old or failed): $b"
fi
L=/var/log/mongodb/mongod.log
[ -r "$L" ] && echo "mongod.log, last 200 MB: $(tail -c 200000000 "$L" | grep -c '"s":"E"') error lines, $(tail -c 200000000 "$L" | grep -c 'not authorized') not-authorized, $(tail -c 200000000 "$L" | grep -c '"Slow query"') slow queries, of which collection scans $(tail -c 200000000 "$L" | grep '"Slow query"' | grep -c COLLSCAN)"
