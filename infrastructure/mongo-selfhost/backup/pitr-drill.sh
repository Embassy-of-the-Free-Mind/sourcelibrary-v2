#!/bin/bash
# Point-in-time restore drill on the restore box (v3 #942; README "Point-in-time restore"): restore the whole set to
# a chosen minute with pitr-restore.sh, check that what was written before that minute is there and what was
# written after it is not, time each step, and put the result in the bucket as pitr-drills/<date>.json and
# pitr-drills/latest.json (beside restore-tests/). Runs on sl-web-4, never on a member (#346: a drill's PBM config
# once reached the live set). Timer: sl-pitr-drill.timer (quarterly).
#   [UNTIL=<UTC minute>] [MARKERS=<json>] pitr-drill.sh
# Two kinds of marker:
#  - always: bookstore.db_metrics, the database page's row every 5 min (ops/collect.mjs on main). The restored copy
#    must hold a row from the 10 min before UNTIL and none after it. Nothing is written to the live set for this,
#    so the quarterly timer needs no password of the set (this box holds none).
#  - by hand: MARKERS='{"db":"sl_drill","coll":"_pitr_drill","before":["A"],"after":["B"],"values":{"C":1}}' for
#    documents written on the live set around UNTIL: ids in `before` must be there, ids in `after` must not, and
#    `values` gives the field v each listed document must hold (an update after UNTIL must not show).
# UNTIL defaults to 30 min ago, on the minute, so its one-minute PBM slices are in the bucket.
# PRIOR ART: pitr-restore.sh (the restore this wraps; it took a CHECK file and printed times, but recorded nothing
# and had no marker that existed without a hand-written one); restore-test.sh (same box, same result layout).
HERE=$(cd "$(dirname "$0")" && pwd)
. "$HERE/common.sh"
t0=$(date +%s)
UNTIL=${UNTIL:-$(date -u -d "@$(( (t0 - 1800) / 60 * 60 ))" +%FT%TZ)}
export UNTIL PORT=${PORT:-27218} DIR=${DIR:-/var/lib/sl-pitr} KEEP=0
day=$(date -u +%F)
W=$STATE/pitr-drill; mkdir -p "$W"; LOGF=$W/restore.log; RES=$STATE/pitr-drill.json
finish() { # finish <ok> <note>
  python3 - "$1" "$2" "$LOGF" "$W/check.json" > "$RES.new" <<EOF
import json, sys, re, os, datetime
ok, note, logf, checkf = sys.argv[1] == "true", sys.argv[2], sys.argv[3], sys.argv[4]
# step times from pitr-restore.sh's own log lines ("[2026-11-24T23:50:01Z] base: ...")
marks = {"base": r"\] base: ", "dump restored": r"\] restored: ", "dump oplog replayed": r"\] dump oplog: ",
         "slices listed": r"\] \d+ PBM slices", "slices replayed": r"\] slices: ", "restored to UNTIL": r"\] restored to "}
ts, info = {}, {}
for line in open(logf, errors="replace") if os.path.exists(logf) else []:
    for k, rx in marks.items():
        if k not in ts and re.search(rx, line):
            ts[k] = line[1:21]; info[k] = line[23:].strip()[:300]
def ep(s): return datetime.datetime.strptime(s, "%Y-%m-%dT%H:%M:%SZ").replace(tzinfo=datetime.timezone.utc).timestamp()
steps, prev = [], ep("$(date -u -d @"$t0" +%FT%TZ)")
for k in marks:
    if k in ts: steps.append({"step": k, "at": ts[k], "secs": int(ep(ts[k]) - prev), "log": info[k]}); prev = ep(ts[k])
check = json.load(open(checkf)) if os.path.exists(checkf) else None
print(json.dumps({"at": "$(date -u +%FT%TZ)", "ok": ok, "note": note, "until": os.environ["UNTIL"], "box": "$HOST",
                  "secs": $(( $(date +%s) - t0 )), "steps": steps, "check": check}, indent=1))
EOF
  mv "$RES.new" "$RES"
  $S3 cp --only-show-errors "$RES" "s3://$S3_BUCKET/pitr-drills/$day.json" && $S3 cp --only-show-errors "$RES" "s3://$S3_BUCKET/pitr-drills/latest.json" \
    || page 3 "PITR drill" "could not write the result to pitr-drills/ in the bucket"; }
fail() { log "FAILED: $*"; finish false "$*"; page 4 "point-in-time drill FAILED" "$*"; exit 1; }
rm -f "$W/check.json" "$LOGF"

# room and quiet: the restore test (Wed, Sun 03:30) shares the box; the restored set is ~100 GB plus the slices
# (a Type=oneshot unit reads "activating" while it runs, so `is-active -q` alone never sees it; v3 #346)
case "$(systemctl show -p ActiveState --value sl-restore-test.service 2>/dev/null)" in active|activating|reloading) false;; *) true;; esac || fail "the restore test is running; not starting a second restore beside it"
free_gb=$(( $(df --output=avail -k "$(dirname "$DIR")" | tail -1) / 1048576 ))
[ "$free_gb" -ge "${NEED_GB:-150}" ] || fail "only $free_gb GB free under $(dirname "$DIR") (${NEED_GB:-150} GB needed)"

# the check, run by pitr-restore.sh against the restored set (mongosh, admin db)
cat > "$W/check.js" <<EOF
const until = new Date("$UNTIL"), out = {until: "$UNTIL"}, bad = [];
// 1. the database page's 5-minute rows: one in the 10 min before UNTIL, none after
const m = db.getSiblingDB("bookstore").db_metrics;
const last = m.find({at: {\$lte: until}}).sort({at: -1}).limit(1).toArray()[0];
const after = m.countDocuments({at: {\$gt: until}});
out.db_metrics = {last_before: last ? last.at.toISOString() : null, after: after};
if (!last || until - last.at > 10 * 60 * 1000) bad.push("no db_metrics row in the 10 min before UNTIL (newest " + (last ? last.at.toISOString() : "none") + ")");
if (after > 0) bad.push(after + " db_metrics rows after UNTIL");
// 2. hand-written markers, if any
const mk = ${MARKERS:-null};
if (mk) {
  const c = db.getSiblingDB(mk.db).getCollection(mk.coll); out.markers = {};
  for (const id of mk.before || []) { const d = c.findOne({_id: id}); out.markers[id] = d ? "present" : "missing"; if (!d) bad.push("marker " + id + " (before UNTIL) missing"); }
  for (const id of mk.after || []) { const d = c.findOne({_id: id}); out.markers[id] = d ? "present" : "absent"; if (d) bad.push("marker " + id + " (after UNTIL) present"); }
  for (const [id, v] of Object.entries(mk.values || {})) { const d = c.findOne({_id: id}); out.markers[id + ".v"] = d ? d.v : null; if (!d || d.v !== v) bad.push("marker " + id + ".v is " + (d ? d.v : "missing") + ", " + v + " expected"); }
}
out.bad = bad;
fs.writeFileSync("$W/check.json", JSON.stringify(out));
if (bad.length) throw new Error(bad.join("; "));
print("drill check passed");
EOF

log "drill: restore to $UNTIL on 127.0.0.1:$PORT"
CHECK=$W/check.js "$HERE/pitr-restore.sh" > "$LOGF" 2>&1; rc=$?
cat "$LOGF"
[ "$rc" = 0 ] || fail "$(grep -a 'FAILED' "$LOGF" | tail -1 | cut -c1-300)${rc:+ (exit $rc)}"
[ -s "$W/check.json" ] || fail "the check wrote no result"
finish true "restored to $UNTIL; $(python3 -c "import json;c=json.load(open('$W/check.json'));print('db_metrics newest before UNTIL', c['db_metrics']['last_before'], ', after:', c['db_metrics']['after'], (', markers ' + json.dumps(c['markers'])) if 'markers' in c else '')")"
log "drill passed in $(( $(date +%s) - t0 )) s"
