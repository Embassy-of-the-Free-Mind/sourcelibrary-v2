#!/usr/bin/env node
// PRIOR ART: scripts/maintenance/book-check-priority.mjs `formOf` is the heuristic under audit (imported, not restated).
// scripts/eval/paired-fifths-8405/run.mjs `imageFor` fetches page images but caches inside the repo tree, so the fetch
// is done here into a scratch dir. No script measured formOf against the page images (git grep formOf, v3#550 req 7).
/**
 * quality-sample-form-audit (v3#550, Stratification requirement 7): how often the catalogue's print / manuscript label
 * (formOf) is wrong, judged by eye from one page image per book.
 *
 *   --pick --out=DIR [--n=30] [--seed=550]
 *       Draws n books labelled print and n labelled ms from the uniform-stratum paired-fifths rows (seeded), takes one
 *       page the check read (the middle one), and writes DIR/NN.jpg plus DIR/manifest.json. Image names are blind: the
 *       label is not in the name or the image, so a reader judging DIR/*.jpg cannot see what the catalogue says.
 *   --topup --out=DIR --cells=Latin/print,Chinese/print [--n=10]
 *       More books in the named cells (the cells that hold most of the frame), appended under the next blind names.
 *   --ingest --out=DIR [--apply]
 *       Reads DIR/judgments.json ([{ file, form: 'print'|'ms'|'unclear', note }]) written by the reader, joins it to the
 *       manifest, and writes ops_reports/quality-sample-form-audit (with --apply). Books judged 'unclear' are left out of
 *       n and reported. Rates are weighted to today's frame by cell (weightedTally); quality-sample-snapshot embeds the
 *       result, and the page flags the hand cut approximate when a weighted rate is above 10%.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { withMongo } from '../lib/mongo.mjs';
import { formOf } from '../maintenance/book-check-priority.mjs';
import { mulberry32 } from '../lib/paired-fifths.mjs';
import { imageUrl } from '../eval/confidence-7866/lib.mjs';
import { METHOD_ID, bigCells, cellOf } from './spare-paired-fifths.mjs';
import { eligibleBook, wilson } from '../lib/quality-sample.mjs';

export const FORM_AUDIT_ID = 'quality-sample-form-audit';
export const APPROXIMATE_ABOVE = 0.1;
const arg = (n) => process.argv.find((a) => a.startsWith(`--${n}=`))?.split('=').slice(1).join('=');

/** Seeded shuffle (Fisher–Yates) so a pick can be redone. */
export function shuffled(xs, seed) {
  const rng = mulberry32(seed), a = [...xs];
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}

/** Joins judgments to the manifest. 'unclear' leaves n; misclassified = judged form differs from the catalogue label. */
export function tally(manifest, judgments) {
  const byFile = new Map(judgments.map((j) => [j.file, j]));
  const rows = manifest.map((m) => {
    const j = byFile.get(m.file);
    const judged = j?.form === 'print' || j?.form === 'ms' ? j.form : 'unclear';
    return { ...m, judged, misclassified: judged === 'unclear' ? null : judged !== m.label, note: j?.note ?? null };
  });
  const by_label = {};
  for (const lab of ['print', 'ms']) {
    const rs = rows.filter((r) => r.label === lab && r.judged !== 'unclear');
    by_label[lab] = { n: rs.length, misclassified: rs.filter((r) => r.misclassified).length, unclear: rows.filter((r) => r.label === lab && r.judged === 'unclear').length };
  }
  const n = by_label.print.n + by_label.ms.n, misclassified = by_label.print.misclassified + by_label.ms.misclassified;
  return { n, misclassified, unclear: rows.filter((r) => r.judged === 'unclear').length, rate: n ? misclassified / n : 0, by_label, rows };
}

/**
 * The audit weighted to the frame (Fable review, PR #562 M5): an audited book in cell h stands for N_h / a_h books of
 * its label, a_h the audited books of h judged print or ms. Per label: the weighted misclassification rate over the
 * audited cells, Wilson at Kish's effective n, and the share of that label's frame the audited cells hold. Overall:
 * the two label rates weighted by each label's share of the frame. approximate when any of the three exceeds 10%.
 * rows: tally()'s rows with `cell`; N: cell → eligible books.
 */
export function weightedTally(rows, N) {
  const judged = rows.filter((r) => r.judged !== 'unclear' && r.cell && N[r.cell] > 0);
  const a = {};
  for (const r of judged) a[r.cell] = (a[r.cell] ?? 0) + 1;
  const labelOf = (c) => (String(c).endsWith('/ms') ? 'ms' : 'print');
  const frameBy = { print: 0, ms: 0 };
  for (const [c, n] of Object.entries(N)) frameBy[labelOf(c)] += n;
  const total = frameBy.print + frameBy.ms;
  const by_label = {};
  for (const lab of ['print', 'ms']) {
    const rs = judged.filter((r) => r.label === lab);
    const w = rs.map((r) => N[r.cell] / a[r.cell]);
    const sw = w.reduce((x, y) => x + y, 0), sw2 = w.reduce((x, y) => x + y * y, 0);
    const k = rs.reduce((x, r, i) => x + (r.misclassified ? w[i] : 0), 0);
    const rate = sw ? k / sw : null, nEff = sw ? (sw * sw) / sw2 : 0;
    const cells = [...new Set(rs.map((r) => r.cell))];
    by_label[lab] = {
      n: rs.length, misclassified: rs.filter((r) => r.misclassified).length, rate, n_eff: Math.round(nEff * 10) / 10,
      ci: rate == null ? null : wilson(rate * nEff, nEff), cells: cells.length,
      frame_covered: frameBy[lab] ? cells.reduce((x, c) => x + N[c], 0) / frameBy[lab] : null,
      frame_share: total ? frameBy[lab] / total : null,
    };
  }
  const rate = total && by_label.print.rate != null && by_label.ms.rate != null
    ? (frameBy.print * by_label.print.rate + frameBy.ms * by_label.ms.rate) / total : null;
  // Where the misclassified weight sits: each audited cell's estimated misclassified books, N_h · m_h / a_h.
  const by_cell = Object.keys(a).map((c) => {
    const m = judged.filter((r) => r.cell === c && r.misclassified).length;
    return { cell: c, audited: a[c], misclassified: m, frame_books: N[c], est_books: Math.round((N[c] * m) / a[c]) };
  }).sort((x, y) => y.est_books - x.est_books);
  return { by_label, by_cell, rate, approximate: [rate, by_label.print.rate, by_label.ms.rate].some((x) => x != null && x > APPROXIMATE_ABOVE) };
}

async function fetchImage(url) {
  const r = await fetch(url, { headers: { 'User-Agent': 'SourceLibrary-audit/550 (https://sourcelibrary.org)' }, signal: AbortSignal.timeout(60e3) });
  if (!r.ok) throw new Error(`image HTTP ${r.status}`);
  const { default: sharp } = await import('sharp');
  return sharp(Buffer.from(await r.arrayBuffer())).resize(1600, 1600, { fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 85 }).toBuffer();
}

const PAGE_IMG = { _id: 0, id: 1, page_number: 1, photo: 1, archived_photo: 1, photo_original: 1, cropped_photo: 1, enhanced_photo: 1, split_from_spread: 1 };
const BOOK_META = { _id: 0, id: 1, title: 1, language: 1, published: 1, year: 1, pages_ocr: 1, pages_count: 1, 'image_source.provider': 1 };
/** The middle page the check read, as a blind-named image in out. Returns the manifest entry, or null. */
async function auditImage(db, out, file, b, pagesRead, label) {
  const pr = [...pagesRead].sort((x, y) => x - y);
  const pn = pr[Math.floor(pr.length / 2)];
  const p = await db.collection('pages').findOne({ book_id: b.id, page_number: pn }, { projection: PAGE_IMG });
  const url = p && imageUrl(p);
  if (!url) return null;
  try {
    fs.writeFileSync(path.join(out, file), await fetchImage(url));
    return { file, book_id: b.id, page: pn, label, provider: b.image_source?.provider ?? null, published: b.published ?? null, title: b.title ?? null };
  } catch (e) { console.error(`skip ${b.id} p${pn}: ${e.message}`); return null; }
}

/** Today's cell of each book and each cell's eligible count (the frame the sample is weighted to). */
async function frameCells(db) {
  const served = await db.collection('books').find({ visible: true, pages_count: { $gt: 0 } }, { projection: BOOK_META }).toArray();
  const eligible = served.filter((b) => b.id && eligibleBook(b));
  const big = bigCells(eligible);
  const N = {};
  for (const b of eligible) { const c = cellOf(b, big); N[c] = (N[c] ?? 0) + 1; }
  return { big, N };
}

/**
 * Top-up (Fable review, PR #562 M5): more audited books in the named cells, until each has at least n, from the same
 * uniform rows, appended to the manifest under the next blind file names.
 */
async function topup(out, cells, n, seed) {
  const manifest = JSON.parse(fs.readFileSync(path.join(out, 'manifest.json'), 'utf8'));
  await withMongo(async (db) => {
    const { big } = await frameCells(db);
    const rows = await db.collection('book_checks').find({ method_id: METHOD_ID, 'frame.stratum': 'uniform' }, { projection: { book_id: 1, pages_read: 1 } }).toArray();
    const byBook = new Map(rows.filter((r) => r.pages_read?.length).map((r) => [r.book_id, r]));
    const books = await db.collection('books').find({ id: { $in: [...byBook.keys()] } }, { projection: BOOK_META }).toArray();
    const cellBy = new Map(books.map((b) => [b.id, cellOf(b, big)]));
    const have = new Set(manifest.map((m) => m.book_id));
    let next = Math.max(...manifest.map((m) => Number(m.file.slice(0, -4)))) + 1;
    for (const c of cells) {
      let got = manifest.filter((m) => cellBy.get(m.book_id) === c).length;
      for (const b of shuffled(books.filter((x) => cellBy.get(x.id) === c && !have.has(x.id)).sort((a, b2) => a.id.localeCompare(b2.id)), seed + c.length)) {
        if (got >= n) break;
        const m = await auditImage(db, out, `${String(next).padStart(2, '0')}.jpg`, b, byBook.get(b.id).pages_read, formOf(b));
        if (!m) continue;
        manifest.push({ ...m, topup: c }); have.add(b.id); next++; got++;
      }
      console.log(`${c}: ${got} audited`);
    }
    fs.writeFileSync(path.join(out, 'manifest.json'), JSON.stringify(manifest, null, 1));
  });
}

async function pick(out, n, seed) {
  fs.mkdirSync(out, { recursive: true });
  await withMongo(async (db) => {
    const rows = await db.collection('book_checks').find({ method_id: METHOD_ID, 'frame.stratum': 'uniform' }, { projection: { book_id: 1, pages_read: 1 } }).toArray();
    const byBook = new Map(rows.filter((r) => r.pages_read?.length).map((r) => [r.book_id, r]));
    const books = await db.collection('books').find({ id: { $in: [...byBook.keys()] } }, { projection: { _id: 0, id: 1, title: 1, published: 1, 'image_source.provider': 1 } }).toArray();
    const order = shuffled(books.sort((a, b) => a.id.localeCompare(b.id)), seed);
    const manifest = [];
    for (const label of ['print', 'ms']) {
      let got = 0;
      for (const b of order.filter((x) => formOf(x) === label)) {
        if (got >= n) break;
        const m = await auditImage(db, out, `${String(manifest.length + 1).padStart(2, '0')}.jpg`, b, byBook.get(b.id).pages_read, label);
        if (!m) continue;
        manifest.push(m); got++;
      }
      console.log(`${label}: ${got} books`);
    }
    // Blind order: shuffle file names so print and ms are interleaved.
    const perm = shuffled(manifest.map((_, i) => i), seed + 1);
    const tmp = manifest.map((m, i) => ({ ...m, from: m.file, file: `${String(perm[i] + 1).padStart(2, '0')}.jpg` }));
    for (const m of tmp) fs.renameSync(path.join(out, m.from), path.join(out, `tmp-${m.file}`));
    for (const m of tmp) fs.renameSync(path.join(out, `tmp-${m.file}`), path.join(out, m.file));
    fs.writeFileSync(path.join(out, 'manifest.json'), JSON.stringify(tmp.map(({ from, ...m }) => m).sort((a, b) => a.file.localeCompare(b.file)), null, 1));
    console.log(`wrote ${tmp.length} images + manifest.json to ${out}`);
  });
}

async function ingest(out, apply) {
  const manifest = JSON.parse(fs.readFileSync(path.join(out, 'manifest.json'), 'utf8'));
  const judgments = JSON.parse(fs.readFileSync(path.join(out, 'judgments.json'), 'utf8'));
  await withMongo(async (db) => {
    const { big, N } = await frameCells(db);
    const meta = new Map((await db.collection('books').find({ id: { $in: manifest.map((m) => m.book_id) } }, { projection: BOOK_META }).toArray()).map((b) => [b.id, b]));
    const withCells = manifest.map((m) => ({ ...m, cell: meta.has(m.book_id) ? cellOf(meta.get(m.book_id), big) : null }));
    const t = tally(withCells, judgments);
    const wt = weightedTally(t.rows, N);
    const doc = {
      _id: FORM_AUDIT_ID, generated_at: new Date(),
      method: 'one page image per book (the middle page the check read), judged print or handwritten by Claude Opus without the catalogue label; four of its calls (22, 32, 62, 65) checked by a second reader; 62 (Siku Quanshu layout, could be a woodblock edition) is the least certain',
      ...t, weighted: wt, approximate: wt.approximate,
    };
    console.log(JSON.stringify({ ...doc, rows: undefined }, null, 1));
    if (apply) await db.collection('ops_reports').replaceOne({ _id: FORM_AUDIT_ID }, doc, { upsert: true });
    console.log(apply ? 'written ops_reports/' + FORM_AUDIT_ID : 'dry run (no --apply)');
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const out = arg('out');
  if (!out) throw new Error('--out=DIR required');
  if (process.argv.includes('--pick')) await pick(path.resolve(out), Number(arg('n') ?? 30), Number(arg('seed') ?? 550));
  else if (process.argv.includes('--topup')) await topup(path.resolve(out), String(arg('cells') ?? '').split(',').filter(Boolean), Number(arg('n') ?? 10), Number(arg('seed') ?? 550));
  else if (process.argv.includes('--ingest')) await ingest(path.resolve(out), process.argv.includes('--apply'));
  else throw new Error('--pick or --ingest');
}
