#!/usr/bin/env node
/**
 * Which visible books are still served as unsplit two-leaf spreads? (#6114)
 *
 * PRIOR ART: scripts/migration/backfill-split-detection.mjs, scripts/ar-gate-remaining.mjs
 *   — both download one image per book and WRITE split flags from a single image.
 *   This screen is read-only, downloads nothing, and samples 9 pages per book from
 *   fields already stored. The pixel gutter detector in split-book.mjs parks
 *   woodblock books (#6099), so it is not a screen either.
 *
 * WHY
 * ---
 * Whole-spread OCR drops small-print attributions and lost ~40% of a lite-read
 * spread on the kōan anthology (#6099). Sampling found unsplit spreads in most LoC,
 * Harvard and NDL Chinese books. Before splitting more, we need the denominator.
 *
 * SIGNAL (measured 2026-10-07, by eye on contact sheets)
 * ------
 * FLAGGED = no page carries a split marker AND the median stored aspect ratio
 * (image_width/image_height) is between 1.05 and 2.2. The pilot spreads measure 1.15.
 *  - Two split markers exist: split_from_spread (split-book.mjs) and split_from /
 *    crop / cropped_photo (the older crop path, which leaves image_width/height at the
 *    SPREAD's size — without it, 9/16 BPH "landscape" books were already single pages).
 *  - The OCR's <columns>2 tag is reported (col2Majority) but does not flag: portrait
 *    two-column prints tag 2 (7/8 false positives), and a Japanese spread tagged 0/9.
 *  - > 2.2:1 is a pothi folio, palm leaf or scroll, not an open book.
 * split-candidates.tsv further drops typed not-a-codex objects (NOT_A_CODEX_*).
 * Precision on 24 random non-BL flags: 14/24 spreads; 14/17 after those exclusions.
 *
 * POSITIVE CONTROL
 * ----------------
 * --control runs the same classifier over the pilot book's ARCHIVED spreads
 * (page_type 'archived-spread', 69bd0afdb01b17638a098546). It must flag; the live
 * (split) leaves of the same book must not. The full run refuses to start if not.
 *
 * LEAVES MODE (--leaves, #1055): pages marked as leaves whose stored image is still a spread
 * ------------------------------------------------------------------------------------------
 * The book-level screen above treats any split marker as "split", so a book that split-book.mjs
 * processed but kept some frames whole cannot flag. Horizon (6a3538c5…, split 2026-06-22) served
 * pages 1–25 as whole two-page spreads for five months under split_from_spread:true, with OCR and
 * English written onto them (split_side 'single': the spread OCR had no <page-break/>, so the old
 * path kept the frame whole). --leaves reads every LIVE page (page_number >= 0, not an archived
 * spread) with split_from_spread:true, in a visible book with pages_count > 0, and flags it when
 * the stored image_width/image_height is above 1.15 (a leaf of an open book is portrait or near
 * square; the spreads of #6114 start at 1.15). Kept-whole-on-purpose frames (a plate across the
 * fold, #8042, or a reviewer's null) are still flagged but bucketed apart by split_method, so the
 * count separates "decided whole" from "never cut". Pages with no stored dimensions are counted,
 * not flagged.
 * Positive control: Horizon's page record 6a38fb48ad8725ff9dcef4e1 (p.5 before the #1055 re-cut,
 * 3000x2177, split_side single) must flag; its p.26 leaf 6a38fb48ad8725ff9dcef4f6 (1590x2177) must
 * not. They are read by id whatever their page_number, so the control survives the repair (the
 * re-cut archives the spread record with its dimensions). The scan refuses to run if it fails.
 * --confirm fetches each flagged page's served `photo`. Measured 2026-11-25: 2,947 stored-ratio
 * flags = 1,009 served wide + 1,941 STALE DIMS (the page serves the cut leaf; image_width/height
 * still hold the spread's size), so never quote the stored-ratio count alone. Of the served-wide
 * ones, one page from each of 15 books by eye: 9 were real two-page spreads; the rest were an
 * oblong-format book (Beschreibung 6a1a5df7…, 288 flags), palm leaves, one fold-out plate and
 * near-threshold single leaves (1.16-1.24). It is a review list, not a repair list.
 *
 * Usage (read-only):
 *   node --env-file=.env.production.local scripts/audit/spread-screen.mjs --control
 *   node --env-file=.env.production.local scripts/audit/spread-screen.mjs --out <dir> [--limit N] [--concurrency 16]
 *   node --env-file=.env.production.local scripts/audit/spread-screen.mjs --leaves [--confirm] [--out <dir>]
 * Output: <dir>/spread-screen.jsonl (one row per book, resumable), <dir>/split-candidates.tsv,
 * summary on stdout. --leaves: summary on stdout, <dir>/wide-leaves.jsonl (one row per flagged page).
 */
import { MongoClient } from 'mongodb';
import fs from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
const arg = (name, dflt) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : dflt; };
const CONTROL_ONLY = args.includes('--control');
const OUT_DIR = arg('--out', null);
const LIMIT = parseInt(arg('--limit', '0'), 10);
const CONCURRENCY = parseInt(arg('--concurrency', '16'), 10);
const SAMPLE = 9;
// Landscape objects that are not open books, typed by eye on 24 random flags (2026-10-07):
// BL Tibetan = 2-4 pothi folios photographed in one frame (a different defect: several leaves per
// image); Met/ORAEC = ostraca and papyri; Sanskrit/Javanese/etc. = pothi and palm leaves.
const NOT_A_CODEX_PROVIDERS = new Set(['bl', 'met', 'oraec', 'wikimedia_commons']);
const NOT_A_CODEX_LANGS = new Set(['Tibetan', 'Sanskrit', 'Egyptian hieroglyphs', 'Javanese', 'Balinese', 'Pali', 'Burmese', 'Sinhala', 'Coptic']);
const PILOT = '69bd0afdb01b17638a098546';

const COLUMNS_RE = /<columns>\s*([^<]*?)\s*<\/columns>/;

/** Classify a set of page docs. Pure — the control and the screen share it. */
export function classify(pages) {
  const withOcr = pages.filter(p => typeof p.ocr?.data === 'string' && p.ocr.data.length > 0);
  const tagged = withOcr.map(p => p.ocr.data.match(COLUMNS_RE)?.[1]).filter(Boolean);
  const col2 = tagged.filter(t => t === '2').length;
  const ars = pages.filter(p => p.image_width > 0 && p.image_height > 0).map(p => p.image_width / p.image_height).sort((a, b) => a - b);
  const medianAr = ars.length ? ars[Math.floor(ars.length / 2)] : null;
  // Two split mechanisms: split-book.mjs writes split_from_spread; the older crop path writes split_from / crop /
  // cropped_photo and leaves image_width/height at the SPREAD's size (BPH, measured 2026-10-07).
  const split = pages.some(p => p.split_from_spread || p.split_from || p.crop || p.cropped_photo);
  const col2Frac = withOcr.length ? col2 / withOcr.length : null;
  return {
    sampled: pages.length, ocred: withOcr.length, tagged: tagged.length, col2,
    col2Frac: col2Frac == null ? null : Math.round(col2Frac * 100) / 100,
    medianAr: medianAr == null ? null : Math.round(medianAr * 100) / 100,
    split,
    // Shape is the signal; the columns tag is too weak (a Japanese spread tagged 0/9, portrait two-column
    // prints tag 2). Wider than 2.2:1 is a pothi folio, palm leaf or scroll, not an open book.
    flagged: !split && medianAr != null && medianAr > 1.05 && medianAr < 2.2,
    col2Majority: withOcr.length >= 3 && col2Frac > 0.5,
  };
}

/** --leaves: a page marked as a leaf whose stored image is wider than this is still a spread (#1055). */
export const WIDE_LEAF_AR = 1.15;
/** Pure. 'wide' | 'leaf' | 'no-dims' for one page doc carrying split_from_spread. */
export function classifyLeaf(p) {
  if (!(p?.image_width > 0 && p?.image_height > 0)) return 'no-dims';
  return p.image_width / p.image_height > WIDE_LEAF_AR ? 'wide' : 'leaf';
}
/** A frame kept whole by a decision (a plate across the fold, a reviewer's null), not one nobody cut. */
export const keptWholeOnPurpose = (p) => /^(plate-whole|reviewed-single|shape-single|agy-single)/.test(String(p?.split_method || ''));
const LEAF_CONTROL = { wide: '6a38fb48ad8725ff9dcef4e1', leaf: '6a38fb48ad8725ff9dcef4f6' }; // Horizon p.5 (pre-repair), p.26

function samplePositions(n) {
  if (n <= SAMPLE) return Array.from({ length: n }, (_, i) => i + 1);
  // Skip the first and last ~5% (covers, boards), then space evenly.
  const lo = Math.max(1, Math.floor(n * 0.05)), hi = Math.max(lo, Math.ceil(n * 0.95));
  return Array.from({ length: SAMPLE }, (_, i) => Math.round(lo + (hi - lo) * i / (SAMPLE - 1)));
}

const PROJ = { page_number: 1, 'ocr.data': 1, image_width: 1, image_height: 1, split_from_spread: 1, split_from: 1, crop: 1, cropped_photo: 1 };

const client = new MongoClient(process.env.MONGODB_URI);
await client.connect();
const db = client.db('bookstore');
const pagesColl = db.collection('pages');

if (args.includes('--leaves')) {
  const LP = { id: 1, book_id: 1, page_number: 1, image_width: 1, image_height: 1, split_side: 1, split_method: 1, page_type: 1,
    // a boolean, not the text: this cursor walks every split page in the corpus. OCR alone answers
    // "was text written onto this frame" (a translation is made from it).
    has_text: { $gt: ['$ocr.data', ''] } };
  const ctl = await pagesColl.find({ id: { $in: Object.values(LEAF_CONTROL) } }, { projection: LP }).toArray();
  const byId = Object.fromEntries(ctl.map((p) => [p.id, p]));
  const cw = classifyLeaf(byId[LEAF_CONTROL.wide]), cl = classifyLeaf(byId[LEAF_CONTROL.leaf]);
  console.log(`control  Horizon p.5 spread record: ${cw} (must be wide); p.26 leaf: ${cl} (must be leaf)`);
  if (cw !== 'wide' || cl !== 'leaf') { console.log('control  FAIL — refusing to scan'); await client.close(); process.exit(1); }
  console.log('control  PASS');
  const live = new Map((await db.collection('books').find({ visible: true, pages_count: { $gt: 0 } }, { projection: { id: 1, title: 1, slug: 1 } }).toArray()).map((b) => [b.id, b]));
  const counts = { scanned: 0, liveBook: 0, leaf: 0, 'no-dims': 0, wide: 0, wideOnPurpose: 0 };
  const perBook = new Map();
  const rows = [];
  const cur = pagesColl.find({ split_from_spread: true, page_number: { $gte: 0 }, page_type: { $ne: 'archived-spread' } }, { projection: LP }).batchSize(1000);
  for await (const p of cur) {
    counts.scanned++;
    if (!live.has(p.book_id)) continue;
    counts.liveBook++;
    const v = classifyLeaf(p);
    counts[v]++;
    if (v !== 'wide') continue;
    const onPurpose = keptWholeOnPurpose(p);
    if (onPurpose) counts.wideOnPurpose++;
    const b = perBook.get(p.book_id) || { pages: 0, onPurpose: 0, withText: 0, first: p.page_number };
    b.pages++; if (onPurpose) b.onPurpose++; if (p.has_text) b.withText++;
    b.first = Math.min(b.first, p.page_number);
    perBook.set(p.book_id, b);
    rows.push({ book_id: p.book_id, page_id: p.id, page_number: p.page_number, ar: +(p.image_width / p.image_height).toFixed(2), split_side: p.split_side || null, split_method: p.split_method || null, kept_whole_on_purpose: onPurpose, has_text: !!p.has_text });
  }
  console.log(`\nleaf pages (split_from_spread, live) scanned ${counts.scanned}; in visible books ${counts.liveBook}: leaf ${counts.leaf}, no stored dims ${counts['no-dims']}, WIDE (> ${WIDE_LEAF_AR}) ${counts.wide} on ${perBook.size} books (${counts.wideOnPurpose} kept whole on purpose: plate/reviewed/shape/agy single)`);
  for (const [id, b] of [...perBook].sort((a, c) => c[1].pages - a[1].pages)) {
    console.log(`  ${id}  ${String(b.pages).padStart(4)} wide pages (${b.onPurpose} on purpose, ${b.withText} with text), first p.${b.first}  ${String(live.get(id)?.title || '').slice(0, 60)}`);
  }
  if (args.includes('--confirm') && rows.length) {
    // The stored ratio is not the served image (measured 2026-11-25): on 15 of the first 82 flagged books
    // image_width/height still held the SPREAD's size while `photo` served the cut leaf (stored 1.27, served 0.64:
    // 1,945 of 2,947 flags). Fetch what the reader gets and split the flags in two.
    const sharp = (await import('sharp')).default;
    const photos = new Map((await pagesColl.find({ id: { $in: rows.map((r) => r.page_id) } }, { projection: { id: 1, photo: 1 } }).toArray()).map((p) => [p.id, p.photo]));
    let k = 0;
    await Promise.all(Array.from({ length: 8 }, async () => {
      while (k < rows.length) {
        const r = rows[k++];
        try {
          const res = await fetch(photos.get(r.page_id), { signal: AbortSignal.timeout(30_000) });
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          const m = await sharp(Buffer.from(await res.arrayBuffer())).metadata();
          r.served_ar = +(m.width / m.height).toFixed(2);
          r.served = r.served_ar > WIDE_LEAF_AR ? 'spread' : 'stale-dims';
        } catch (e) { r.served = 'fetch-error'; r.error = String(e.message).slice(0, 80); }
      }
    }));
    const t = {}; const books = {};
    for (const r of rows) { t[r.served] = (t[r.served] || 0) + 1; if (r.served === 'spread' && !r.kept_whole_on_purpose) books[r.book_id] = (books[r.book_id] || 0) + 1; }
    console.log(`\nconfirmed against the served image: ${JSON.stringify(t)}`);
    console.log(`served as a spread and not kept whole on purpose: ${Object.values(books).reduce((s, n) => s + n, 0)} pages on ${Object.keys(books).length} books`);
    for (const [id, n] of Object.entries(books).sort((a, c) => c[1] - a[1])) console.log(`  ${id}  ${String(n).padStart(4)}  ${String(live.get(id)?.title || '').slice(0, 60)}`);
  }
  if (OUT_DIR) { fs.mkdirSync(OUT_DIR, { recursive: true }); fs.writeFileSync(path.join(OUT_DIR, 'wide-leaves.jsonl'), rows.map((r) => JSON.stringify(r)).join('\n') + (rows.length ? '\n' : '')); }
  await client.close();
  process.exit(0);
}

// --- positive control ---
const archived = await pagesColl.find({ book_id: PILOT, page_type: 'archived-spread' }, { projection: PROJ }).toArray();
archived.sort((a, b) => b.page_number - a.page_number);
const archSample = samplePositions(archived.length).map(i => archived[i - 1]).filter(Boolean)
  .map(p => ({ ...p, split_from_spread: false }));
const live = await pagesColl.find({ book_id: PILOT, page_number: { $in: samplePositions(1896) }, page_type: { $ne: 'archived-spread' } }, { projection: PROJ }).toArray();
const ctlSpreads = classify(archSample), ctlLeaves = classify(live);
console.log('control  archived spreads:', JSON.stringify(ctlSpreads));
console.log('control  split leaves:    ', JSON.stringify(ctlLeaves));
const controlOk = ctlSpreads.flagged && !ctlLeaves.flagged;
console.log(controlOk ? 'control  PASS' : 'control  FAIL — the classifier cannot see the pilot spreads; refusing to screen');
if (CONTROL_ONLY || !controlOk) { await client.close(); process.exit(controlOk ? 0 : 1); }

if (!OUT_DIR) { console.error('--out <dir> required'); process.exit(1); }
fs.mkdirSync(OUT_DIR, { recursive: true });
const outFile = path.join(OUT_DIR, 'spread-screen.jsonl');
const done = new Set();
if (fs.existsSync(outFile)) for (const line of fs.readFileSync(outFile, 'utf8').split('\n')) if (line) done.add(JSON.parse(line).id);

// --- the screen ---
const books = await db.collection('books').find(
  { visible: true, pages_count: { $gt: 0 } },
  { projection: { id: 1, title: 1, language: 1, pages_count: 1, 'image_source.provider': 1 } },
).toArray();
const todo = books.filter(b => b.id && !done.has(b.id)).slice(0, LIMIT || undefined);
console.log(`books: ${books.length} visible live, ${done.size} already screened, ${todo.length} to do`);

const out = fs.createWriteStream(outFile, { flags: 'a' });
let idx = 0, n = 0;
async function worker() {
  while (idx < todo.length) {
    const b = todo[idx++];
    const pages = await pagesColl.find(
      { book_id: b.id, page_number: { $in: samplePositions(b.pages_count) }, page_type: { $ne: 'archived-spread' } },
      { projection: PROJ },
    ).toArray();
    const row = { id: b.id, title: (b.title || '').slice(0, 120), language: b.language || null, provider: b.image_source?.provider || 'unknown', pages_count: b.pages_count, ...classify(pages) };
    out.write(JSON.stringify(row) + '\n');
    if (++n % 2000 === 0) console.log(`  ${n}/${todo.length}`);
  }
}
await Promise.all(Array.from({ length: CONCURRENCY }, worker));
await new Promise(r => out.end(r));
await client.close();

// --- summary over the whole file (including earlier runs) ---
const rows = fs.readFileSync(outFile, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l));
const flagged = rows.filter(r => r.flagged);
const withCol2 = flagged.filter(r => r.col2Majority);
console.log(`\nscreened ${rows.length}; already split ${rows.filter(r => r.split).length}; no stored AR ${rows.filter(r => r.medianAr == null).length}`);
console.log(`flagged ${flagged.length} (unsplit, median AR 1.05-2.2); of those OCR tags columns=2 on most pages: ${withCol2.length}`);
const by = (list, key) => Object.entries(list.reduce((m, r) => (m[r[key]] = (m[r[key]] || 0) + 1, m), {})).sort((a, b) => b[1] - a[1]);
const total = Object.fromEntries(by(rows, 'provider'));
const c2 = Object.fromEntries(by(withCol2, 'provider'));
console.log('\nflagged by provider (flagged / of which col2 / screened):');
for (const [p, c] of by(flagged, 'provider').slice(0, 25)) console.log(`  ${p.padEnd(24)} ${String(c).padStart(5)} ${String(c2[p] || 0).padStart(5)} / ${total[p]}`);
const candidates = flagged.filter(r => !NOT_A_CODEX_PROVIDERS.has(r.provider) && !NOT_A_CODEX_LANGS.has(r.language));
fs.writeFileSync(path.join(OUT_DIR, 'split-candidates.tsv'), ['id\tprovider\tlanguage\tpages_count\tmedianAr\tcol2\ttitle', ...candidates
  .sort((a, b) => a.provider.localeCompare(b.provider) || b.pages_count - a.pages_count)
  .map(r => [r.id, r.provider, r.language, r.pages_count, r.medianAr, `${r.col2}/${r.ocred}`, r.title].join('\t'))].join('\n') + '\n');
const candPages = candidates.reduce((s, r) => s + r.pages_count, 0);
console.log(`\nsplit candidates (flagged minus not-a-codex types): ${candidates.length} books, ${candPages} pages -> ${path.join(OUT_DIR, 'split-candidates.tsv')}`);
const cc = Object.fromEntries(by(candidates, 'provider'));
console.log('candidates by provider: ' + Object.entries(cc).slice(0, 15).map(([k, v]) => `${k} ${v}`).join(', '));
console.log('\nflagged by language:');
for (const [l, c] of by(flagged, 'language').slice(0, 15)) console.log(`  ${String(l).padEnd(24)} ${c}`);
