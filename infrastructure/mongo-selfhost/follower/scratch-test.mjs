#!/usr/bin/env node
// Load and compare for a follower test on a SCRATCH database (#346 stage 2: the reverse follower, our set ->
// Atlas, tested on `sl_revtest` on both sides before it is trusted with `bookstore`).
//
// PRIOR ART: follower/sync-tools.mjs verify — compares bookstore on Atlas with the local set, sampled and
// hard-wired to those two; this writes the load and compares a small scratch database whole, either way round.
//
//   node scratch-test.mjs write   <uri-file> <db> --rate 20 --minutes 90 [--size 2000] [--ids 20000]
//   node scratch-test.mjs compare <uri-file-a> <uri-file-b> <db>
//
// write: inserts, updates, replaces and deletes on <db>.pages and <db>.notes at about --rate operations a second,
// keeping at most --ids documents per collection; creates one index at the start (DDL carried too). Prints a
// summary line a minute and a final count of each operation.
// compare: every document of every collection on both sides, by a hash of its canonical EJSON; prints the
// differing ids (at most 20) and exits 1 when anything differs. Read-only.
import { MongoClient, BSON } from 'mongodb';
import fs from 'node:fs';
import crypto from 'node:crypto';

const { EJSON } = BSON;
const [cmd, ...rest] = process.argv.slice(2);
const flag = (name, dflt) => { const i = rest.indexOf(`--${name}`); return i >= 0 ? Number(rest[i + 1]) : dflt; };
const client = (f) => new MongoClient(fs.readFileSync(f, 'utf8').trim(), { appName: 'sl-scratch-test', compressors: ['zlib'] });
const log = (...a) => console.log(`[${new Date().toISOString()}]`, ...a);

if (cmd === 'write') {
  const [uriFile, dbName] = rest;
  if (!dbName || dbName === 'bookstore') throw new Error('write needs a scratch database name, never bookstore');
  const rate = flag('rate', 20), minutes = flag('minutes', 90), size = flag('size', 2000), maxIds = flag('ids', 20000);
  const c = client(uriFile); await c.connect();
  const db = c.db(dbName);
  await db.collection('pages').createIndex({ k: 1 }, { name: 'k_1' });
  const pools = {};
  for (const name of ['pages', 'notes']) pools[name] = (await db.collection(name).find({}, { projection: { _id: 1 } }).toArray()).map((d) => d._id);
  const counts = { insert: 0, update: 0, replace: 0, delete: 0 };
  const body = () => crypto.randomBytes(Math.ceil(size / 2)).toString('hex').slice(0, size);
  const end = Date.now() + minutes * 60_000;
  let stopping = false; process.on('SIGTERM', () => { stopping = true; }); process.on('SIGINT', () => { stopping = true; });
  let lastLog = Date.now(), n = 0;
  while (!stopping && Date.now() < end) {
    const t0 = Date.now();
    const name = Math.random() < 0.8 ? 'pages' : 'notes';
    const pool = pools[name]; const coll = db.collection(name);
    const r = Math.random();
    const pick = () => pool[Math.floor(Math.random() * pool.length)];
    if (pool.length < 50 || (r < 0.40 && pool.length < maxIds)) {
      const _id = new BSON.ObjectId();
      await coll.insertOne({ _id, k: n, at: new Date(), text: body(), tags: ['a', 'b'] }); pool.push(_id); counts.insert++;
    } else if (r < 0.75) {
      await coll.updateOne({ _id: pick() }, { $set: { at: new Date(), k: n }, $inc: { v: 1 } }); counts.update++;
    } else if (r < 0.85) {
      await coll.replaceOne({ _id: pick() }, { k: n, at: new Date(), text: body(), replaced: true }); counts.replace++;
    } else {
      const i = Math.floor(Math.random() * pool.length); const _id = pool[i];
      pool[i] = pool[pool.length - 1]; pool.pop();
      await coll.deleteOne({ _id }); counts.delete++;
    }
    n++;
    if (Date.now() - lastLog > 60_000) { log('ops', n, JSON.stringify(counts), 'docs', pools.pages.length, pools.notes.length); lastLog = Date.now(); }
    const wait = 1000 / rate - (Date.now() - t0);
    if (wait > 0) await new Promise((res) => setTimeout(res, wait));
  }
  log('done', n, JSON.stringify(counts), 'docs', pools.pages.length, pools.notes.length);
  await c.close();
} else if (cmd === 'compare') {
  const [fa, fb, dbName] = rest;
  const [a, b] = [client(fa), client(fb)]; await a.connect(); await b.connect();
  const hashes = async (c, coll) => {
    const m = new Map();
    for await (const d of c.db(dbName).collection(coll).find({}, { readPreference: 'primary' })) m.set(EJSON.stringify(d._id), crypto.createHash('sha1').update(EJSON.stringify(d, { relaxed: false })).digest('hex'));
    return m;
  };
  const names = async (c) => (await c.db(dbName).listCollections({}, { nameOnly: true }).toArray()).map((x) => x.name).filter((x) => !x.startsWith('system.')).sort();
  const [na, nb] = [await names(a), await names(b)];
  let bad = JSON.stringify(na) !== JSON.stringify(nb);
  if (bad) log('collections differ', JSON.stringify(na), JSON.stringify(nb));
  for (const coll of na) {
    const [ha, hb] = [await hashes(a, coll), await hashes(b, coll)];
    const diff = [];
    for (const [id, h] of ha) if (hb.get(id) !== h) diff.push(id);
    for (const id of hb.keys()) if (!ha.has(id)) diff.push(id);
    const ia = (await a.db(dbName).collection(coll).indexes()).map((x) => x.name).sort().join(',');
    const ib = (await b.db(dbName).collection(coll).indexes()).map((x) => x.name).sort().join(',');
    log(coll, 'docs', ha.size, hb.size, 'differ', diff.length, diff.slice(0, 20).join(' '), 'indexes', ia === ib ? 'equal' : `${ia} | ${ib}`);
    if (diff.length || ia !== ib) bad = true;
  }
  log(bad ? 'COMPARE DIFFER' : 'COMPARE EQUAL');
  await a.close(); await b.close();
  process.exit(bad ? 1 : 0);
} else {
  console.error('usage: scratch-test.mjs write <uri-file> <db> [--rate N --minutes N --size N --ids N] | compare <uri-file-a> <uri-file-b> <db>');
  process.exit(64);
}
