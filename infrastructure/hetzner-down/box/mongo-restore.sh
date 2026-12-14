#!/bin/bash
# Step 3 of infrastructure/hetzner-down.md, on the rescue box, as root: restore MongoDB from the newest fallback
# dump into a single-member rs0 on 127.0.0.1:27017, replay the dump's oplog, and compare every collection's count
# and index names with the manifest recorded beside the dump. restore.sh starts it detached.
# Needs /etc/sl-mongo/s3.env (restore.sh writes it from the bundle's read-only key).
# Writes one line per step to /root/hetzner-down/timings.log, the comparison to mongo-check.json and its exit code
# to mongo.done (0 = restored, 0 mismatches). The admin password of the copy is NEW: /run/sl-mongo-rescue/admin.pw.
# PRIOR ART: mongo-selfhost/backup/restore-test.sh (METHOD=fallback) — the same pipeline, but it DROPS each
# collection after counting it, deletes the data on exit and pages an alarm topic. This keeps the data: it is the
# database the rescue site reads. Why archive-tee.py + oplog-replay.mjs and not `mongorestore --oplogReplay`: there.
set -uo pipefail
OUT=/root/hetzner-down; mkdir -p "$OUT"
stamp() { echo "$(date -u +%FT%TZ) $*" | tee -a "$OUT/timings.log"; }
HERE=/opt/sl-src/infrastructure/mongo-selfhost/backup
PORT=27017; DIR=/data/mongo; RUN=/run/sl-mongo-rescue
# left out of the restore: presence (heartbeats whose unique key cannot survive a fuzzy dump; rebuilt empty below)
# and mongot's own catalog, which mongodump never writes (restore-test.sh says why for both)
EPHEMERAL=bookstore.presence; NOT_DUMPED=__mdb_internal_search
done_() { echo "$1" > "$OUT/mongo.done"; stamp "mongo: exit $1"; exit "$1"; }
rm -f "$OUT/mongo.done"
[ -d "$DIR/db" ] && { stamp "mongo: $DIR/db exists: a restore already ran here (remove it to start again)"; done_ 9; }
set -a; . /etc/sl-mongo/s3.env; set +a
S3="aws --endpoint-url $S3_ENDPOINT s3"; S3API="aws --endpoint-url $S3_ENDPOINT s3api"
sl_mongosh() { mongosh --quiet "mongodb://127.0.0.1:$PORT/?directConnection=true" \
  --eval "db.getSiblingDB('admin').auth('admin', fs.readFileSync('$RUN/admin.pw','utf8').trim()); void 0" --eval "$1"; }
stamp "mongo: start"

# 1. the newest dump and its manifest: the first read of the bucket (a refused key stops here)
arch=$($S3 ls "s3://$S3_BUCKET/fallback/" | awk '{print $4}' | grep '\.archive\.gz$' | sort | tail -1)
[ -n "$arch" ] || { stamp "mongo: no dump listed in the bucket (key refused, or wrong bucket)"; done_ 10; }
name=${arch%.archive.gz}; mkey="manifests/fallback-$name.json"
mkdir -p "$RUN"; chown root:mongodb "$RUN"; chmod 750 "$RUN"   # mongod runs as mongodb and reads its config here
M="$RUN/manifest.json"
$S3 cp --only-show-errors "s3://$S3_BUCKET/$mkey" "$M" || { stamp "mongo: manifest $mkey is not in the bucket"; done_ 11; }
arch_b=$($S3API head-object --bucket "$S3_BUCKET" --key "fallback/$arch" --query ContentLength --output text)
stamp "mongo: newest dump $name, $(( arch_b / 1073741824 )) GB gzipped"

# 2. a single-member rs0 on loopback, with its own keyfile and a new admin password
mkdir -p "$DIR/db"; chown -R mongodb: "$DIR"; chmod 700 "$DIR"
(umask 077; openssl rand -base64 756 > "$RUN/keyfile"; openssl rand -hex 24 | tr -d '\n' > "$RUN/admin.pw")
chown mongodb: "$RUN/keyfile"; chmod 400 "$RUN/keyfile"
cat > "$RUN/mongod.conf" <<CONF
storage: { dbPath: $DIR/db, wiredTiger: { engineConfig: { cacheSizeGB: 20 }, collectionConfig: { blockCompressor: zstd } } }
systemLog: { destination: file, path: $DIR/mongod.log }
net: { port: $PORT, bindIp: 127.0.0.1 }
replication: { replSetName: rs0, oplogSizeMB: 2048 }
security: { authorization: enabled, keyFile: $RUN/keyfile }
processManagement: { fork: true, timeZoneInfo: /usr/share/zoneinfo }
setParameter: { ttlMonitorEnabled: false }
CONF
sudo -u mongodb mongod --config "$RUN/mongod.conf" >/dev/null || { stamp "mongo: mongod did not start: $(tail -c 300 "$DIR/mongod.log")"; done_ 12; }
mongosh --quiet "mongodb://127.0.0.1:$PORT/?directConnection=true" --eval "rs.initiate({_id:'rs0',members:[{_id:0,host:'127.0.0.1:$PORT'}]}); while(!db.hello().isWritablePrimary) sleep(500); db.getSiblingDB('admin').createUser({user:'admin',pwd:fs.readFileSync('$RUN/admin.pw','utf8').trim(),roles:['root']}); void 0" >/dev/null \
  || { stamp "mongo: replica set init failed"; done_ 13; }
# mongorestore signs in as __system (the keyfile): the archive carries production's users, left out below
(umask 077; printf 'uri: mongodb://__system:%s@127.0.0.1:%s/?authSource=local&directConnection=true\n' \
  "$(python3 -c "import sys,urllib.parse;print(urllib.parse.quote(''.join(open(sys.argv[1]).read().split()),safe=''))" "$RUN/keyfile")" "$PORT" > "$RUN/mongorestore.yaml")

# 3. one pass: download, gunzip, split off the oplog, restore. One stream and about one core: the slow step.
stamp "mongo: download + restore start"
$S3 cp --only-show-errors "s3://$S3_BUCKET/fallback/$arch" - | gunzip \
  | python3 "$HERE/archive-tee.py" "$RUN/archive-meta.json" "$DIR/oplog.bson" 2> "$OUT/mongo-tee.log" \
  | mongorestore --config "$RUN/mongorestore.yaml" --archive --drop --nsExclude 'admin.system.*' --nsExclude "$EPHEMERAL" --numParallelCollections=4 > "$OUT/mongorestore.log" 2>&1
st=("${PIPESTATUS[@]}")
[ "${st[*]}" = "0 0 0 0" ] || { stamp "mongo: restore FAILED (exit of s3, gunzip, tee, mongorestore: ${st[*]}): $(tail -c 200 "$OUT/mongo-tee.log") $(grep -v -i 'password\|uri' "$OUT/mongorestore.log" | tail -2 | tr '\n' ' ')"; done_ 14; }
stamp "mongo: restore done: $(grep -a -o '[0-9]* document(s) restored successfully. [0-9]* document(s) failed' "$OUT/mongorestore.log" | tail -1)"

# 4. the dump's own oplog, with initial-sync rules; then presence, empty, with its indexes
(umask 077; sed -n 's/^uri: //p' "$RUN/mongorestore.yaml" > "$RUN/replay.uri")
node "$HERE/oplog-replay.mjs" "$DIR/oplog.bson" "$RUN/replay.uri" "$EPHEMERAL" > "$OUT/mongo-replay.json" 2> "$OUT/mongo-replay.err" \
  || { stamp "mongo: oplog replay FAILED: $(tail -c 300 "$OUT/mongo-replay.err")"; done_ 15; }
stamp "mongo: oplog replay done: $(cat "$OUT/mongo-replay.json")"
META="$RUN/archive-meta.json" ONLY="$EPHEMERAL" EPHEMERAL="$EPHEMERAL" sl_mongosh "load('$HERE/build-indexes.js')" > "$OUT/mongo-indexes.log" 2>&1 \
  || { stamp "mongo: recreating $EPHEMERAL FAILED: $(tail -c 300 "$OUT/mongo-indexes.log")"; done_ 16; }

# 5. every collection against the manifest: count (within the manifest's own tolerance) and index names
sl_mongosh "const m=JSON.parse(fs.readFileSync('$M','utf8')); const skip=new Set('$EPHEMERAL'.split(',')); const skipdb=new Set('$NOT_DUMPED'.split(','));
  const bad=[], skipped=[]; let n=0, docs=0;
  for (const [d, cs] of Object.entries(m.dbs)) for (const [c, want] of Object.entries(cs)) { const ns=d+'.'+c;
    if (skip.has(ns) || skipdb.has(d)) { skipped.push(ns); continue; }
    n++;
    if (!db.getSiblingDB(d).getCollectionNames().includes(c)) { bad.push({ns, want: want.n, got: 'missing'}); continue; }
    const coll=db.getSiblingDB(d).getCollection(c); const got=coll.countDocuments({}); const idx=coll.getIndexes().map(x=>x.name).sort();
    const tol=(m.hot && m.hot[ns]) || 0;
    if (Math.abs(got - want.n) > tol) bad.push({ns, want: want.n, got, tol});
    if (JSON.stringify(idx) !== JSON.stringify(want.indexes)) bad.push({ns, indexes_want: want.indexes, indexes_got: idx});
    docs += got; }
  print(JSON.stringify({backup:'$name', checked:n, mismatches:bad, skipped, documents:docs}));" > "$OUT/mongo-check.json" 2> "$OUT/mongo-check.err" \
  || { stamp "mongo: the count check could not run: $(tail -c 300 "$OUT/mongo-check.err")"; done_ 17; }
nbad=$(python3 -c "import json;print(len(json.load(open('$OUT/mongo-check.json'))['mismatches']))")
stamp "mongo: checked against the manifest: $(python3 -c "import json;j=json.load(open('$OUT/mongo-check.json'));print(j['checked'],'collections,',len(j['mismatches']),'mismatches,',j['documents'],'documents; left out:',', '.join(j['skipped']))"); data $(du -sh "$DIR/db" | cut -f1)"
[ "$nbad" = 0 ] && done_ 0
done_ 18
