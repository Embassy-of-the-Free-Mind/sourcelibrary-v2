#!/usr/bin/env node
// PRIOR ART: scripts/eval/test-set-264/seal.mjs (how a sealed frame is written: rows under scripts/eval/dataset/, a
// stored seed, a reserve by sha256(seed|…) order, a meta file with the frame's sha256, a unit test pinning it; followed
// here); scripts/eval/router-next-7263/script-type.mjs `classifyPages` (print / manuscript per page, used unchanged);
// scripts/lib/write-provenance.mjs `contentHash` (the hash book_checks keeps of the judged text, used to prove the text
// is the one judged). scripts/eval/hard-page-census.mjs counts hard pages per cell but keeps no defect or reading.
/**
 * #1382 builder: book_checks defects → known-error items, per cell; clean pairs; open and sealed halves.
 *
 *   node --env-file=/root/sourcelibrary/.env.production.local scripts/eval/known-errors-1382/build.mjs extract
 *       every check row with page notes → $OUT/extract.jsonl.gz (one row per above-minor transcription defect, with
 *       why it was dropped or its item) and $OUT/census.json (per language × print/manuscript)
 *   node … build.mjs draw [--cells=latin-print,german-print,greek-print] [--per-cell=150]
 *       one error page per book per cell in sha256(SEED|book) order, its clean pair from the same check, sealed half
 *       by sha256(SEED|seal|book) → $OUT/draw.json
 *   node … build.mjs seal        after settle.mjs: settled items → scripts/eval/dataset/known-errors-1382/
 *
 * READ ONLY on Mongo (book_checks, pages, books). $OUT defaults to $JOB_SCRATCH/known-errors.
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import * as K from './lib.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '../../..');
const arg = (k, d = null) => process.argv.find((a) => a.startsWith(`--${k}=`))?.split('=').slice(1).join('=') ?? d;
export const OUT = path.resolve(arg('out', path.join(process.env.JOB_SCRATCH || '/tmp', 'known-errors')));
export const DATASET = path.join(REPO, 'scripts/eval/dataset/known-errors-1382');
const sha = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
export const readGz = (f) => zlib.gunzipSync(fs.readFileSync(f)).toString('utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
const writeGz = (f, rows) => fs.writeFileSync(f, zlib.gzipSync(rows.map((r) => JSON.stringify(r)).join('\n') + '\n'));
export const J = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
const W = (f, x) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify(x, null, 1) + '\n'); };

const CELL_KIND = { print: 'print', manuscript: 'manuscript', unknown: 'unknown' };
export const cellOf = (language, kind) => `${String(language || 'unknown').toLowerCase().replace(/[^a-z]+/g, '-')}-${CELL_KIND[kind] || 'unknown'}`;

async function mongo() {
  const { MongoClient } = await import('mongodb');
  const c = new MongoClient(process.env.MONGODB_URI); await c.connect();
  return { c, db: c.db('bookstore') };
}

async function extract() {
  fs.mkdirSync(OUT, { recursive: true });
  const { c, db } = await mongo();
  const { contentHash } = await import('../../lib/write-provenance.mjs');
  const { classifyPages } = await import('../router-next-7263/script-type.mjs');
  const rows = await db.collection('book_checks').find({ 'page_notes.defects.0': { $exists: true } },
    { projection: { book_id: 1, method_id: 1, method_version: 1, run_id: 1, checked_at: 1, reader: 1, page_notes: 1, text_provenance: 1 } }).toArray();
  console.log(`${rows.length} check rows with page notes`);
  // every page any row read, with its judged-text hash
  const pageRefs = [];
  for (const r of rows) for (const tp of r.text_provenance || []) if (tp.page_id) pageRefs.push(tp.page_id);
  const ids = [...new Set(pageRefs)];
  const pages = new Map();
  for (let i = 0; i < ids.length; i += 400) {
    for (const p of await db.collection('pages').find({ id: { $in: ids.slice(i, i + 400) } }, { projection: { _id: 0, id: 1, book_id: 1, page_number: 1, 'ocr.data': 1, 'ocr.updated_at': 1, 'ocr.model': 1 } }).toArray()) pages.set(p.id, p);
    if (i % 8000 === 0) console.log(`  pages ${i}/${ids.length}`);
  }
  const bookIds = [...new Set(rows.map((r) => r.book_id))];
  const books = new Map();
  for (let i = 0; i < bookIds.length; i += 500) for (const b of await db.collection('books').find({ $or: [{ id: { $in: bookIds.slice(i, i + 500) } }, { _id: { $in: bookIds.slice(i, i + 500) } }] }, { projection: { _id: 1, id: 1, language: 1, title: 1, published: 1, visible: 1 } }).toArray()) books.set(String(b.id || b._id), b);
  console.log(`  ${pages.size} pages, ${books.size} books; classifying print/manuscript`);
  const kinds = await classifyPages(db, ids);
  await c.close();

  const out = [];
  const census = {};
  const bump = (cell, k, n = 1) => { census[cell] = census[cell] || {}; census[cell][k] = (census[cell][k] || 0) + n; };
  for (const r of rows) {
    const book = books.get(String(r.book_id));
    const tpBy = new Map((r.text_provenance || []).map((t) => [t.page_number, t]));
    for (const pn of r.page_notes || []) {
      const tp = tpBy.get(pn.page_number);
      const page = tp?.page_id ? pages.get(tp.page_id) : null;
      const kind = tp?.page_id ? kinds.get(tp.page_id)?.cls : 'unknown';
      const cell = cellOf(book?.language, kind);
      // the text judged: hash recorded at check time = hash of the page's text now; or, with no hash, text untouched since
      let same = null, basis = null;
      if (page && tp?.ocr_hash) { same = contentHash(page.ocr?.data ?? '') === tp.ocr_hash; basis = 'hash'; }
      else if (page && page.ocr?.updated_at && r.checked_at) { same = new Date(page.ocr.updated_at) <= new Date(r.checked_at); basis = 'updated_at'; }
      const trDefects = (pn.defects || []).filter(K.isTranscription);
      const above = trDefects.map((d) => ({ d, s: K.aboveMinor(d) })).filter((x) => x.s.above);
      const base = { check: String(r._id), method: `${r.method_id}@${r.method_version}`, run_id: r.run_id, checked_at: r.checked_at, judge: r.reader?.model || null,
        book_id: String(r.book_id), language: book?.language ?? null, cell, kind, page_id: tp?.page_id ?? null, page_number: pn.page_number,
        ocr_model: tp?.ocr_model ?? null, ocr_source: tp?.ocr_source ?? null, ocr_prompt_version: tp?.ocr_prompt_version ?? null, text_same: same, text_basis: basis };
      bump(cell, 'pages_read');
      if (!above.length) {
        // a candidate clean pair: no transcription defect above minor on this page
        if (page && same) out.push({ ...base, role: 'clean', minor_defects: trDefects.length });
        continue;
      }
      bump(cell, 'error_pages');
      for (const { d, s } of above) {
        bump(cell, 'defects');
        const row = { ...base, role: 'error', class: d.class ?? null, grade: s.grade, grade_by: s.by, sure: s.sure, quote: d.quote ?? null, what: d.what ?? null };
        const drop = (why) => { bump(cell, `drop: ${why}`); out.push({ ...row, drop: why }); };
        if (!d.quote) { drop('no quote'); continue; }
        if (!page) { drop('page not found'); continue; }
        if (!same) { drop(same === null ? 'judged text unknown (no hash, no date)' : 'text changed since the check'); continue; }
        const script = K.scriptOf(d.quote);
        if (!script) { drop('quote has no letters'); continue; }
        let rr;
        try { rr = K.rightReading(d.quote, d.what, script); } catch (e) { drop(`no fold for script ${script}`); continue; }
        if (!rr.ok) { drop(rr.why); continue; }
        const probe = K.itemProbe(rr, page.ocr?.data ?? '', script);
        if (probe.found !== 1) { drop(probe.found === 0 ? 'quote not found in the judged text' : 'quote found more than once in the judged text'); continue; }
        bump(cell, 'items');
        out.push({ ...row, script, item: { wrong: rr.wrong, right: rr.right, core_wrong: rr.core_wrong, core_right: rr.core_right, prefix: rr.prefix, suffix: rr.suffix, how: rr.how }, probe });
      }
    }
  }
  writeGz(path.join(OUT, 'extract.jsonl.gz'), out);
  // census: per cell, error pages with ≥1 item, books with ≥1 item, books with a clean pair
  const byCell = {};
  for (const x of out) {
    const b = (byCell[x.cell] = byCell[x.cell] || { itemPages: new Set(), itemBooks: new Set(), cleanBooks: new Set() });
    if (x.item) { b.itemPages.add(x.page_id); b.itemBooks.add(x.book_id); }
    if (x.role === 'clean') b.cleanBooks.add(x.book_id);
  }
  for (const [cell, b] of Object.entries(byCell)) { census[cell] = census[cell] || {}; census[cell].item_pages = b.itemPages.size; census[cell].item_books = b.itemBooks.size; census[cell].item_books_with_clean = [...b.itemBooks].filter((x) => b.cleanBooks.has(x)).length; }
  W(path.join(OUT, 'census.json'), { at: new Date().toISOString(), rows: rows.length, census });
  const top = Object.entries(census).sort((a, b) => (b[1].error_pages || 0) - (a[1].error_pages || 0)).slice(0, 24);
  for (const [cell, v] of top) console.log(cell.padEnd(26), `error pages ${v.error_pages || 0}`, `defects ${v.defects || 0}`, `items ${v.items || 0}`, `item pages ${v.item_pages || 0}`, `books ${v.item_books || 0} (with clean ${v.item_books_with_clean || 0})`);
}

/**
 * The draw: per cell, books with an item page and a clean page from the same check, in sha256(SEED|book) order; one
 * error page per book (the one whose items are most often sure, then by hash), its clean pair (by hash). The sealed half:
 * the books whose sha256(SEED|seal|book) sorts in the lower half of the cell's drawn books.
 */
function draw() {
  const cells = (arg('cells') || 'latin-print,german-print').split(',');
  const per = Number(arg('per-cell', 150));
  const rows = readGz(path.join(OUT, 'extract.jsonl.gz'));
  const out = {};
  for (const cell of cells) {
    const items = rows.filter((r) => r.cell === cell && r.item);
    const clean = rows.filter((r) => r.cell === cell && r.role === 'clean');
    const errPages = new Set(rows.filter((r) => r.cell === cell && r.role === 'error').map((r) => r.page_id));
    const byBook = new Map();
    for (const it of items) { const b = byBook.get(it.book_id) || byBook.set(it.book_id, new Map()).get(it.book_id); (b.get(it.page_id) || b.set(it.page_id, []).get(it.page_id)).push(it); }
    const cleanBy = new Map();
    for (const p of clean) if (!errPages.has(p.page_id)) (cleanBy.get(p.book_id) || cleanBy.set(p.book_id, []).get(p.book_id)).push(p);
    const books = [...byBook.keys()].filter((b) => cleanBy.has(b)).sort((a, b) => sha(`${K.SEED}|book|${a}`).localeCompare(sha(`${K.SEED}|book|${b}`))).slice(0, per);
    const picked = books.map((b) => {
      const pages = [...byBook.get(b).entries()].sort((x, y) => (y[1].filter((i) => i.sure !== false).length - x[1].filter((i) => i.sure !== false).length) || sha(`${K.SEED}|page|${x[0]}`).localeCompare(sha(`${K.SEED}|page|${y[0]}`)));
      const [pid, its] = pages[0];
      const sameCheck = cleanBy.get(b).filter((p) => p.check === its[0].check);
      const cl = (sameCheck.length ? sameCheck : cleanBy.get(b)).sort((x, y) => sha(`${K.SEED}|clean|${x.page_id}`).localeCompare(sha(`${K.SEED}|clean|${y.page_id}`)))[0];
      return { book_id: b, page_id: pid, page_number: its[0].page_number, check: its[0].check, ocr_model: its[0].ocr_model, items: its, clean: { page_id: cl.page_id, page_number: cl.page_number, check: cl.check, ocr_model: cl.ocr_model, same_check: cl.check === its[0].check } };
    });
    const sealOrder = [...picked].sort((a, b) => sha(`${K.SEED}|seal|${a.book_id}`).localeCompare(sha(`${K.SEED}|seal|${b.book_id}`)));
    const sealed = new Set(sealOrder.slice(0, Math.floor(picked.length / 2)).map((p) => p.book_id));
    for (const p of picked) p.sealed = sealed.has(p.book_id);
    out[cell] = { books_available: [...byBook.keys()].filter((b) => cleanBy.has(b)).length, picked };
    console.log(`${cell}: ${out[cell].books_available} books with an item page and a clean page; drew ${picked.length} (${sealed.size} sealed); ${picked.reduce((a, p) => a + p.items.length, 0)} items`);
  }
  W(path.join(OUT, 'draw.json'), { seed: K.SEED, at: new Date().toISOString(), per_cell: per, cells: out });
}

/** The drawn pages' images (error and clean), as the OCR lanes resolve them (getPageSource), into $OUT/img/<page_id>.jpg. */
async function images() {
  const d = J(path.join(OUT, 'draw.json'));
  const ids = Object.values(d.cells).flatMap((c) => c.picked.flatMap((p) => [p.page_id, p.clean.page_id]));
  const dir = path.join(OUT, 'img'); fs.mkdirSync(dir, { recursive: true });
  const { c, db } = await mongo();
  const { getPageSource } = await import('../../lib/page-image-url.mjs');
  const { fetchMindingErara } = await import('../../lib/erara-fetch.mjs');
  const ps = await db.collection('pages').find({ id: { $in: ids } }, { projection: { _id: 0, id: 1, archived_photo: 1, cropped_photo: 1, split_from_spread: 1, photo: 1, enhanced_photo: 1, photo_original: 1 } }).toArray();
  await c.close();
  let got = 0, failed = [];
  for (const p of ps) {
    const f = path.join(dir, `${p.id}.jpg`);
    if (fs.existsSync(f)) { got++; continue; }
    const src = getPageSource(p);
    if (!src) { failed.push([p.id, 'no source']); continue; }
    try { const r = await fetchMindingErara(src); if (!r.ok) { failed.push([p.id, `HTTP ${r.status}`]); continue; } fs.writeFileSync(f, Buffer.from(await r.arrayBuffer())); got++; } catch (e) { failed.push([p.id, String(e.message).slice(0, 80)]); }
  }
  W(path.join(OUT, 'images.json'), { got, failed });
  console.log(`images: ${got}/${ids.length}; failed ${failed.length}`, failed.slice(0, 5));
}

/**
 * The validation run's pages: per cell, OPEN-half books only, among the pages sent to settling, --err error pages and
 * --clean clean pages (each from a different book). In a cell where some errors were written by an engine a
 * subscription reaches (gemini-3.8-flash-low through agy), up to half the error pages are those, so the arm that wrote
 * the error can be re-run fresh on them. Chosen before the settling answers are read: an item disputed later just drops
 * out of scoring. → $OUT/candidates.json and $OUT/candidate-page-ids.json (the readers' --page-ids-file).
 */
function candidates() {
  const d = J(path.join(OUT, 'draw.json'));
  const plan = JSON.parse(arg('plan', '{"latin-print":150,"german-print":75,"chinese-manuscript":75}'));
  const nErr = Number(arg('err', 35)), nClean = Number(arg('clean', 15));
  const REACHABLE = new Set(['gemini-3.8-flash-low']);
  const out = {};
  for (const [cell, n] of Object.entries(plan)) {
    const open = d.cells[cell].picked.slice(0, n).filter((p) => !p.sealed);
    const own = open.filter((p) => REACHABLE.has(p.ocr_model)).slice(0, Math.floor(nErr / 2));
    const rest = open.filter((p) => !own.includes(p)).slice(0, nErr - own.length);
    const err = [...own, ...rest];
    const errBooks = new Set(err.map((p) => p.book_id));
    // clean pages: from books not already giving an error page first (one page per book), then from those
    const cleanFrom = [...open.filter((p) => !errBooks.has(p.book_id)), ...err];
    const clean = cleanFrom.slice(0, nClean).map((p) => ({ ...p.clean, book_id: p.book_id }));
    out[cell] = { error_pages: err.map((p) => ({ page_id: p.page_id, book_id: p.book_id, ocr_model: p.ocr_model })), clean_pages: clean };
    console.log(`${cell}: ${err.length} error pages (${own.length} written by a reachable engine), ${clean.length} clean pages, from ${open.length} open pages`);
  }
  const ids = Object.values(out).flatMap((c) => [...c.error_pages.map((p) => p.page_id), ...c.clean_pages.map((p) => p.page_id)]);
  W(path.join(OUT, 'candidates.json'), { at: new Date().toISOString(), plan, cells: out });
  W(path.join(OUT, 'candidate-page-ids.json'), ids);
  console.log(`${ids.length} pages`);
}

/**
 * The committed set, stored the way test-set-264 is (scripts/eval/dataset/, which the public mirror leaves out):
 *   items.jsonl   one row per item on every drawn error page: ids, cell, the reserve (sealed) flag, class, grade, the
 *                 short readings, the probe the scorer uses, and its settling status (`settle`, the one field a later
 *                 settling round may change; items not yet sent are `unread` with the reason)
 *   clean.jsonl   the clean pair pages, with the judged text the new-errors measure compares against
 *   meta.json     seed, rules, counts, and the sha256 the unit test pins (rows without `settle`)
 * Needs extract, draw and settle.mjs settle. Re-running after a later settling round only changes `settle`.
 */
function seal() {
  const d = J(path.join(OUT, 'draw.json'));
  const S = fs.existsSync(path.join(OUT, 'settle-items.json')) ? new Map(J(path.join(OUT, 'settle-items.json')).map((x) => [x.key, x])) : new Map();
  const T = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(OUT, 'texts.json.gz'))));
  const items = [], clean = [];
  for (const [cell, c] of Object.entries(d.cells)) {
    for (const p of c.picked) {
      p.items.forEach((it, j) => {
        const id = `${p.page_id}:${j}`, s = S.get(id);
        const settleRow = s && (s.status !== 'unread' || s.agy_status) ? { status: s.status, why: s.why ?? null, prints: s.prints ?? null, ...(s.agy_status ? { agy_status: s.agy_status, agy_why: s.agy_why } : {}) } : { status: 'unread', why: s?.why || (j >= 8 ? 'more than 8 items on the page: not sent' : 'not sent yet (agy cap; after the 2026-12-03 reset)') };
        items.push({ id, cell, book_id: p.book_id, page_id: p.page_id, page_number: p.page_number, reserve: p.sealed, script: it.script, kind: it.kind, class: it.class, grade: it.grade, sure: it.sure ?? null, ocr_model: it.ocr_model, wrong: it.item.core_wrong, right: it.item.core_right, probe: it.probe, settle: settleRow });
      });
      const cp = p.clean, text = T[cp.page_id];
      clean.push({ page_id: cp.page_id, cell, book_id: p.book_id, page_number: cp.page_number, reserve: p.sealed, script: p.items[0].script, ocr_model: cp.ocr_model, same_check: cp.same_check, text: text ?? null });
    }
  }
  const frozen = (rows) => rows.map(({ settle: _s, ...r }) => JSON.stringify(r)).join('\n');
  const body = frozen(items) + '\n--\n' + clean.map((r) => JSON.stringify(r)).join('\n');
  fs.mkdirSync(DATASET, { recursive: true });
  fs.writeFileSync(path.join(DATASET, 'items.jsonl'), items.map((r) => JSON.stringify(r)).join('\n') + '\n');
  fs.writeFileSync(path.join(DATASET, 'clean.jsonl'), clean.map((r) => JSON.stringify(r)).join('\n') + '\n');
  const count = (f) => Object.fromEntries(Object.keys(d.cells).map((cell) => [cell, f(cell)]));
  const meta = {
    issue: 1382, seed: K.SEED, drawn_at: d.at, sealed_at: new Date().toISOString(), rows_sha256: sha(body), items: items.length, clean_pages: clean.length,
    per_cell: count((cell) => { const its = items.filter((x) => x.cell === cell); return { pages: d.cells[cell].picked.length, sealed_pages: d.cells[cell].picked.filter((p) => p.sealed).length, items: its.length, settled: its.filter((x) => x.settle.status === 'settled').length, disputed: its.filter((x) => x.settle.status === 'disputed').length, unread: its.filter((x) => x.settle.status === 'unread').length }; }),
    rules: {
      items: 'book_checks transcription defects graded above minor (severity_v2 critical/major; legacy wrong_text/misleads), with a stated right reading, whose quote is found exactly once in the judged text (the text the check read: contentHash = text_provenance ocr_hash)',
      draw: 'per cell, books with an item page and a clean page, in sha256(seed|book|id) order; one error page per book (most sure items, then by hash) and its clean pair from the same check where possible',
      reserve: 'the half of each cell\'s drawn books with the smallest sha256(seed|seal|book id): never printed item by item, scored with --half=sealed for decisions only',
      settle: 'a second model family (agy gemini-3.8-flash-low) reads the page image at the spot, blind to which reading the check called right (X/Y in seeded order), with planted controls; settled = it names the right reading',
    },
  };
  W(path.join(DATASET, 'meta.json'), meta);
  console.log(`sealed ${items.length} items, ${clean.length} clean pages, sha256 ${meta.rows_sha256}`);
  console.log(JSON.stringify(meta.per_cell));
}

const STAGES = { extract, draw, images, candidates, seal };
if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const st = process.argv[2];
  if (!STAGES[st]) { console.error(`stages: ${Object.keys(STAGES).join(' | ')}`); process.exit(2); }
  await STAGES[st]();
}
