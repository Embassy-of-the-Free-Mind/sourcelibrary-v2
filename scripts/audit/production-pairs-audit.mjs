#!/usr/bin/env node
// PRIOR ART: scripts/eval/route-evidence.mjs export — rates the pairs that were judged, never counts the books that got
// none; scripts/audit/cell-fill.mjs — fills router cells from the eval sets, not from the lanes' new books;
// scripts/lib/production-pairs.mjs — assigns the pairs and has no check of its own. None says a cell went unpaired.
/**
 * PRODUCTION PAIRS WEEKLY AUDIT (v3 #1381). Fails loudly when a cell that has an admitted challenger and new books got
 * no pairs in the window (default 14 days). Read-only: it writes nothing to Mongo.
 *
 * New books come from the lanes' own stamps, not from the pair assignments, so a hook that never ran still shows:
 *   ocr          pages first read by the first-read lane (ocr.engine.run.reason "#7701 first-read lane"), the book's cell
 *                as the lane computes it (router-binding servedByFirstRead on firstReadLanguage);
 *   translation  pages first translated by the first-read frame (translation.engine.run.reason "#380 first-read
 *                translation: row <id>"), the routing row named in that reason.
 * For each (function, cell) with an admitted challenger (production-pairs.json challengers): new books, books with a
 * stored assignment of the experiment, drawn books, paired pages, pages whose served text carries the live arm's stamp
 * (engine.run.experiment), and how many of those the judge has read (lane_judge_verdicts test.id pp:<exp>:<fn>).
 *
 * A cell FAILS when it had new books and no live-stamped paired page, and either no book got an assignment at all (the
 * hook did not run) or the chance of drawing no book at the cell's weight is under 5% ((1 - w)^n). A cell at a low
 * weight with a handful of books is expected to draw none and is reported, not failed.
 *
 * The window starts at the later of now - --days and `enabled_at` in production-pairs.json (books read before the
 * switch-on cannot carry pairs). With `enabled: false` it reports "off" and passes, unless --assume-enabled.
 *
 * Usage:
 *   node --env-file=.env.production.local scripts/audit/production-pairs-audit.mjs [--days=14] [--alarm] [--json=FILE]
 *     --alarm            on a failure, send one alarm through scripts/lib/ntfy-send.mjs ntfyPost (logged to alarms.jsonl)
 *     --assume-enabled   audit as if the config were on (a test of the alarm path on real data while pairs are off)
 *     --flow-only        only the two flow checks (flowVerdict, v3 #1549): pairs drawn but not stamped in 24 h, stamped
 *                        but not judged in 48 h. Every run does them first; --flow-only stops there.
 * Exit 1 when a cell or a flow check fails. .github/workflows/production-pairs-audit.yml: the whole audit weekly, the
 * flow checks daily.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { withMongo } from '../lib/mongo.mjs';
import { loadPairsConfig, challengerFor, cellOpen, cellWeight, loadPairsTable, PAIR_FUNCTIONS, pairTestId } from '../lib/production-pairs.mjs';
import { verdictQuery } from '../eval/lib/judge-rows.mjs';

const arg = (k) => process.argv.find((a) => a.startsWith(`--${k}=`))?.split('=').slice(1).join('=');
const has = (k) => process.argv.includes(`--${k}`);

export const OCR_REASON = /^#7701 first-read lane/;
export const TR_REASON = /^#380 first-read translation: row ([^,\s]+)/;
export const FIELD = Object.freeze({ ocr: 'ocr', translation: 'translation' });
/** Below this chance of drawing no book, a cell with no pairs is a failure rather than bad luck. */
export const P_NONE_FAIL = 0.05;

/**
 * The verdict on one cell, pure. c: { fn, cell, weight, new_books, assigned, drawn, paired_pages, stamped, judged }.
 * Returns { status: 'ok' | 'fail' | 'expected-none' | 'no-new-books', why, p_none }.
 */
export function cellVerdict(c) {
  if (!c.new_books) return { status: 'no-new-books', why: 'no new books in the window', p_none: null };
  const n = c.assigned || c.new_books;
  const p_none = Math.pow(1 - (c.weight ?? 1), n);
  if (c.stamped > 0) return { status: 'ok', why: `${c.stamped} live-stamped paired page(s)`, p_none };
  if (!c.assigned) return { status: 'fail', why: `${c.new_books} new book(s) and not one assignment: the lane hook did not run`, p_none };
  // A drawn book whose paired pages are not read yet (a first read goes in chunks) is not a failure until one is.
  if (c.drawn > 0 && c.read_paired > 0) return { status: 'fail', why: `${c.drawn} book(s) drawn, ${c.read_paired} of ${c.paired_pages} paired pages read, and none carries the live arm's stamp`, p_none };
  if (c.drawn > 0) return { status: 'pending', why: `${c.drawn} book(s) drawn; none of the ${c.paired_pages} paired pages read yet`, p_none };
  if (p_none < P_NONE_FAIL) return { status: 'fail', why: `${c.assigned} assignment(s) at weight ${c.weight} drew no book (chance ${p_none.toExponential(1)})`, p_none };
  return { status: 'expected-none', why: `${c.assigned} assignment(s) at weight ${c.weight}: no draw has chance ${p_none.toFixed(2)}`, p_none };
}

/**
 * FLOW (v3 #1549): the pairs drew and read for two days and none was judged, and nobody was told. Two checks per
 * function, pure. f: { fn, read_24h, stamped_24h, challenger_checked, challenger_kept, stamped_48h, unjudged_48h,
 * verdicts_48h }, over the drawn assignments made since the window opened:
 *   unstamped  paired pages read more than 24 h after their book was drawn, and none carries the live arm's stamp, or
 *              (where R2 is readable) none of a sample has a kept challenger read: the pairs are drawn but not paired;
 *   unjudged   paired pages stamped by the live arm, drawn more than 48 h ago and still unjudged, and not one challenger
 *              verdict written in the last 48 h: the judge is not running.
 * Returns [{ check, status: 'ok' | 'fail' | 'idle', why }].
 */
export function flowVerdict(f) {
  const out = [];
  if (!f.read_24h) out.push({ check: 'unstamped', status: 'idle', why: 'no paired page drawn over 24 h ago has been read' });
  else if (!f.stamped_24h) out.push({ check: 'unstamped', status: 'fail', why: `${f.read_24h} paired page(s) read over 24 h after the draw, none carries the live arm's stamp` });
  else if (f.challenger_checked > 0 && !f.challenger_kept) out.push({ check: 'unstamped', status: 'fail', why: `${f.stamped_24h} live-stamped paired page(s), none of ${f.challenger_checked} checked has a kept challenger read` });
  else out.push({ check: 'unstamped', status: 'ok', why: `${f.stamped_24h} of ${f.read_24h} live-stamped; challenger ${f.challenger_checked == null ? 'not checked (no R2 credentials)' : `${f.challenger_kept}/${f.challenger_checked} kept`}` });
  if (!f.unjudged_48h) out.push({ check: 'unjudged', status: 'ok', why: `no stamped pair waits over 48 h; ${f.verdicts_48h} verdict row(s) in 48 h` });
  else if (!f.verdicts_48h) out.push({ check: 'unjudged', status: 'fail', why: `${f.unjudged_48h} stamped paired page(s) drawn over 48 h ago wait for the judge, and no challenger verdict in 48 h` });
  else out.push({ check: 'unjudged', status: 'ok', why: `${f.unjudged_48h} waiting over 48 h, but the judge wrote ${f.verdicts_48h} row(s) in 48 h` });
  return out.map((x) => ({ fn: f.fn, ...x }));
}

/** The flow numbers for one function (see flowVerdict), read-only. `reads` is candidate-reads experimentReads or null. */
export async function flowNumbers(db, cfg, fn, since, { now = new Date(), reads = null, sample = 20 } = {}) {
  const exp = cfg.experiment, f = FIELD[fn];
  const h24 = new Date(now - 864e5), h48 = new Date(now - 2 * 864e5);
  const books = await db.collection('books').find({ [`production_pairs.${fn}.experiment`]: exp, [`production_pairs.${fn}.drawn`]: true, [`production_pairs.${fn}.at`]: { $gte: since, $lte: h24 } },
    { projection: { _id: 0, id: 1, [`production_pairs.${fn}`]: 1 } }).toArray();
  const at = new Map(), bookOf = new Map();
  for (const b of books) for (const id of b.production_pairs[fn].pages ?? []) { at.set(id, new Date(b.production_pairs[fn].at)); bookOf.set(id, b.id); }
  const ids = [...at.keys()];
  const pages = [];
  for (let i = 0; i < ids.length; i += 2000) pages.push(...await db.collection('pages').find({ id: { $in: ids.slice(i, i + 2000) }, [`${f}.updated_at`]: { $exists: true } }, { projection: { _id: 0, id: 1, [`${f}.engine.run.experiment`]: 1 } }).toArray());
  const stamped = pages.filter((p) => { const s = p[f]?.engine?.run?.experiment; return s?.id === exp && s.arm === 'live' && s.page_id === p.id; }).map((p) => p.id);
  let challenger_checked = null, challenger_kept = 0;
  if (reads && stamped.length) {
    challenger_checked = 0;
    for (const id of stamped.slice(0, sample)) { challenger_checked++; if ((await reads(bookOf.get(id), f, [id], exp, 'challenger')).length) challenger_kept++; }
  }
  const old = stamped.filter((id) => at.get(id) <= h48);
  const judged = new Set(old.length ? await db.collection('lane_judge_verdicts').distinct('page_id', verdictQuery({ 'test.id': pairTestId(exp, fn), 'test.arm': 'challenger', page_id: { $in: old } }, { tests: 'only' })) : []);
  const verdicts_48h = await db.collection('lane_judge_verdicts').countDocuments(verdictQuery({ 'test.id': pairTestId(exp, fn), 'test.arm': 'challenger', 'test.judged_at': { $gte: h48 } }, { tests: 'only' }));
  return { fn, read_24h: pages.length, stamped_24h: stamped.length, challenger_checked, challenger_kept, stamped_48h: old.length, unjudged_48h: old.filter((id) => !judged.has(id)).length, verdicts_48h };
}

/** The text of the alarm for the failing cells (title, body). */
export function alarmText(fails, { experiment, since, days }) {
  const title = `Production pairs: ${fails.length} cell(s) got no pairs in ${days} days`;
  const body = [
    `${experiment}, since ${since.toISOString().slice(0, 10)} (v3 #1381):`,
    ...fails.map((c) => `- ${c.fn} ${c.cell}: ${c.verdict.why}`),
    'Run: node --env-file=.env.production.local scripts/audit/production-pairs-audit.mjs',
  ].join('\n');
  return { title, body };
}

async function ocrBooks(db, since) {
  const rows = await db.collection('pages').aggregate([
    { $match: { 'ocr.updated_at': { $gte: since }, 'ocr.engine.run.reason': OCR_REASON } },
    { $group: { _id: '$book_id' } },
  ], { allowDiskUse: true }).toArray();
  return rows.map((r) => ({ book_id: r._id, cell: null }));
}

async function translationBooks(db, since) {
  const rows = await db.collection('pages').aggregate([
    { $match: { 'translation.updated_at': { $gte: since }, 'translation.engine.run.reason': TR_REASON } },
    { $group: { _id: { b: '$book_id', r: '$translation.engine.run.reason' } } },
  ], { allowDiskUse: true }).toArray();
  const out = new Map();
  for (const r of rows) { const cell = TR_REASON.exec(r._id.r)?.[1]; if (cell && !out.has(r._id.b)) out.set(r._id.b, { book_id: r._id.b, cell }); }
  return [...out.values()];
}

async function main() {
  const cfg = loadPairsConfig();
  const days = Number(arg('days') ?? 14);
  const assume = has('assume-enabled');
  if (!cfg.enabled && !assume) {
    console.log(`production pairs off (production-pairs.json enabled: false): nothing to audit (v3 #1381)`);
    return;
  }
  const floor = new Date(Date.now() - days * 864e5);
  const enabledAt = cfg.enabled_at ? new Date(cfg.enabled_at) : null;
  // Without enabled_at the window reaches back before the switch, every earlier book reads as "hook did not run", and
  // every cell fails: say what is wrong instead.
  if (cfg.enabled && !assume && !(enabledAt && Number.isFinite(enabledAt.getTime()))) {
    const title = 'Production pairs: production-pairs.json is enabled without a valid enabled_at';
    console.log(`FAIL: ${title}`);
    if (has('alarm')) {
      const { ntfyPost } = await import('../lib/ntfy-send.mjs');
      const res = await ntfyPost(null, { method: 'POST', headers: { Title: title, Priority: 'high', Tags: 'scales' }, body: 'Set enabled_at (ISO time of the switch-on) in scripts/lib/production-pairs.json so the audit window starts there (v3 #1381).' }, { src: 'production-pairs-audit' }).catch((e) => ({ ok: false, status: e.message }));
      console.log(`alarm ${res?.ok ? 'sent' : `NOT sent (${res?.status})`}: ${title}`);
    }
    process.exitCode = 1;
    return;
  }
  const since = !assume && enabledAt && enabledAt > floor ? enabledAt : floor;
  const exp = cfg.experiment;

  // FLOW (v3 #1549): drawn but not paired in 24 h, paired but not judged in 48 h. Daily with --flow-only.
  const flow = [];
  await withMongo(async (db) => {
    const r2 = ['R2_ACCOUNT_ID', 'R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY'].every((k) => process.env[k]);
    const reads = r2 ? (await import('../lib/candidate-reads.mjs')).experimentReads : null;
    for (const fn of PAIR_FUNCTIONS) flow.push(...flowVerdict(await flowNumbers(db, cfg, fn, since, { reads })));
  }, { noTimeout: true });
  console.log(`production pairs flow (v3 #1549): ${exp}, drawn since ${since.toISOString()}`);
  for (const x of flow) console.log(`  ${x.status.padEnd(5)} ${x.fn.padEnd(11)} ${x.check.padEnd(9)} — ${x.why}`);
  const flowFails = flow.filter((x) => x.status === 'fail');
  for (const x of flowFails) console.log(`FAIL: production pairs ${x.fn} ${x.check}: ${x.why}`);
  if (flowFails.length) {
    process.exitCode = 1;
    if (has('alarm')) {
      const { ntfyPost } = await import('../lib/ntfy-send.mjs');
      const title = `Production pairs: ${flowFails.map((x) => `${x.fn} ${x.check}`).join(', ')}`;
      const body = [...flowFails.map((x) => `- ${x.fn} ${x.check}: ${x.why}`), 'Run: node --env-file=.env.production.local scripts/audit/production-pairs-audit.mjs --flow-only (v3 #1549)'].join('\n');
      const res = await ntfyPost(null, { method: 'POST', headers: { Title: title, Priority: 'high', Tags: 'scales' }, body }, { src: 'production-pairs-audit' }).catch((e) => ({ ok: false, status: e.message }));
      console.log(`alarm ${res?.ok ? 'sent' : `NOT sent (${res?.status})`}: ${title}`);
    }
  }
  if (has('flow-only')) return;

  const cells = new Map();
  await withMongo(async (db) => {
    const { servedByFirstRead } = await import('../lib/router-binding.mjs');
    const { firstReadLanguage, FIRST_READ_PER_CALL_LANGUAGES } = await import('../batch/cli-ocr-lane.mjs');
    const found = { ocr: await ocrBooks(db, since), translation: await translationBooks(db, since) };
    for (const fn of PAIR_FUNCTIONS) {
      const list = found[fn];
      const books = new Map();
      for (let i = 0; i < list.length; i += 1000) {
        const ids = list.slice(i, i + 1000).map((x) => x.book_id);
        for (const b of await db.collection('books').find({ id: { $in: ids } }, { projection: { _id: 0, id: 1, language: 1, original_language: 1, languages: 1, production_pairs: 1 } }).toArray()) books.set(b.id, b);
      }
      for (const x of list) {
        const b = books.get(x.book_id);
        if (!b) continue;
        const cell = fn === 'ocr' ? servedByFirstRead({ languages: [firstReadLanguage(b)], perCallLanguages: FIRST_READ_PER_CALL_LANGUAGES })[0]?.cell : x.cell;
        if (!cell || !challengerFor(cfg, fn, cell)) continue;
        const key = `${fn}|${cell}`;
        const c = cells.get(key) ?? cells.set(key, { fn, cell, challenger: challengerFor(cfg, fn, cell).id, weight: null, new_books: 0, assigned: 0, drawn: 0, paired_pages: 0, read_paired: 0, stamped: 0, judged: 0, unjudged: 0, _drawn: [], _pages: [] }).get(key);
        c.new_books++;
        const a = b.production_pairs?.[fn];
        if (a?.experiment === exp) {
          c.assigned++; c.weight ??= a.weight;
          if (a.drawn) { c.drawn++; c.paired_pages += a.pages?.length ?? 0; c._drawn.push(b.id); c._pages.push(...(a.pages ?? [])); }
        }
      }
    }
    // the cells' weights where no assignment names one (the hook never ran), from the same rule the lanes use
    for (const c of cells.values()) c.weight ??= cellWeight(cfg, cellOpen(cfg, c.fn, c.cell, loadPairsTable(cfg)), c.fn, c.cell);
    // live-stamped paired pages, and how many the judge read
    for (const c of cells.values()) {
      if (!c._drawn.length) continue;
      const f = FIELD[c.fn];
      const stamped = await db.collection('pages').find({ book_id: { $in: c._drawn }, [`${f}.engine.run.experiment.id`]: exp, [`${f}.engine.run.experiment.arm`]: 'live' }, { projection: { _id: 0, id: 1 } }).toArray();
      c.stamped = stamped.length;
      c.read_paired = await db.collection('pages').countDocuments({ id: { $in: c._pages }, [`${f}.updated_at`]: { $exists: true } });
      const judgedIds = new Set(await db.collection('lane_judge_verdicts').distinct('page_id', verdictQuery({ 'test.id': pairTestId(exp, c.fn), 'test.arm': 'challenger', page_id: { $in: stamped.map((p) => p.id) } }, { tests: 'only' })));
      c.judged = judgedIds.size; c.unjudged = c.stamped - c.judged;
    }
  }, { noTimeout: true });

  const rows = [...cells.values()].map(({ _drawn, _pages, ...c }) => ({ ...c, verdict: cellVerdict(c) })).sort((a, b) => a.fn.localeCompare(b.fn) || b.new_books - a.new_books);
  // cells a challenger admits that saw no new book at all: listed, never failed
  for (const ch of cfg.challengers) for (const cell of ch.function === 'ocr' ? ch.cells : ch.rows) {
    if (!cells.has(`${ch.function}|${cell}`)) rows.push({ fn: ch.function, cell, challenger: ch.id, new_books: 0, verdict: cellVerdict({ new_books: 0 }) });
  }
  console.log(`production pairs audit (v3 #1381): ${exp}, ${cfg.enabled ? 'enabled' : 'OFF (audited as if on: --assume-enabled)'}, since ${since.toISOString()}`);
  for (const r of rows) {
    console.log(`  ${r.verdict.status.padEnd(13)} ${r.fn.padEnd(11)} ${r.cell.padEnd(28)} new ${String(r.new_books).padStart(5)}` +
      (r.new_books ? `  assigned ${r.assigned}  drawn ${r.drawn}  paired pages ${r.paired_pages}  live-stamped ${r.stamped}  judged ${r.judged} (unjudged ${r.unjudged})  w ${r.weight}` : '') + `  — ${r.verdict.why}`);
  }
  const fails = rows.filter((r) => r.verdict.status === 'fail');
  if (arg('json')) fs.writeFileSync(arg('json'), JSON.stringify({ at: new Date().toISOString(), experiment: exp, since, enabled: cfg.enabled, assumed: assume, rows }, null, 1));
  if (!fails.length) { console.log('PASS: every cell with a challenger and new books has pairs, or is expected to have none'); return; }
  console.log(`FAIL: ${fails.length} cell(s) with a challenger and new books got no pairs`);
  if (has('alarm')) {
    const { ntfyPost } = await import('../lib/ntfy-send.mjs');
    const { title, body } = alarmText(fails, { experiment: exp, since, days });
    const res = await ntfyPost(null, { method: 'POST', headers: { Title: assume && !cfg.enabled ? `${title} (pairs are off: path test)` : title, Priority: assume && !cfg.enabled ? 'low' : 'high', Tags: 'scales' }, body }, { src: 'production-pairs-audit' })
      .catch((e) => ({ ok: false, status: e.message }));
    console.log(`alarm ${res?.ok ? 'sent' : `NOT sent (${res?.status})`}: ${title}`);
  }
  process.exitCode = 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
