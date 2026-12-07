#!/usr/bin/env node
/**
 * The search index definitions, kept in the repo (v3 #833 item 6).
 *
 * Why: the four search indexes (books, pages, gallery images, entities) run on mongot on our own
 * servers since #346. Their definitions lived in two places only: a file on one database box, and a
 * copy beside each nightly dump. A change was made by hand on the box, with no record of what the
 * definition was before. `definitions.json` beside this script is now the reviewed copy, and this
 * script says whether the live set still matches it.
 *
 *   node --env-file=.env.production.local infrastructure/mongo-selfhost/search/search-indexes.mjs
 *       compare the live definitions with definitions.json
 *       exit 0 = same · 3 = different (prints which index, and which side has what) · 1 = could not read
 *   ... search-indexes.mjs --print
 *       print the live definitions in the file's format (to refresh the file after a deliberate change)
 *
 * Read-only: it runs $listSearchIndexes and nothing else. It does NOT create or change an index.
 * To change one: edit definitions.json in a PR, and after it merges run on the primary
 *   db.getSiblingDB("bookstore").<collection>.updateSearchIndex("<name>", <definition>)
 * (a rebuild; `pages_search` takes about 40 minutes and the `search-not-ready` alarm fires meanwhile),
 * then run this check. After a restore, `createSearchIndex` each one from the file (README, Search).
 *
 * PRIOR ART: backup/fallback-dump.sh saves `$listSearchIndexes` → `latestDefinition` beside each dump
 * (a copy of whatever is live, never compared with anything); alarms/check.sh asks only whether each
 * index is READY. scripts/maintenance/ensure-indexes.mjs holds the ordinary indexes, not search ones.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MongoClient } from 'mongodb';

const FILE = join(dirname(fileURLToPath(import.meta.url)), 'definitions.json');
const PRINT = process.argv.includes('--print');
const DB = process.env.DB_NAME || 'bookstore';

/** Same JSON whatever order the server returns keys in. */
const canon = (v) => Array.isArray(v) ? v.map(canon)
  : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, canon(v[k])])) : v;

const uri = process.env.MONGODB_URI || process.env.MONGODB_URL;
if (!uri) { console.error('Missing MONGODB_URI.'); process.exit(1); }
const want = PRINT ? null : JSON.parse(readFileSync(FILE, 'utf8'));
const client = new MongoClient(uri, { serverSelectionTimeoutMS: 15000, appName: 'search-index-check' });
try {
  await client.connect();
  const db = client.db(DB);
  // --print walks every collection (a new index on a fifth collection must not be missed);
  // the check reads the collections the file names, plus every other one, for an index the file lacks.
  const names = (await db.listCollections({ type: 'collection' }, { nameOnly: true }).toArray()).map((c) => c.name).sort();
  const live = [];
  for (const collection of names) {
    let rows;
    try { rows = await db.collection(collection).aggregate([{ $listSearchIndexes: {} }], { maxTimeMS: 20000 }).toArray(); }
    catch (e) { if (want?.indexes.some((i) => i.collection === collection)) throw e; continue; }
    for (const r of rows) live.push({ collection, name: r.name, type: r.type || 'search', definition: canon(r.latestDefinition) });
  }
  live.sort((a, b) => (a.collection + a.name).localeCompare(b.collection + b.name));
  if (PRINT) {
    console.log(JSON.stringify({ database: DB, read_at: new Date().toISOString().slice(0, 10), indexes: live }, null, 2));
    process.exit(0);
  }
  const key = (i) => `${i.collection}.${i.name}`;
  const L = new Map(live.map((i) => [key(i), i])), W = new Map(want.indexes.map((i) => [key(i), i]));
  const diffs = [];
  for (const [k, w] of W) {
    const l = L.get(k);
    if (!l) diffs.push(`${k}: in definitions.json, not on the live set`);
    else if (JSON.stringify(canon(w.definition)) !== JSON.stringify(l.definition) || (w.type || 'search') !== l.type) diffs.push(`${k}: the live definition differs from definitions.json`);
  }
  for (const k of L.keys()) if (!W.has(k)) diffs.push(`${k}: on the live set, not in definitions.json`);
  if (diffs.length) { console.log(`SEARCH INDEXES DIFFER (${diffs.length}):\n  ${diffs.join('\n  ')}\nSee what is live with --print.`); process.exit(3); }
  console.log(`search indexes match definitions.json: ${[...W.keys()].join(', ')}`);
} catch (e) {
  console.error(`could not read the search indexes: ${e.codeName || e.message}`);
  process.exit(1);
} finally { await client.close().catch(() => {}); }
