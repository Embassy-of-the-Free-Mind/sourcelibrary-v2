#!/usr/bin/env node
/**
 * build-highlight-page-list.mjs — the single pages crawlers may read (#1158): one committed file,
 * src/generated/highlight-pages.json, built from `book_highlights`.
 *
 * PRIOR ART: scripts/maintenance/build-book-highlights.mjs writes the `book_highlights` store this reads;
 * it measures evidence and writes Mongo, and has no output the proxy can load. scripts/seo/flag-indexable-pages.mjs
 * Arm 5 applies the same filter to set `seo_indexable` (which also makes a page free to read signed out); this
 * script writes no field and changes no access. Reading the store per request (the page layout's old
 * isEvidencedHighlightPage) is what the proxy may not do (#1116 review, #1158 constraints).
 *
 * WHY A FILE. Derek's rule (#1109, #1158, confirmed on #1681 decision 1): crawlers get a book's front page and
 * its highlight pages, nothing else (Googlebot and bingbot included since 2026-12-03:
 * SEARCH_ENGINES_KEPT_ON_PAGES in src/lib/single-page-crawlers.ts is empty). The proxy decides per request with no database read, so the list has to
 * ship with the build. robots.txt, the sitemap, the proxy and the page's canonical all read this one file, so
 * they cannot disagree (.claude/docs/invariants/crawler-access-gate.md). A page enters the list when the store
 * gains it AND this script runs AND the PR merges AND a release ships: re-run it after build-book-highlights.mjs.
 *
 * WHAT COUNTS. Same rule as usableEvidence() in src/lib/book-highlights.ts (a known evidence type; a Wikiquote
 * match only once seen on the image by a person; a model pick never), and the page must be one a crawler can be
 * sent to on the main host: book visible with pages, not held (pipeline_auto.hold), not BPH's (its /book URLs
 * 308 to bph.sourcelibrary.org), page exists in that book, not marked unreadable, not a hidden repeat capture.
 *
 * Read-only on Mongo. Writes only the JSON file (or prints a summary with --dry-run).
 *
 *   node --env-file=.env.production.local scripts/seo/build-highlight-page-list.mjs [--dry-run] [--out path]
 */
import { writeFileSync } from 'node:fs';
import { MongoClient } from 'mongodb';
// Mirror of usableEvidence() in src/lib/book-highlights.ts (tests/unit/highlight-pages.test.ts pins the pair).
import { usable } from './highlight-evidence.mjs';

const args = process.argv.slice(2);
const DRY = args.includes('--dry-run');
const outIdx = args.indexOf('--out');
const OUT = outIdx >= 0 ? args[outIdx + 1] : 'src/generated/highlight-pages.json';

const uri = process.env.MONGODB_URI;
if (!uri) { console.error('MONGODB_URI is not set (run with --env-file=.env.production.local)'); process.exit(1); }
const client = new MongoClient(uri);
await client.connect();
const db = client.db(process.env.MONGODB_DB || 'bookstore');

const bph = await db.collection('tenants').findOne({ slug: 'bph', status: { $ne: 'deleted' } }, { projection: { id: 1 } });
if (!bph?.id) { console.error('BPH tenant not found: refusing to build a list that may hold redirecting URLs'); process.exit(1); }

const counts = { docs: 0, noEvidence: 0, book: 0, page: 0, kept: 0, notFlagged: 0 };
const why = { hidden: 0, empty: 0, held: 0, bph: 0, noSlug: 0, missingBook: 0 };
const bookCache = new Map();
async function bookFor(id) {
  if (bookCache.has(id)) return bookCache.get(id);
  const b = await db.collection('books').findOne({ id },
    { projection: { _id: 0, slug: 1, visible: 1, pages_count: 1, tenantId: 1, 'pipeline_auto.hold': 1 } });
  let slug = null;
  if (!b) why.missingBook++;
  else if (b.visible !== true) why.hidden++;
  else if (!(b.pages_count > 0)) why.empty++;
  else if (b.pipeline_auto?.hold) why.held++;
  else if (b.tenantId === bph.id) why.bph++;
  else if (!b.slug) why.noSlug++;
  else slug = b.slug;
  bookCache.set(id, slug);
  return slug;
}

const pages = {};
const books = new Set();
for await (const h of db.collection('book_highlights').find({}, { projection: { _id: 0, book_id: 1, page_id: 1, evidence: 1 } }).batchSize(500)) {
  counts.docs++;
  if (!(h.evidence || []).some(usable)) { counts.noEvidence++; continue; }
  const slug = await bookFor(h.book_id);
  if (!slug) { counts.book++; continue; }
  const page = await db.collection('pages').findOne({ id: h.page_id, book_id: h.book_id },
    { projection: { _id: 0, id: 1, page_number: 1, repeat_of: 1, seo_indexable: 1, 'ocr.unreadable': 1 } });
  if (!page?.id || page.ocr?.unreadable === true || page.repeat_of != null) { counts.page++; continue; }
  if (!/^[A-Za-z0-9_-]+$/.test(page.id)) { counts.page++; continue; }
  // Not seo_indexable: free to read signed out only if inside the free sample (src/lib/free-preview.ts). Reported,
  // not filtered: a crawler that reaches a gated page sees what a signed-out reader sees.
  if (page.seo_indexable !== true) counts.notFlagged++;
  pages[page.id] = slug;
  books.add(h.book_id);
  counts.kept++;
}
await client.close();

// [page id, slug] pairs, one per line, not an id -> slug object: a slug with "author" or "key" in it
// followed by `": "<hex id>` reads as an API key to gitleaks' generic-api-key rule (PR #1708).
const sorted = Object.keys(pages).sort().map((k) => [k, pages[k]]);
const out = {
  _comment: 'Generated by scripts/seo/build-highlight-page-list.mjs from book_highlights (#1158). Do not edit by hand. Each entry: [page id, book slug].',
  generated_at: new Date().toISOString().slice(0, 10),
  count: sorted.length,
  books: books.size,
  pages: sorted,
};
console.log(JSON.stringify({ ...counts, ...why, books: books.size }, null, 1));
if (DRY) { console.log('dry run: nothing written'); }
else {
  const head = JSON.stringify({ ...out, pages: [] }, null, 1).replace(/"pages": \[\]\n\}$/, '"pages": [\n');
  writeFileSync(OUT, head + sorted.map((e) => `  ${JSON.stringify(e)}`).join(',\n') + '\n ]\n}\n'); console.log(`wrote ${out.count} pages in ${out.books} books to ${OUT}`); }
