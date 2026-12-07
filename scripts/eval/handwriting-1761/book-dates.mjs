#!/usr/bin/env node
// PRIOR ART: scripts/eval/estimator/ocr/build-ocr-table.py reads a catalogue year per test page from the sealed benchmark
// registries, not from Mongo, and only for the Pareto chart pages; none of the #1761 experiments' library pages are
// covered by it. This is the read-only Mongo half of build.py (stdlib Python has no Mongo driver).
/**
 * Catalogue dates of the library books behind the tested handwritten pages (#1761). Read-only.
 *
 *   python3 scripts/eval/handwriting-1761/build.py pages
 *   node --env-file=<main>/.env.production.local scripts/eval/handwriting-1761/book-dates.mjs
 *   python3 scripts/eval/handwriting-1761/build.py table
 *
 * Reads pages.jsonl.gz beside this file, looks each book up by `id` OR `_id` (16,343 books have a re-minted _id,
 * book-deletion-and-identity.md), and writes book-dates.json: the stored date fields as they are, nothing derived.
 */
import { MongoClient, ObjectId } from 'mongodb';
import { readFileSync, writeFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ids = [...new Set(gunzipSync(readFileSync(join(HERE, 'pages.jsonl.gz'))).toString('utf8').trim().split('\n')
  .map((l) => JSON.parse(l)).filter((r) => r.source === 'library' && r.book_id).map((r) => String(r.book_id)))].sort();

const c = new MongoClient(process.env.MONGODB_URI);
await c.connect();
const books = c.db(process.env.MONGODB_DB || 'bookstore').collection('books');
const P = { _id: 1, id: 1, title: 1, language: 1, published: 1, year: 1, year_earliest: 1, year_latest: 1, year_source: 1, 'book_class.class': 1 };
const out = {};
for (let i = 0; i < ids.length; i += 500) {
  const chunk = ids.slice(i, i + 500);
  const oids = chunk.filter((x) => /^[0-9a-f]{24}$/.test(x)).map((x) => new ObjectId(x));
  const found = await books.find({ $or: [{ id: { $in: chunk } }, { _id: { $in: oids } }] }, { projection: P }).toArray();
  for (const b of found) {
    const rec = {
      title: b.title ?? null, language: b.language ?? null, published: b.published ?? null, year: b.year ?? null,
      year_earliest: b.year_earliest ?? null, year_latest: b.year_latest ?? null, year_source: b.year_source ?? null,
      book_class: b.book_class?.class ?? null,
    };
    for (const k of [b.id, String(b._id)]) if (k && chunk.includes(String(k))) out[String(k)] = rec;
  }
}
await c.close();
const missing = ids.filter((x) => !out[x]);
writeFileSync(join(HERE, 'book-dates.json'), JSON.stringify({ at: new Date().toISOString(), books: out, missing }, null, 1) + '\n');
console.log(`${ids.length} book ids; found ${Object.keys(out).length}; missing ${missing.length}`);
