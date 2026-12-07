#!/usr/bin/env node
/**
 * #785: read-only dump of translation_catalogs (Index Translationum, LoC/OL/Hathi Latin rows, series lists) for
 * match_local.py. Rows a model wrote from web search are left out, since this instrument must not rest on web search
 * or model knowledge: claude_subagent_verify, validated_additions, extended_post-2009_(api/web_search).
 *
 * PRIOR ART: scripts/translation-layer/03-* reads the same collection inside its Latin cluster scorer; it writes no
 * standalone dump. Read only: find() with a projection, no writes.
 *
 * Usage: node --env-file=/root/sourcelibrary/.env.production.local dump_tc.mjs <out.jsonl.gz>
 */
import { MongoClient } from 'mongodb';
import fs from 'node:fs';
import zlib from 'node:zlib';

const EXCLUDE = ['claude_subagent_verify', 'validated_additions', 'extended_post-2009_(api/web_search)'];
const c = new MongoClient(process.env.MONGODB_URI);
await c.connect();
const gz = zlib.createGzip(); gz.pipe(fs.createWriteStream(process.argv[2]));
let n = 0;
const cur = c.db('bookstore').collection('translation_catalogs').find({ source: { $nin: EXCLUDE } }, {
  projection: { source: 1, author: 1, author_normalized: 1, canonical_author: 1, canonical_author_normalized: 1, english_title: 1, original_title: 1,
    original_title_normalized: 1, canonical_work: 1, canonical_work_normalized: 1, translator: 1, publisher: 1, pub_year: 1, pub_year_int: 1, source_language: 1 } }).batchSize(1000);
for await (const r of cur) { gz.write(JSON.stringify({ ...r, _id: String(r._id) }) + '\n'); n++; }
gz.end();
await c.close();
console.log('rows', n, 'excluded sources', EXCLUDE.join(', '));
