#!/usr/bin/env node
/**
 * PRIOR ART: scripts/import/ia-manifest-direct.mjs imports Archive items as NEW books and refuses any
 * id already held, so it cannot repair a record whose first import kept too few pages. This script
 * reuses its page shape (makePageDoc, the same archive.org page URLs) and its IIIF page count, and
 * writes into the EXISTING record instead, which keeps the book's id, shortlinks and work links.
 * scripts/maintenance/requeue-untranslated-complete.mjs moves status for books past a phase; here the
 * page set itself was short.
 *
 * ia-fill-truncated — fill the missing pages of truncated Internet Archive imports (v2#4442, #1216).
 *
 * Per book in the manifest ({ BOOKS: [{ id: <ia identifier>, book_id }] , sweep, issue }):
 *   1. count the item's leaves (IIIF manifest, else scandata.xml; boundary checked by image bytes, below);
 *   2. refuse unless the record has exactly as many page rows as pages_count, numbered 1..k, and
 *      row 1 is leaf n0 of the same item (so pages k+1..N line up with leaves k..N-1);
 *   3. write a sweep_log row with the prior values of every field it changes (undo source);
 *   4. insert pages k+1..N;
 *   5. clear the fields derived from the short page set (derived-metadata-lane.md) and the
 *      book_indexes rows, recount the page counters (recountBook), and put pipeline_auto back to Phase 0's `queued` object,
 *      so OCR, translation and enrichment run again on the router's lanes.
 * Visibility is not touched: a hidden book stays hidden until QA.
 *
 *   set -a; source .env.production.local; set +a
 *   node scripts/import/ia-fill-truncated.mjs --manifest scripts/import/manifests/<x>.json          # dry run
 *   node scripts/import/ia-fill-truncated.mjs --manifest <x>.json --commit [--only <ia id>]
 */
import { MongoClient, ObjectId } from 'mongodb';
import fs from 'fs';
import { makePageDoc } from '../lib/book-docs.mjs';
import { recordSweepAction } from '../lib/sweep-log.mjs';
import { recountBook } from '../lib/page-counts.mjs';

const argAfter = (f) => { const i = process.argv.indexOf(f); return i > 0 ? process.argv[i + 1] : null; };
const COMMIT = process.argv.includes('--commit');
const ONLY = argAfter('--only');
const MANIFEST = argAfter('--manifest');
if (!MANIFEST) { console.error('Required: --manifest <path>'); process.exit(1); }
if (!process.env.MONGODB_URI) { console.error('MONGODB_URI missing: source .env.production.local'); process.exit(1); }
const manifest = JSON.parse(fs.readFileSync(MANIFEST, 'utf8'));
const SWEEP = manifest.sweep;
if (!SWEEP || !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(SWEEP)) { console.error('manifest.sweep (kebab-case) is required'); process.exit(1); }

// Fields derived from page text or from the short page set; their phases re-derive them.
const DERIVED = ['summary', 'reading_summary', 'summary_candidate', 'chapters', 'index', 'ai_metadata',
  'quality_score', 'quality_assessment', 'metadata_quality', 'scan_quality', 'is_fully_translated',
  'over_90_translated', 'cover_page', 'cover_selected_at'];

const UA = 'SourceLibrary acquisition (contact: derek@sourcelibrary.org)';
const get = (url, ms = 90000) => fetch(url, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(ms) });

// Measured 2026-11-27 on the Loeb PDF uploads (#1216): their IIIF manifest lists ONE canvas while the
// item has hundreds of leaves (the cause of the truncated imports), and /page/nN answers 200 for any N,
// falling back to leaf 0's image past the end. So: IIIF first; when it reports <= 1, count the pages
// scandata.xml includes in the access formats; and in both cases confirm the boundary by image bytes:
// leaf n(N-1) must differ from n0 and leaf n(N) must equal it.
async function iiifCount(ia) {
  try {
    const r = await get(`https://iiif.archive.org/iiif/${ia}/manifest.json`);
    if (!r.ok) return 0;
    const m = await r.json();
    if (Array.isArray(m.items)) return m.items.length;
    return m.sequences?.[0]?.canvases?.length || 0;
  } catch { return 0; }
}
async function scandataCount(ia) {
  const r = await get(`https://archive.org/metadata/${ia}/files`);
  if (!r.ok) return 0;
  const f = (await r.json()).result?.find(x => x.format === 'Scandata');
  if (!f) return 0;
  const s = await (await get(`https://archive.org/download/${ia}/${encodeURIComponent(f.name)}`)).text();
  const pages = s.match(/<page [^>]*>[\s\S]*?<\/page>/g) || [];
  return pages.filter(p => !/<addToAccessFormats>\s*false/.test(p)).length;
}
const leafBytes = async (ia, i) => Buffer.from(await (await get(`https://archive.org/download/${ia}/page/n${i}/full/pct:5/0/default.jpg`)).arrayBuffer());
async function leafCount(ia) {
  let n = await iiifCount(ia), src = 'iiif';
  if (n <= 1) { n = await scandataCount(ia); src = 'scandata'; }
  if (n <= 1) return { n, src };
  const [first, last, past] = await Promise.all([leafBytes(ia, 0), leafBytes(ia, n - 1), leafBytes(ia, n)]);
  if (first.equals(last) || !first.equals(past)) return { n: 0, src: `${src}: boundary check failed at n${n}` };
  return { n, src };
}

const client = new MongoClient(process.env.MONGODB_URI, { maxPoolSize: 3 });
await client.connect();
const db = client.db('bookstore');
let filled = 0, refused = 0, pagesAdded = 0;

for (const row of manifest.BOOKS.filter(b => !ONLY || b.id === ONLY)) {
  const ia = row.id;
  const book = await db.collection('books').findOne({ id: row.book_id });
  if (!book) { console.log(`REFUSE ${ia}: book ${row.book_id} not found`); refused++; continue; }
  if (book.ia_identifier !== ia) { console.log(`REFUSE ${ia}: book carries ia_identifier ${book.ia_identifier}`); refused++; continue; }
  const pages = await db.collection('pages').find({ book_id: book.id }, { projection: { page_number: 1, photo: 1 } }).sort({ page_number: 1 }).toArray();
  const k = pages.length;
  if (k === 0 || k !== book.pages_count || pages.some((p, i) => p.page_number !== i + 1)) {
    console.log(`REFUSE ${ia}: ${k} page rows, pages_count ${book.pages_count}, not numbered 1..k`); refused++; continue;
  }
  if (!new RegExp(`^https://archive\\.org/download/${ia}/page/n0/`).test(pages[0].photo || '')) {
    console.log(`REFUSE ${ia}: row 1 is not leaf n0 of this item (${pages[0].photo})`); refused++; continue;
  }
  const { n, src } = await leafCount(ia);
  if (n <= k) { console.log(`REFUSE ${ia}: leaf count ${n} (${src}), nothing to add over ${k}`); refused++; continue; }

  console.log(`${COMMIT ? 'FILL ' : 'DRY  '} ${book.id} ${ia.slice(0, 48).padEnd(48)} ${k} -> ${n} pages (${src})  "${String(book.title).slice(0, 50)}"`);
  if (!COMMIT) { filled++; pagesAdded += n - k; continue; }

  const prior = Object.fromEntries([...DERIVED, 'pages_count', 'pipeline_auto'].filter(f => f in book).map(f => [f, book[f]]));
  const idxRows = await db.collection('book_indexes').find({ book_id: book.id }).toArray();
  await recordSweepAction(db, { sweep: SWEEP, book_id: book.id, action: 'fill-truncated-pages',
    detail: { ia, issue: manifest.issue ?? null, pages_before: k, pages_after: n, prior, book_indexes: idxRows } });

  const now = new Date();
  const photo = i => `https://archive.org/download/${ia}/page/n${i}/full/full/0/default.jpg`;
  const thumb = i => `https://archive.org/download/${ia}/page/n${i}/full/pct:15/0/default.jpg`;
  const docs = [];
  for (let i = k; i < n; i++) {
    const pid = new ObjectId();
    docs.push(makePageDoc({ _id: pid, id: pid.toHexString(), book_id: book.id, page_number: i + 1,
      photo: photo(i), thumbnail: thumb(i), photo_original: photo(i), created_at: now, updated_at: now }));
  }
  for (let s = 0; s < docs.length; s += 500) await db.collection('pages').insertMany(docs.slice(s, s + 500), { ordered: false });
  if (idxRows.length) await db.collection('book_indexes').deleteMany({ book_id: book.id });

  const unset = Object.fromEntries(DERIVED.map(f => [f, '']));
  await db.collection('books').updateOne({ id: book.id }, {
    $set: { page_count_source: src, updated_at: now,
      pipeline_auto: { status: 'queued', source: SWEEP, queued_at: now, last_updated: now, retry_count: 0,
        likely_first_translation: !/^(english|eng|en)$/i.test(book.language || '') } },
    $unset: unset,
  });
  // The page counters (pages_count and its siblings) have one writer (#5325).
  await recountBook(db, book.id, { reason: `ia-fill-truncated:${SWEEP}` });
  const written = await db.collection('pages').countDocuments({ book_id: book.id });
  const back = await db.collection('books').findOne({ id: book.id }, { projection: { pages_count: 1, 'pipeline_auto.status': 1, visible: 1 } });
  const ok = written === n && back.pages_count === n && back.pipeline_auto?.status === 'queued';
  console.log(`  ${ok ? 'OK' : 'MISMATCH'}: ${written} page rows, pages_count ${back.pages_count}, status ${back.pipeline_auto?.status}, visible ${back.visible}`);
  if (ok) { filled++; pagesAdded += n - k; } else refused++;
}
console.log(`${COMMIT ? '' : '[DRY RUN] '}filled ${filled}, refused ${refused}, pages added ${pagesAdded}`);
await client.close();
process.exit(refused ? 1 : 0);
