#!/bin/bash
# PRIOR ART: follower/e2e-test.sh — one direction between two scratch servers; this runs the forward and reverse
# followers together (#346 stage 2): can they pass a write back and forth, and does the cutover order lose any?
# Run on a database box: CODE_DIR=/opt/sl-follower bash e2e-loop-test.sh   (ports 27128/27129, /var/tmp/sl-e2e-loop; touches nothing else)
#
# A (:27128) plays Atlas, B (:27129) plays our set. Three parts:
#  1. HAZARD (expected to loop): forward A->B and reverse B->A both applying, each with its OWN lock file (bypassing
#     the guard on purpose), writes on both sides to the same documents. Measured: the journals keep growing after
#     the writes stop. This is why the two must never apply at once.
#  2. GUARDS: a second applier with the other's lock file exits 4; source = target exits 4.
#  3. CUTOVER ORDER (must pass): forward runs; writes on A; at T_switch writes start on B as well while A still takes
#     some (the old Vercel deploy); A's writers stop; forward drains and stops; reverse starts from T_switch. Pass =
#     both sides equal, every B write reached A, A's late writes reached B, and the journals stop growing.
set -uo pipefail
B=/var/tmp/sl-e2e-loop; rm -rf $B; mkdir -p $B
CODE=${CODE_DIR:-/opt/sl-follower}
cd "$CODE"
lines() { local n=0; for f in $1/journal-*.ndjson; do [ -f "$f" ] && n=$((n + $(wc -l < "$f"))); done; echo $n; }
iso() { date -u -d "$1" +%FT%TZ; }
up() { rm -rf $B/{a,b,jf,jr,sf,sr,g2}; mkdir -p $B/{a,b,jf,jr,sf,sr,g2}
  for p in a:27128 b:27129; do n=${p%%:*}; port=${p##*:}
    mongod --dbpath $B/$n --port $port --bind_ip 127.0.0.1 --replSet rs_$n --wiredTigerCacheSizeGB 0.25 --fork --logpath $B/$n.log >/dev/null
    mongosh --quiet --port $port --eval "rs.initiate({_id:'rs_$n',members:[{_id:0,host:'127.0.0.1:$port'}]})" >/dev/null
  done; sleep 8
  printf 'mongodb://127.0.0.1:27128/?replicaSet=rs_a&directConnection=true' > $B/a.uri
  printf 'mongodb://127.0.0.1:27129/?replicaSet=rs_b&directConnection=true' > $B/b.uri
  local SEED='const d=db.getSiblingDB("bookstore"); const docs=[]; for (let i=0;i<500;i++) docs.push({_id:i, t:"seed"+i, n:0}); d.pages.insertMany(docs);'
  mongosh --quiet --port 27128 --eval "$SEED" >/dev/null; mongosh --quiet --port 27129 --eval "$SEED" >/dev/null; }
down() { for port in 27128 27129; do mongosh --quiet --port $port --eval 'db.adminCommand({shutdown:1})' >/dev/null 2>&1; done; sleep 2; }
F="SOURCE_URI_FILE=$B/a.uri TARGET_URI_FILE=$B/b.uri JOURNAL_DIR=$B/jf STATE_DIR=$B/sf DIRECTION=forward"
R="SOURCE_URI_FILE=$B/b.uri TARGET_URI_FILE=$B/a.uri JOURNAL_DIR=$B/jr STATE_DIR=$B/sr DIRECTION=reverse"
LOCK=$B/apply.lock
VERDICT=PASS

echo "== 1. hazard: both directions applying at once (guard bypassed on purpose)"
up; START=$(iso '-2 seconds')
env $F START_AT=$START node record.mjs > $B/1-rec-f.log 2>&1 & P1=$!
env $R START_AT=$START node record.mjs > $B/1-rec-r.log 2>&1 & P2=$!
env $F LOCK_FILE=$B/sf/own.lock node apply.mjs > $B/1-app-f.log 2>&1 & P3=$!
env $R LOCK_FILE=$B/sr/own.lock node apply.mjs > $B/1-app-r.log 2>&1 & P4=$!
sleep 4
W='const d=db.getSiblingDB("bookstore"); for (let r=0;r<20;r++) { for (let i=0;i<20;i++) d.pages.updateOne({_id:i},{$set:{t:SIDE+r}}); sleep(50); }'
mongosh --quiet --port 27128 --eval "const SIDE='A'; $W" >/dev/null & WA=$!
mongosh --quiet --port 27129 --eval "const SIDE='B'; $W" >/dev/null & WB=$!
wait $WA $WB; sleep 15
H1="$(lines $B/jf)+$(lines $B/jr)"; sleep 15; H2="$(lines $B/jf)+$(lines $B/jr)"
echo "journal lines forward+reverse, 15 s after the writes: $H1; 30 s after: $H2"
[ "$H1" != "$H2" ] && echo "hazard reproduced: the two pass the same documents back and forth" || echo "no loop seen this time (the guard is still required)"

echo "== 2. guards"
env $F LOCK_FILE=$LOCK node apply.mjs > $B/2-holder.log 2>&1 & PH=$!; sleep 3
env $R LOCK_FILE=$LOCK node apply.mjs > $B/2-guard1.log 2>&1; G1=$?
env $F TARGET_URI_FILE=$B/a.uri LOCK_FILE=$B/g2/l STATE_DIR=$B/g2 node apply.mjs > $B/2-guard2.log 2>&1; G2=$?
echo "guard 1 (the other direction holds the lock): exit $G1: $(tail -1 $B/2-guard1.log | cut -c27-)"
echo "guard 2 (source and target the same set): exit $G2: $(tail -1 $B/2-guard2.log | cut -c27-)"
[ $G1 -eq 4 ] && [ $G2 -eq 4 ] || VERDICT=FAIL
kill $P1 $P2 $P3 $P4 $PH; wait 2>/dev/null; down

echo "== 3. cutover order: forward, dual-write window, forward drains and stops, reverse from T_switch"
up; START=$(iso '-2 seconds')
env $F START_AT=$START node record.mjs > $B/3-rec-f.log 2>&1 & RF=$!
env $F LOCK_FILE=$LOCK node apply.mjs > $B/3-app-f.log 2>&1 & AF=$!
sleep 3
mongosh --quiet --port 27128 --eval 'const d=db.getSiblingDB("bookstore"); for (let i=0;i<100;i++) d.pages.updateOne({_id:i},{$set:{t:"A-before"}}); for (let i=0;i<50;i++) d.pages.insertOne({_id:1000+i, t:"A-before-ins"}); d.pages.deleteMany({_id:{$gte:400,$lt:420}});' >/dev/null
sleep 5
TSWITCH=$(iso 'now'); sleep 1
# dual-write window: B takes the switched writers; A still takes the old deploy's writes, some on the same docs
mongosh --quiet --port 27129 --eval 'const d=db.getSiblingDB("bookstore"); for (let r=0;r<10;r++) { for (let i=100;i<120;i++) d.pages.updateOne({_id:i},{$set:{t:"B-window"+r}}); sleep(100); } for (let i=0;i<50;i++) d.pages.insertOne({_id:2000+i, t:"B-window-ins"}); d.pages.deleteMany({_id:{$gte:420,$lt:440}});' >/dev/null & WB=$!
mongosh --quiet --port 27128 --eval 'const d=db.getSiblingDB("bookstore"); for (let r=0;r<10;r++) { for (let i=200;i<220;i++) d.pages.updateOne({_id:i},{$set:{t:"A-late"+r}}); sleep(100); }' >/dev/null & WA=$!
wait $WA; sleep 8   # A's writers have stopped; the forward drains
kill $RF $AF; wait $RF $AF 2>/dev/null
env $R START_AT=$TSWITCH node record.mjs > $B/3-rec-r.log 2>&1 & RR=$!
env $R LOCK_FILE=$LOCK node apply.mjs > $B/3-app-r.log 2>&1 & AR=$!
wait $WB
mongosh --quiet --port 27129 --eval 'const d=db.getSiblingDB("bookstore"); for (let i=300;i<350;i++) d.pages.replaceOne({_id:i},{t:"B-after"}); for (let i=0;i<50;i++) d.pages.insertOne({_id:3000+i, t:"B-after-ins"}); d.pages.deleteMany({_id:{$gte:440,$lt:460}});' >/dev/null
sleep 10; C1="$(lines $B/jf)+$(lines $B/jr)"; sleep 15; C2="$(lines $B/jf)+$(lines $B/jr)"
kill $RR $AR; wait $RR $AR 2>/dev/null
echo "journal lines forward+reverse, 10 s after the last write: $C1; 25 s after: $C2"
CHECKS='{ "A-before (on A, 100)": {t:"A-before"}, "A-late (A in the window, 20)": {t:"A-late9"}, "B-window (B in the window, 20)": {t:"B-window9"}, "B-window inserts (50)": {t:"B-window-ins"}, "B-after (100)": {t:{$in:["B-after","B-after-ins"]}}, "deleted 400-460 (0)": {_id:{$gte:400,$lt:460}} }'
OUT=$(mongosh --quiet --nodb --eval "const CHECKS=$CHECKS;" --eval '
const a = new Mongo("127.0.0.1:27128").getDB("bookstore"), b = new Mongo("127.0.0.1:27129").getDB("bookstore");
const x = JSON.stringify(a.pages.find().sort({_id:1}).toArray()), y = JSON.stringify(b.pages.find().sort({_id:1}).toArray());
print(x === y ? "SIDES EQUAL " + a.pages.countDocuments() : "SIDES DIFFER A=" + a.pages.countDocuments() + " B=" + b.pages.countDocuments());
for (const [k, q] of Object.entries(CHECKS)) print("  " + k + ": A " + a.pages.countDocuments(q) + ", B " + b.pages.countDocuments(q));')
echo "$OUT"
echo "$OUT" | grep -q '^SIDES EQUAL' || VERDICT=FAIL
[ "$C1" = "$C2" ] || { echo "journals still growing: a loop"; VERDICT=FAIL; }
echo "$OUT" | grep -qE 'A-before .*: A 100, B 100' && echo "$OUT" | grep -qE 'A-late .*: A 20, B 20' && echo "$OUT" | grep -qE 'B-window \(.*: A 20, B 20' \
  && echo "$OUT" | grep -qE 'B-window inserts .*: A 50, B 50' && echo "$OUT" | grep -qE 'B-after .*: A 100, B 100' && echo "$OUT" | grep -qE 'deleted .*: A 0, B 0' || { echo "a write did not reach the other side"; VERDICT=FAIL; }
grep -hiE '"level":"stop"|Error' $B/3-app-*.log | head -3
down
echo "LOOP TEST $VERDICT"; [ $VERDICT = PASS ]
