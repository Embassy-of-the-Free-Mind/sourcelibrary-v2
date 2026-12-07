#!/usr/bin/env node
// #1030 input: a read-only projection of every book with pages (identity, language, status) for
// matching against typed-edition catalogues. Writes one gzipped JSONL to the job scratch.
// PRIOR ART: scripts/eval/typed-refs-6012/export-books.mjs — same projection idea, but it drops
// `pipeline_auto` (held), `hidden_reason` and the manuscript fallback this survey reports by; this
// one adds them and computes `ms` (print / manuscript) with routeBook() from the Syriac lane, the
// rule quality-covariates.mjs uses when a book has no page tags (#5623).
//   node --env-file=/root/sourcelibrary/.env.production.local scripts/eval/typed-editions/export-books.mjs --out=$JOB_SCRATCH/books.jsonl.gz
import fs from 'node:fs';
import zlib from 'node:zlib';
import { MongoClient } from 'mongodb';
import { routeBook, editionYear } from '../../lib/syriac-kraken-lane.mjs';

const argOf = (n, d) => { const a = process.argv.find((x) => x.startsWith(`--${n}=`)); return a ? a.slice(n.length + 3) : d; };
const OUT = argOf('out', `${process.env.JOB_SCRATCH || '/tmp'}/books.jsonl.gz`);

const c = new MongoClient(process.env.MONGODB_URI); await c.connect();
const SKIP_BOOKS = process.argv.includes("--authors-only");
const cur = SKIP_BOOKS ? [] : c.db('bookstore').collection('books').find(
  { pages_count: { $gt: 0 }, content_type: { $ne: 'artwork' } },
  { projection: {
    id: 1, title: 1, display_title: 1, author: 1, author_id: 1, published: 1, language: 1, original_language: 1,
    languages: 1, pages_count: 1, pages_ocr: 1, visible: 1, hidden_reason: 1, work_id: 1, edition_key: 1,
    ia_identifier: 1, ustc_id: 1, duplicate_of: 1, text_role: 1, 'pipeline_auto.status': 1,
    'image_source.provider': 1, 'image_source.identifier': 1, 'image_source.source_url': 1,
  } },
).batchSize(2000);

const gz = zlib.createGzip(); const out = fs.createWriteStream(SKIP_BOOKS ? '/dev/null' : OUT); gz.pipe(out);
let n = 0;
for await (const b of cur) {
  const r = routeBook(b, {});
  const row = {
    _id: String(b._id), id: b.id || String(b._id), title: b.display_title || b.title || '', title_raw: b.title || '',
    author: b.author || '', author_id: b.author_id || null, published: b.published ?? null, year: editionYear(b.published),
    language: b.language || null, original_language: b.original_language || null, languages: b.languages || null,
    pages_count: b.pages_count || 0, pages_ocr: b.pages_ocr || 0,
    visible: b.visible === true, hidden_reason: b.hidden_reason || null,
    held: b.pipeline_auto?.status === 'held', work_id: b.work_id || null, edition_key: b.edition_key || null,
    ia: b.ia_identifier || null, ustc_id: b.ustc_id || null, duplicate_of: b.duplicate_of || null, text_role: b.text_role || null,
    provider: b.image_source?.provider || null, source_id: b.image_source?.identifier || null,
    ms: r.route === 'manuscript' ? 'manuscript' : 'print', ms_why: r.why,
  };
  // live = the canonical filter (visible: true && pages_count > 0); held/hidden reported apart.
  row.live = row.visible && row.pages_count > 0;
  gz.write(JSON.stringify(row) + '\n'); n++;
}
gz.end(); await new Promise((res) => out.on("finish", res));
console.log('books', n, '->', OUT);

// The authors thesaurus: name forms and Wikidata ids, the match surface for `author_id` (author-identity.md).
const AOUT = OUT.replace(/books\.jsonl\.gz$/, 'authors.jsonl.gz');
const agz = zlib.createGzip(); const aout = fs.createWriteStream(AOUT); agz.pipe(aout); let na = 0;
for await (const a of c.db('bookstore').collection('authors').find({}, { projection: { name: 1, display_name: 1, variants: 1, wikidata_id: 1, viaf_id: 1, is_person: 1 } }).batchSize(1000)) {
  agz.write(JSON.stringify({ _id: String(a._id), name: a.display_name || a.name || '', variants: a.variants || [], wikidata_id: a.wikidata_id || null, viaf_id: a.viaf_id || null, is_person: a.is_person !== false }) + '\n'); na++;
}
agz.end(); await new Promise((res) => aout.on('finish', res));
console.log('authors', na, '->', AOUT);
await c.close();
