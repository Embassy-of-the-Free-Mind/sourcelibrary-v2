#!/usr/bin/env node
/**
 * SEO: flag demand-proven reader pages as indexable (issue #2688).
 *
 * Individual reader pages (`/book/<slug>/page/<pageId>`) are noindex by default
 * (see src/app/book/[id]/page/[pageId]/layout.tsx). This script opens up the
 * *demand-proven* subset: pages humans actually read, plus — optionally — the
 * uncontested first-translation long tail.
 *
 * It writes `seo_indexable: true` + `seo_url` onto qualifying `pages` docs.
 * The render gate (layout generateMetadata) and the sitemap both read those
 * fields. Fully reversible: `--clear` unsets the flag everywhere.
 *
 * Eligibility (a page must have substantial text AND one of):
 *   - pages.read_count >= MIN_READS — the *all-time* human read counter
 *     (incremented by /api/analytics/track on page_read; populated for
 *     anonymous main-site readers, not just editors — verified 99.9% coverage
 *     on the read-proven set). Unlike analytics_pageviews (90d TTL), this never
 *     ages out, so the indexable set is stable and needs no refresh cron.
 *   - (--include-ft) the book is is_first_translation + translated and the
 *     page itself is translated. This arm is ~1.4M pages — OFF by default;
 *     ramp it deliberately (--ft-language=Latin, --ft-cap=N per book).
 *   - (--include-quality) issue #3755: the ordinary case the demand arm can
 *     never reach (a page cannot accumulate reads while it is invisible to
 *     search). The first --quality-cap translated pages (default 25) of every
 *     visible, translated book with >= --min-ocr-pct OCR coverage (default
 *     95), where the translation is at least --min-translation-chars long
 *     (default 300 — excludes blank-leaf placeholders and fragments). The cap
 *     is the crawl-budget lever; raise it only on Search Console evidence.
 *
 * Every arm skips books on pipeline hold (`pipeline_auto.hold` — their text is
 * known to be misaligned) and any book id listed in --exclude-books=<file>
 * (one id per line; used for the private rights-screen list, which never
 * enters this repo). A page withheld by the stale-translation sweep has no
 * `translation.data`, so it cannot qualify through the translation arms.
 *
 * Usage:
 *   node scripts/seo/flag-indexable-pages.mjs --dry-run        # size only
 *   node scripts/seo/flag-indexable-pages.mjs                  # apply (read_count>=3)
 *   node scripts/seo/flag-indexable-pages.mjs --min-reads=5
 *   node scripts/seo/flag-indexable-pages.mjs --include-ft --ft-language=Latin
 *   node scripts/seo/flag-indexable-pages.mjs --include-quality --quality-cap=25 --exclude-books=<file> --no-reconcile
 *   node scripts/seo/flag-indexable-pages.mjs --clear          # revert
 *   node scripts/seo/flag-indexable-pages.mjs --cited-only     # only cited pages (Arm 4) and evidenced highlight pages (Arm 5); never unsets
 */
import { readFileSync } from 'node:fs';
import { MongoClient, ObjectId } from 'mongodb';
import { citedPageRefs } from '../lib/cited-pages.mjs';
import { purgeUrls } from '../lib/cloudflare-purge.mjs';

const args = process.argv.slice(2);
const has = (f) => args.includes(f);
const val = (f, d) => {
  const a = args.find((x) => x.startsWith(`${f}=`));
  return a ? a.split('=')[1] : d;
};

const DRY_RUN = has('--dry-run');
const CLEAR = has('--clear');
const MIN_READS = parseInt(val('--min-reads', '3'), 10);
const INCLUDE_FT = has('--include-ft');
const FT_LANGUAGE = val('--ft-language', null); // restrict FT arm to one language
const FT_CAP = parseInt(val('--ft-cap', '0'), 10); // 0 = no per-book cap
const INCLUDE_QUALITY = has('--include-quality');
const QUALITY_CAP = parseInt(val('--quality-cap', '25'), 10);
const MIN_OCR_PCT = parseFloat(val('--min-ocr-pct', '95'));
const MIN_TRANSLATION_CHARS = parseInt(val('--min-translation-chars', '300'), 10);
// Additive run: set flags, never unset. Use when the options that produced the
// currently-flagged set are not being reproduced in this run — reconcile would
// otherwise unflag every page an omitted arm had opened.
// Arm 4, cited pages, runs in EVERY mode so a full run's reconcile keeps them.
// --cited-only runs that arm alone and never unsets (articles-cited-pages.yml).
const CITED_ONLY = has('--cited-only');
const NO_RECONCILE = has('--no-reconcile') || CITED_ONLY;
const EXCLUDE_FILE = val('--exclude-books', null);
const excludedBooks = new Set(
  EXCLUDE_FILE
    ? readFileSync(EXCLUDE_FILE, 'utf8').split(/\s+/).map((x) => x.trim()).filter(Boolean)
    : []
);
if (EXCLUDE_FILE) console.log(`Excluding ${excludedBooks.size} book ids from ${EXCLUDE_FILE}`);

// A page needs real text to be worth indexing — never open blank/thin scans.
const MIN_OCR_CHARS = 120;
function hasSubstantialText(page) {
  const t = (page.translation?.data || '').trim();
  if (t.length > 0) return true;
  const o = (page.ocr?.data || '').trim();
  return o.length >= MIN_OCR_CHARS;
}

const uri = process.env.MONGODB_URI;
if (!uri) {
  console.error('MONGODB_URI not set — run with: set -a; source .env.production.local; set +a; node ...');
  process.exit(1);
}

const client = new MongoClient(uri);
await client.connect();
const db = client.db('bookstore');
const pages = db.collection('pages');
const books = db.collection('books');

// Partial index on the flag — without it, the reconcile `$nin` below and the
// sitemap's count/find on seo_indexable full-scan the millions-row pages
// collection. Compound on _id so the sitemap's `sort({_id:1})` paginated
// query is served by the index (a single-field {seo_indexable:1} index makes
// the planner full-scan in _id order to satisfy the sort → timeout → empty
// page chunks). Idempotent; only indexes the ~tens-of-thousands flagged docs.
await ensureIndex(
  { seo_indexable: 1, _id: 1 },
  { partialFilterExpression: { seo_indexable: true }, name: 'seo_indexable_id_partial' }
);
// Partial index on the read counter so Arm 1's candidate query doesn't
// full-scan the millions-row pages collection (an unindexed count/find here
// times out). Filter is constant at 3 (our default floor); --min-reads below 3
// falls back to a scan, which is fine for an occasional manual run.
if (!CLEAR) {
  await ensureIndex(
    { read_count: 1 },
    { partialFilterExpression: { read_count: { $gte: 3 } }, name: 'read_count_ge3_partial' }
  );
}

// createIndex, tolerating a user that may not create indexes. On the self-hosted set the CI
// user (`ci`) has no createIndex right, and MongoDB checks that right even when the index
// already exists (measured 2026-11-22: Unauthorized, v3 #346). The indexes were copied from
// Atlas with the data, so "not allowed to create" is fine as long as the index is there.
// If it is missing, fail: the queries below would scan millions of pages and time out.
async function ensureIndex(keys, options) {
  try {
    await pages.createIndex(keys, options);
  } catch (err) {
    if (err?.code !== 13) throw err; // 13 = Unauthorized
    let exists;
    try {
      exists = await pages.indexExists(options.name);
    } catch {
      throw err; // cannot list indexes either: report the original refusal
    }
    if (!exists) {
      throw new Error(
        `index ${options.name} is missing on pages and this user may not create it; an admin must create it once`
      );
    }
    console.log(`  index ${options.name}: present (this user may not create indexes; skipped)`);
  }
}

if (CLEAR) {
  const before = await pages.countDocuments({ seo_indexable: true });
  if (DRY_RUN) {
    console.log(`[dry-run] would clear seo_indexable on ${before} pages`);
  } else {
    const r = await pages.updateMany(
      { seo_indexable: true },
      { $unset: { seo_indexable: '', seo_url: '' } }
    );
    console.log(`cleared seo_indexable on ${r.modifiedCount} pages (was ${before})`);
  }
  await client.close();
  process.exit(0);
}

// --- Arm 1: demand (pages.read_count — all-time human reads) ---
// No analytics window: read_count accumulates for the life of the page, so the
// indexable set is stable. The candidate query below matches it directly.
console.log(`Arm 1 — readership: pages with all-time read_count >= ${MIN_READS}`);

// --- Arm 2 (optional): first-translation long tail ---
let ftBookIds = new Set();
if (INCLUDE_FT) {
  const ftMatch = { is_first_translation: true, pages_translated: { $gt: 0 }, visible: true };
  if (FT_LANGUAGE) ftMatch.language = FT_LANGUAGE;
  const ftBooks = await books.find(ftMatch, { projection: { id: 1 } }).toArray();
  ftBookIds = new Set(ftBooks.map((b) => b.id).filter(Boolean));
  console.log(`Arm 2 — first-translations${FT_LANGUAGE ? ` (${FT_LANGUAGE})` : ''}: ${ftBookIds.size} books`);
}

// Resolve book slugs (needed for seo_url) for every candidate book.
// Gather candidate book_ids: from read pages we don't know book_id yet, so we
// stream the pages and look up slugs as we go (cached).
const slugCache = new Map(); // book_id -> slug | null
async function slugFor(bookId) {
  if (slugCache.has(bookId)) return slugCache.get(bookId);
  const b = await books.findOne({ id: bookId }, { projection: { _id: 0, slug: 1, visible: 1, 'pipeline_auto.hold': 1 } });
  const eligible = b && b.visible !== false && !b.pipeline_auto?.hold && !excludedBooks.has(bookId);
  const slug = eligible ? (b.slug || null) : null;
  slugCache.set(bookId, slug);
  return slug;
}

// Build the qualifying set by streaming candidate pages.
// Candidates = pages with read_count >= MIN_READS, OR (FT) book_id in ftBookIds.
const orClauses = [{ read_count: { $gte: MIN_READS } }];
if (ftBookIds.size) orClauses.push({ book_id: { $in: [...ftBookIds] }, 'translation.data': { $exists: true, $ne: '' } });

const cursor = pages.find(
  { $or: orClauses, page_number: { $gte: 0 } },
  { projection: { _id: 0, id: 1, book_id: 1, page_number: 1, page_type: 1, read_count: 1, 'translation.data': 1, 'ocr.data': 1 } }
).batchSize(500);

const ftPerBook = new Map(); // book_id -> count (for --ft-cap)
const qualified = []; // { id, seo_url }
let scanned = 0, skippedThin = 0, skippedNoSlug = 0, skippedType = 0, skippedCap = 0;

// --cited-only skips Arms 1–3 entirely (the cursor is never iterated).
for await (const page of CITED_ONLY ? [] : cursor) {
  scanned++;
  if (page.page_type === 'digitizer-insert' || page.page_type === 'archived-spread') { skippedType++; continue; }
  if (!hasSubstantialText(page)) { skippedThin++; continue; }

  const viaRead = (page.read_count || 0) >= MIN_READS;
  const viaFt = ftBookIds.has(page.book_id) && (page.translation?.data || '').trim().length > 0;
  if (!viaRead && !viaFt) continue;

  // per-book cap applies to the FT arm only (read-proven pages always qualify)
  if (!viaRead && viaFt && FT_CAP > 0) {
    const n = ftPerBook.get(page.book_id) || 0;
    if (n >= FT_CAP) { skippedCap++; continue; }
    ftPerBook.set(page.book_id, n + 1);
  }

  const slug = await slugFor(page.book_id);
  if (!slug) { skippedNoSlug++; continue; }

  qualified.push({ id: page.id, seo_url: `/book/${slug}/page/${page.id}` });
}

// --- Arm 3 (optional): quality — first N translated pages of well-OCR'd books (#3755) ---
// Per-book aggregation on the {book_id, page_number} index; lengths are computed
// server-side so no page text crosses the wire.
let qualityBooks = 0, qualityAdded = 0;
if (INCLUDE_QUALITY && !CITED_ONLY) {
  const seen = new Set(qualified.map((q) => q.id));
  const candidates = (await books.find(
    {
      visible: true,
      pages_count: { $gt: 0 },
      pages_translated: { $gt: 0 },
      slug: { $type: 'string', $ne: '' },
      'pipeline_auto.hold': { $exists: false },
    },
    { projection: { _id: 0, id: 1, slug: 1, pages_count: 1, pages_ocr: 1 } }
  ).toArray()).filter((b) =>
    b.id && !excludedBooks.has(b.id) && ((b.pages_ocr || 0) / b.pages_count) * 100 >= MIN_OCR_PCT
  );
  console.log(`Arm 3 — quality: ${candidates.length} books (>= ${MIN_OCR_PCT}% OCR), cap ${QUALITY_CAP}/book, translation >= ${MIN_TRANSLATION_CHARS} chars`);

  const CONCURRENCY = 8;
  let next = 0;
  async function worker() {
    while (next < candidates.length) {
      const b = candidates[next++];
      const rows = await pages.aggregate([
        // ocr.unreadable: the loop/fabrication guards' verdict that the leaf has no
        // trustworthy transcription (#4850, #4149) — never open those to search.
        { $match: { book_id: b.id, page_number: { $gte: 0 }, 'translation.data': { $type: 'string' }, 'ocr.unreadable': { $in: [null, false] } } },
        { $sort: { page_number: 1 } },
        { $project: { _id: 0, id: 1, page_type: 1, tlen: { $strLenCP: { $trim: { input: { $cond: [{ $eq: [{ $type: '$translation.data' }, 'string'] }, '$translation.data', ''] } } } } } },
        { $match: { tlen: { $gte: MIN_TRANSLATION_CHARS }, page_type: { $nin: ['digitizer-insert', 'archived-spread'] } } },
        { $limit: QUALITY_CAP },
      ]).toArray();
      if (rows.length) qualityBooks++;
      for (const r of rows) {
        if (seen.has(r.id)) continue;
        seen.add(r.id);
        qualified.push({ id: r.id, seo_url: `/book/${b.slug}/page/${r.id}` });
        qualityAdded++;
      }
      if (next % 1000 === 0) console.log(`  quality arm: ${next}/${candidates.length} books, ${qualityAdded} pages`);
    }
  }
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
}

// --- Arm 4 (always): pages our own writing links to (scripts/lib/cited-pages.mjs) ---
// The metered reader (#4357) gives signed-out readers the first 20% of a book
// plus seo_indexable pages; a cited page past that showed a scan and no English
// (265 of 456 article citations, 2026-11-11). Cited pages skip the thin-text
// and readership tests: we chose them, so they open.
const refs = citedPageRefs();
const already = new Set(qualified.map((q) => q.id));
const newlyCited = []; // seo_urls (and link forms) of cited pages not flagged before this run
let citedFound = 0, citedMissing = 0;
for (const ref of refs) {
  const bookOr = [{ id: ref.bookKey }, { slug: ref.bookKey }];
  if (/^[0-9a-f]{24}$/.test(ref.bookKey)) bookOr.push({ _id: new ObjectId(ref.bookKey) });
  const book = await books.findOne({ $or: bookOr }, { projection: { _id: 0, id: 1, slug: 1, visible: 1 } });
  if (!book?.slug || book.visible === false) { citedMissing++; continue; }
  const pageQuery = ref.pageNumber != null
    ? { book_id: book.id, page_number: ref.pageNumber }
    : /^[0-9a-f]{24}$/.test(ref.pageKey) ? { $or: [{ _id: new ObjectId(ref.pageKey) }, { id: ref.pageKey }] } : { id: ref.pageKey };
  const page = await pages.findOne(pageQuery, { projection: { _id: 0, id: 1, page_number: 1, seo_indexable: 1 } });
  if (!page?.id) { citedMissing++; continue; }
  citedFound++;
  if (already.has(page.id)) continue;
  already.add(page.id);
  const seo_url = `/book/${book.slug}/page/${page.id}`;
  qualified.push({ id: page.id, seo_url });
  if (page.seo_indexable !== true) newlyCited.push(seo_url, `/book/${book.slug}/page/${page.page_number}`);
}
console.log(`Arm 4 — cited: ${refs.length} references, ${citedFound} pages found, ${citedMissing} unresolved, ${newlyCited.length / 2} not yet open`);

// --- Arm 5 (always): evidenced highlight pages (book_highlights, #1187) ---
// The book front page quotes a book's evidenced passages first, but only from pages a signed-out
// reader may open, so it never links to a sign-in wall. 715 evidenced pages sat past the free sample
// (Paracelsus's "the dose makes the poison", Labyrinthus p.192, among them). Derek, 27 Nov: open them.
// Same rule as usableEvidence() in src/lib/book-highlights.ts: a known evidence type, and a Wikiquote
// match only once someone has seen it on the page image. A model's pick is not evidence and never
// opens a page (#1158). Runs in every mode, like Arm 4, so a full run's reconcile keeps these pages.
// Pages inside the free sample are flagged too: an evidenced page names itself as canonical
// (src/app/book/[id]/page/[pageId]/layout.tsx, when seo_indexable is set), so it belongs in the sitemap.
const HIGHLIGHT_TYPES = new Set(['search_landing', 'article', 'shortlink', 'get_quote', 'wikiquote']);
const usableHighlight = (e) => !!e && HIGHLIGHT_TYPES.has(e.type)
  && (e.type !== 'wikiquote' || (e.confirmed?.method === 'by eye' && !!e.confirmed.by));
let highlightFound = 0, highlightSkipped = 0, highlightNew = 0;
for await (const h of db.collection('book_highlights').find({}, { projection: { _id: 0, book_id: 1, page_id: 1, evidence: 1 } }).batchSize(500)) {
  if (!(h.evidence || []).some(usableHighlight)) { highlightSkipped++; continue; }
  const slug = await slugFor(h.book_id);
  if (!slug) { highlightSkipped++; continue; }
  const page = await pages.findOne(
    { id: h.page_id, book_id: h.book_id },
    { projection: { _id: 0, id: 1, page_number: 1, seo_indexable: 1, 'ocr.unreadable': 1 } }
  );
  if (!page?.id || page.ocr?.unreadable === true) { highlightSkipped++; continue; }
  highlightFound++;
  if (already.has(page.id)) continue;
  already.add(page.id);
  const seo_url = `/book/${slug}/page/${page.id}`;
  qualified.push({ id: page.id, seo_url });
  if (page.seo_indexable !== true) { highlightNew++; newlyCited.push(seo_url, `/book/${slug}/page/${page.page_number}`); }
}
console.log(`Arm 5 — highlights: ${highlightFound} evidenced pages, ${highlightSkipped} skipped (no usable evidence, hidden/held book, or unreadable page), ${highlightNew} not yet open`);

console.log(`\nScanned ${scanned} candidate pages:`);
console.log(`  qualified      : ${qualified.length}`);
console.log(`  skipped (thin) : ${skippedThin}`);
console.log(`  skipped (type) : ${skippedType}`);
console.log(`  skipped (slug) : ${skippedNoSlug} (hidden book / no slug)`);
if (FT_CAP > 0) console.log(`  skipped (cap)  : ${skippedCap}`);
if (INCLUDE_QUALITY) console.log(`  quality arm    : +${qualityAdded} pages from ${qualityBooks} books`);

if (DRY_RUN) {
  console.log('\n[dry-run] no writes. Sample:');
  for (const q of qualified.slice(0, 10)) console.log('   ', q.seo_url);
  await client.close();
  process.exit(0);
}

// Apply: set the flag on qualifying pages, unset on pages that no longer qualify.
const qualifiedIds = new Set(qualified.map((q) => q.id));

let modified = 0;
const BATCH = 1000;
for (let i = 0; i < qualified.length; i += BATCH) {
  const slice = qualified.slice(i, i + BATCH);
  const ops = slice.map((q) => ({
    updateOne: {
      filter: { id: q.id },
      update: { $set: { seo_indexable: true, seo_url: q.seo_url } },
    },
  }));
  const r = await pages.bulkWrite(ops, { ordered: false });
  modified += r.modifiedCount;
}
console.log(`\nset seo_indexable on ${qualified.length} pages (${modified} newly modified)`);

// Reconcile: drop the flag from previously-flagged pages that fell out of the set.
// Diffed here rather than with `id: {$nin: [...]}` — at hundreds of thousands
// of ids that query document approaches Mongo's 16MB BSON limit. The partial
// index makes streaming the flagged ids cheap.
const stale = [];
if (!NO_RECONCILE) for await (const p of pages.find({ seo_indexable: true }, { projection: { _id: 0, id: 1 } }).batchSize(1000)) {
  if (!qualifiedIds.has(p.id)) stale.push(p.id);
}
let unset = 0;
for (let i = 0; i < stale.length; i += BATCH) {
  const r = await pages.updateMany(
    { id: { $in: stale.slice(i, i + BATCH) } },
    { $unset: { seo_indexable: '', seo_url: '' } }
  );
  unset += r.modifiedCount;
}
if (stale.length) console.log(`unset seo_indexable on ${unset} now-stale pages (of ${stale.length})`);

// Signed-out renders of newly opened cited pages may sit in Cloudflare's cache
// without their English for up to 24 h; purge them when we can.
if (newlyCited.length && process.env.CLOUDFLARE_API_TOKEN && process.env.CLOUDFLARE_ZONE_ID) {
  // purgeUrls() also names the web-origin Worker's box copy of each /book URL (#904 item 8).
  const r = await purgeUrls(newlyCited.map((u) => `https://sourcelibrary.org${u}`));
  console.log(`purged ${r.purged} of ${r.requested} cited-page URLs (box copies included) from Cloudflare` +
    (r.errors.length ? `; failed: ${r.errors.join('; ')}` : ''));
} else if (newlyCited.length) {
  console.log(`not purged (no Cloudflare credentials): ${newlyCited.length} URLs open within 24 h as cached copies expire`);
}

const total = await pages.countDocuments({ seo_indexable: true });
console.log(`\nTotal indexable reader pages now: ${total}`);
await client.close();
