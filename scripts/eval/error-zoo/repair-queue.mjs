#!/usr/bin/env node
/**
 * PRIOR ART: scripts/batch/ocr-convergence/driver.mjs `select` (picks pages to re-read by readership, not by findings),
 * scripts/lib/router-binding.mjs (loadCurrentTable / boundRoute: the live route per cell, used here unchanged), and
 * scripts/eval/error-zoo/repair-pilot/select.mjs (one cell, one route, for the pilot). Nothing turns the audits'
 * findings into a repair queue across cells: flagged pages sat untouched (#8632). This builds that queue. Read-only:
 * it writes a file, never a page.
 *
 *   node --env-file=… scripts/eval/error-zoo/repair-queue.mjs --labels=labels.jsonl --out=queue.json
 *
 * One row per page with a serious OCR-stage finding (or wrong leaf) on text unchanged since the judgment, served:
 *   cell        router cell id, `<language>-<engine>/<script>` (router-binding.mjs naming)
 *   route       the cell's bound route in the live router table, or null
 *   evidence    readers and families that flagged it; confirmed = two model families flagged the same page
 *   status      queued            confirmed, the cell has a route, nothing blocks a repair
 *               needs-second-read one family flagged it; a reader of the other family must agree first
 *               not-confirmed     the other family's second read, on the same text, found no serious OCR error
 *               no-route          the cell binds no route (HOLD, UNTESTED, planned, or no such cell)
 *               deferred          book held or in a translate lane (the lane would re-translate at once)
 *               skip              human-edited or manual text: never re-read for a write
 *
 * Routing (v3#627):
 *   form        a page whose script_type is unknown takes the book's form (formOf: print | manuscript) before the
 *               router lookup, so `latin-flash3/unknown` reads as latin-flash3/print or /manuscript; the /unknown row
 *               is used only when the form's row does not exist. `form_from` says which.
 *   floor_fail  the finding is invented or wrong-leaf text (kind confabulation | wrong_leaf; rules.json hard_floor).
 *               The stored text already fails the floor, so in a cell with NO measured route (no row, UNTESTED, or a
 *               HOLD for lack of verdicts) the page goes to agy, per routing.md "an untested cell gets agy"
 *               (route_basis `untested-gets-agy`). A cell whose agy route is measured to fail the floor, a HOLD for any
 *               other reason, `held` (a decision) and `planned` keep no route (#360).
 *   repair hold a book held FOR repair (hold-reasons.mjs REPAIR_HOLD_REASONS: its wrong-leaf pages were contained) is
 *               not deferred: the repair is what the hold waits for.
 */
import { MongoClient } from 'mongodb';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { loadCurrentTable, boundRoute } from '../../lib/router-binding.mjs';
import { translationLaneReason } from '../../batch/ocr-convergence/lib.mjs';
import { formOf } from '../../maintenance/book-check-priority.mjs';
import { kindOfFinding } from '../../lib/review-vocabulary.mjs';
import { isRepairHold } from '../../lib/hold-reasons.mjs';
import { ocrCriticalErrors } from '../../lib/severity-rubric.mjs';
import { AGY_BULK_HISTORY } from '../../lib/agy-bulk-model.mjs';

export const PREFIX = { Latin: 'latin', German: 'german', French: 'french', Italian: 'italian', Greek: 'greek', Hebrew: 'hebrew', Arabic: 'arabic', Chinese: 'chinese', 'Classical Chinese': 'chinese', Sanskrit: 'sanskrit', Russian: 'russian', Spanish: 'spanish', English: 'english', Tibetan: 'tibetan', Dutch: 'dutch', Japanese: 'japanese', Korean: 'korean', Persian: 'persian', Syriac: 'syriac' };
// An agy bulk model's read (3.8 Flash low, Gemini 4 Hydrogen low since v3 #1472) files under the flash3 cells, as 3.8 Flash
// low always did by its name: without it a Hydrogen page flagged after a re-read (#1827) or a first read had no cell, no
// route and no Opus repair (status no-route).
export const engineOf = (m) => { m = (m || '').toLowerCase(); if (!m) return null; if (m.includes('lite')) return 'lite'; if (AGY_BULK_HISTORY.includes(m)) return 'flash3'; if (m.includes('paddle')) return 'paddle'; if (m.includes('yigdzin') || m.includes('bdrc')) return 'yigdzin'; if (/gemini-3/.test(m) && m.includes('flash')) return 'flash3'; if (m.includes('opus') || m.includes('claude')) return 'opus'; return null; };
export const scriptOf = (s) => (s === 'printed' ? 'print' : s === 'handwritten' ? 'manuscript' : 'unknown');
/** The book's form as a router script: formOf() says ms | print. */
export const formScript = (book) => (formOf(book || {}) === 'ms' ? 'manuscript' : 'print');

/**
 * The router cell of a page: { cell, row, form_from }. A page whose script_type is unknown takes the book's form
 * (v3#627: on 2026-11-16, 254 of the 281 rows with no decision were latin-flash3/unknown); the /unknown row is the
 * fallback when the form has no row. form_from: 'page' (script_type), 'book' (formOf), or 'unknown' (neither had a row).
 */
export function cellFor(lang, model, script, book, table) {
  const pre = PREFIX[lang], eng = engineOf(model), pageSc = scriptOf(script);
  const scripts = pageSc === 'unknown' ? [[formScript(book), 'book'], ['unknown', 'unknown']] : [[pageSc, 'page']];
  if (!pre || !eng) {
    const [sc, from] = scripts[0];
    return { cell: `${pre || String(lang || '?').toLowerCase()}-${eng || 'other'}/${sc}`, row: null, form_from: from };
  }
  for (const [sc, from] of scripts) {
    for (const id of [`${pre}-${eng}/${sc}`, pre === 'chinese' ? `zh-${eng}/${sc}` : null, eng === 'yigdzin' ? `tibetan-yigdzin/${sc}` : null].filter(Boolean)) {
      const row = table.rows.get(id); if (row) return { cell: id, row, form_from: from };
    }
  }
  return { cell: `${pre}-${eng}/${scripts[0][0]}`, row: null, form_from: scripts[0][1] };
}

/** Invented or wrong-leaf text (rules.json hard_floor classes O1, O2, I1, I2, I6, T14 are these two kinds). */
export const FLOOR_KINDS = Object.freeze(['confabulation', 'wrong_leaf']);
export const failsFloor = (errors) => (errors || []).some((e) => FLOOR_KINDS.includes(kindOfFinding(e)));
/** The plainest agy route: a fresh read, not a correction of the stored text (that text is another leaf's). */
export const AGY_FIRST_READ = 'agy-flash-low-read';
/** Languages routing.md keeps off Gemini whatever the cell (Syriac: it recites the printed edition, #4883). */
export const NEVER_AGY = new Set(['syriac']);
const UNMEASURED = /^UNTESTED|^HOLD \((?:k\/n: )?(?:the live route .* has no defect verdicts(?: \(\d+ books\))?|[a-z]+: < \d+ pages a route|manuscript: the defect rates are not split by script type)\)$/;

/**
 * Why a cell is measured to fail on agy (it keeps HOLD, #360), or null: a row whose agy route the hard floor blocks
 * (build.py hard_floor_blocked / a route's hard_floor_block, in builds from 2026-11-02), or a decision naming the floor.
 */
export function agyFloorBlock(row) {
  if (!row) return null;
  const isAgy = (id) => /agy/.test(String(id));
  const blocked = [...(row.hard_floor_blocked || []), ...(row.routes || []).filter((r) => r.hard_floor_block).map((r) => r.id)].filter(isAgy);
  if (blocked.length) return `agy route(s) blocked by the hard floor: ${[...new Set(blocked)].join(', ')}`;
  if (/hard floor/i.test(row.decision || '')) return `decision: ${row.decision}`;
  return null;
}

/**
 * The route for a page whose finding fails the floor, in a cell that binds none: { route, route_basis } or null.
 * Only where the cell has NO measured route: no row (a recognised language), UNTESTED, or a HOLD for want of verdicts.
 * `held`, `planned`, keep_live, any other HOLD, and a cell whose agy route failed the floor stay without a route.
 */
export function floorFailRoute(cell, row, { keepLive = {} } = {}) {
  const lang = String(cell).split('-')[0];
  if (NEVER_AGY.has(lang) || keepLive[cell] || agyFloorBlock(row)) return null;
  if (row && !UNMEASURED.test(String(row.decision || ''))) return null;
  if (!row && !Object.values(PREFIX).includes(lang)) return null;
  return { route: AGY_FIRST_READ, route_basis: 'untested-gets-agy' };
}

/** Why the queue waits on this book, or null. A book held FOR repair (its wrong-leaf pages contained) does not wait. */
export function deferReason(book) {
  if (isRepairHold(book?.pipeline_auto?.hold?.reason)) return null;
  return translationLaneReason(book);
}

/** One queue row's status, from the page, its book, the route and the families that flagged it. */
export function statusFor({ page, book, route, confirmed, secondRead }) {
  if (page.ocr?.edited_by || page.ocr?.source === 'manual') return 'skip';
  if (deferReason(book)) return 'deferred';
  if (!route) return 'no-route';
  return confirmed ? 'queued' : secondRead && !secondRead.serious_ocr ? 'not-confirmed' : 'needs-second-read';
}

/** Route and status of one flagged page (pure; main() and the tests call it). */
export function routeRow({ p, d, b, table, sr = null, keepLive = {} }) {
  const { cell, row, form_from } = cellFor(String(b.language || '').trim(), d.ocr?.model, d.script_type, b, table);
  let route = row ? boundRoute(row) : null, route_basis = route ? 'bound' : null;
  // A bound route that is just the engine that made the page (`lite` on a lite read) keeps the text: not a repair.
  if (route && !route.includes('>') && engineOf(route) && engineOf(route) === engineOf(d.ocr?.model)) { route = null; route_basis = null; }
  const floor_fail = p.floor_fail === true;
  if (!route && floor_fail) ({ route, route_basis } = floorFailRoute(cell, row, { keepLive }) ?? { route: null, route_basis: null });
  if (sr?.serious_ocr) p.families.add(sr.family);
  // Two MODEL families: a lane judge or person counted as 'other' does not stand in for the second family.
  const confirmed = p.families.has('claude') && p.families.has('gemini');
  const status = statusFor({ page: d, book: b, route, confirmed, secondRead: sr });
  return { cell, form_from, decision: row?.decision ?? null, route, route_basis, floor_fail, status };
}

/**
 * The rows the weekly Gemini second read takes (second-read.mjs build): `needs-second-read` rows that only Claude
 * flagged, at most `max`. Pages flagged with two or more distinct serious classes go first, then the most-read books
 * (the queue's own order). On the 187 second reads on file (2026-11-16 to 11-30), a page with 2+ classes was confirmed
 * 56/105 times and a one-class page 10/82, every week the same way round; readership alone points away from
 * confirmation (AUC 0.35). A one-class page is not dropped: it waits until the 2+ rows run out
 * (scripts/eval/experiments/2026-12-09-second-read-order-8632.md).
 */
export function secondReadPick(rows, max = 80) {
  const multi = (r) => ((r.classes || []).length >= 2 ? 1 : 0);
  return rows
    .filter((r) => r.status === 'needs-second-read' && r.families.length === 1 && r.families[0] === 'claude')
    .map((r, i) => [r, i])
    .sort(([a, i], [b, j]) => (multi(b) - multi(a)) || (i - j))
    .slice(0, max)
    .map(([r]) => r);
}

const family = (reader) => (/gemini/i.test(reader || '') ? 'gemini' : /claude|opus|sonnet/i.test(reader || '') ? 'claude' : 'other');

/** Flagged pages from the label ledger's lines: one entry per page with a fresh, served, serious OCR or wrong-leaf finding. */
export function flaggedPages(lines) {
  const pages = new Map();
  for (const l of lines) {
    if (!l.trim()) continue; const r = JSON.parse(l);
    if (r.positive_only || r.stale || r.exposure !== 'served' || !r.page_id) continue;
    // #656: a book_checks page is selected on its critical transcription defects (severity_v2; an old wrong_text where
    // a defect has no grade yet) and its break / wrong-leaf findings, no longer on everything the check called serious.
    // Other sources keep the old serious rule (ocrCriticalErrors, scripts/lib/severity-rubric.mjs).
    const ser = ocrCriticalErrors(r);
    if (!ser.length) continue;
    const p = pages.get(r.page_id) || { page_id: r.page_id, book_id: r.book_id, page_number: r.page_number, readers: new Set(), families: new Set(), methods: new Set(), classes: new Set(), critical_by: new Set(), floor_fail: false };
    p.readers.add(r.reader); p.families.add(family(r.reader)); p.methods.add(r.method);
    for (const e of ser) { if (e.class) p.classes.add(e.class); p.critical_by.add(e.critical_by); }
    if (failsFloor(ser)) p.floor_fail = true;
    pages.set(r.page_id, p);
  }
  return pages;
}

export const BOOK_PROJECTION = { id: 1, language: 1, slug: 1, title: 1, published: 1, 'image_source.provider': 1, read_count: 1, pages_ocr: 1, pages_blank: 1, pages_translated: 1, pipeline_auto: 1 };

async function main() {
  const arg = (n, d) => process.argv.find((a) => a.startsWith(`--${n}=`))?.split('=').slice(1).join('=') ?? d;
  const LABELS = arg('labels'), OUT = arg('out'), SECOND = arg('second-reads');
  if (!LABELS || !OUT) { console.error('usage: repair-queue.mjs --labels=FILE --out=FILE [--second-reads=FILE]'); process.exit(2); }
  // --second-reads=FILE[,FILE] (second-read.mjs confirm --ledger; later files win): the latest verdict per page and text hash. A verdict counts only
  // while the page holds the text it was given on, so a re-read page is second-read again.
  const secondReads = new Map();
  let badLines = 0;
  for (const f of (SECOND || '').split(',').filter((f) => f && fs.existsSync(f))) for (const l of fs.readFileSync(f, 'utf8').split('\n')) {
    if (!l.trim()) continue;
    let v; try { v = JSON.parse(l); } catch { badLines++; continue; }   // a half-written append must not stop the week
    if (v.page_id && v.ocr_sha256 && v.family) secondReads.set(`${v.page_id}:${v.ocr_sha256}`, v);
  }
  if (badLines) console.log(`second-read ledger: ${badLines} unreadable line(s) skipped`);
  const secondReadPages = new Set([...secondReads.values()].map((v) => v.page_id));

  const pages = flaggedPages(fs.readFileSync(LABELS, 'utf8').split('\n'));
  console.log('pages with a fresh serious OCR finding:', pages.size);

  const table = loadCurrentTable();
  const rules = JSON.parse(fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'estimator', 'router-table', 'rules.json'), 'utf8'));
  const keepLive = rules.menu?.keep_live || {};

  const client = new MongoClient(process.env.MONGODB_URI); await client.connect();
  const db = client.db('bookstore');
  const ids = [...pages.keys()];
  const live = new Map();
  for (let i = 0; i < ids.length; i += 1000) for (const d of await db.collection('pages').find({ id: { $in: ids.slice(i, i + 1000) } }, { projection: { id: 1, book_id: 1, script_type: 1, 'ocr.model': 1, 'ocr.source': 1, 'ocr.edited_by': 1, read_count: 1 } }).toArray()) live.set(d.id, d);
  // The text, to hash, only for pages with a second read on file (not every labelled page).
  const textSha = new Map();
  const srIds = ids.filter((id) => secondReadPages.has(id));
  for (let i = 0; i < srIds.length; i += 500) for (const d of await db.collection('pages').find({ id: { $in: srIds.slice(i, i + 500) } }, { projection: { id: 1, 'ocr.data': 1 } }).toArray()) textSha.set(d.id, crypto.createHash('sha256').update(String(d.ocr?.data ?? '')).digest('hex'));
  const bids = [...new Set([...live.values()].map((d) => d.book_id))];
  const books = new Map();
  for (let i = 0; i < bids.length; i += 500) for (const b of await db.collection('books').find({ id: { $in: bids.slice(i, i + 500) } }, { projection: BOOK_PROJECTION }).toArray()) books.set(b.id, b);
  await client.close();

  const rows = [];
  for (const p of pages.values()) {
    const d = live.get(p.page_id); if (!d) continue;
    const b = books.get(d.book_id) || {};
    // A second read on the text the page still holds: the second family's verdict (--second-reads).
    const sr = textSha.has(p.page_id) ? secondReads.get(`${p.page_id}:${textSha.get(p.page_id)}`) : null;
    const r = routeRow({ p, d, b, table, sr, keepLive });
    rows.push({ page_id: p.page_id, book_id: d.book_id, slug: b.slug, page_number: p.page_number, language: b.language, ocr_model: d.ocr?.model ?? null, script: d.script_type ?? null,
      cell: r.cell, form_from: r.form_from, decision: r.decision, route: r.route, route_basis: r.route_basis, floor_fail: r.floor_fail, status: r.status,
      families: [...p.families], methods: [...p.methods], classes: [...p.classes], critical_by: [...p.critical_by], ...(sr && { second_read: { reader: sr.reader, family: sr.family, serious_ocr: sr.serious_ocr, run: sr.run } }), page_reads: d.read_count ?? 0, book_reads: b.read_count ?? 0 });
  }
  rows.sort((a, b) => (b.book_reads - a.book_reads) || (b.page_reads - a.page_reads));
  const by = (k) => rows.reduce((m, r) => ((m[r[k]] = (m[r[k]] || 0) + 1), m), {});
  const byCell = {}; for (const r of rows) { const c = (byCell[r.cell] ||= { route: r.route, decision: r.decision, statuses: {} }); c.statuses[r.status] = (c.statuses[r.status] || 0) + 1; }
  fs.writeFileSync(OUT, JSON.stringify({ built_at: new Date().toISOString(), router_table: table.name, n: rows.length, by_status: by('status'), by_route_basis: by('route_basis'), by_cell: byCell, rows }, null, 1));
  console.log(JSON.stringify(by('status')));
  for (const [c, v] of Object.entries(byCell).sort((a, b) => Object.values(b[1].statuses).reduce((x, y) => x + y, 0) - Object.values(a[1].statuses).reduce((x, y) => x + y, 0)).slice(0, 14)) console.log(`  ${c.padEnd(26)} route ${String(v.route).padEnd(24)} ${JSON.stringify(v.statuses)}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
