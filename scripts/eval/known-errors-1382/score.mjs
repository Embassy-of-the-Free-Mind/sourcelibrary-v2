#!/usr/bin/env node
// PRIOR ART: scripts/eval/capacity-1380/score-ocr.mjs (scores page reads against typed references by CER: a whole-page
// accuracy, which needs a reference for the page; this scores only the known spots, which need none) and
// scripts/eval/lib/pareto-stats.mjs `clusterCI` (the by-book bootstrap, used unchanged); lib.mjs `scoreItem` is the
// mechanical rule. scripts/eval/regression/ holds whole-page expectations with no spot scorer.
/**
 * #1382 scorer: an engine's transcriptions of the set's pages → errors repeated, errors fixed and new errors, per cell,
 * with n and a 95% range (bootstrap over books).
 *
 *   node scripts/eval/known-errors-1382/score.mjs --arm=haiku [--arm=sonnet …] [--reads=DIR] [--half=open|sealed|all]
 *        [--dataset=scripts/eval/dataset/known-errors-1382] [--json=FILE] [--status=settled|any|agy] [--engine=MODEL]
 *        [--pages=FILE]  only the page ids listed in FILE (JSON array): the pages a validation subsample read
 *
 * Reads: DIR/<arm>/<page_id>.txt (one transcription per page; the readers' own output folder, default
 * $JOB_SCRATCH/known-errors/arms), the committed set (items.jsonl: settled items only are scored; clean.jsonl: the clean
 * pair pages with their judged text). --engine=MODEL (or --engine-<arm>=MODEL) marks the items that engine wrote, so
 * `own_errors` says whether it repeats its own errors when re-run fresh. A page with no read, an empty read, or a read whose meta says it failed counts as a failed read:
 * its items count as not fixed (outcome `failed`), and a failed clean page as broken.
 *
 * Per arm and cell:
 *   repeated  share of settled items where the read has the known wrong reading again
 *   fixed     share where it has the right reading
 *   other     share where it has a third reading or the core is lost; `missing` (spot's context not found) and
 *             `failed` (no usable read) are counted apart and are in the denominator
 *   new errors: on the clean pair pages, folded CER against the judged-clean text (a proxy; same for every arm), and the
 *             share of clean pages broken (empty, length off by half, CER > 0.5)
 * Ranges: 95% bootstrap over books (pareto-stats clusterCI, 2,000 draws, seed from the arm name).
 * --half=sealed scores the held-out half: for decisions only, never printed item by item.
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import * as K from './lib.mjs';
import { clusterCI } from '../lib/pareto-stats.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '../../..');
const args = process.argv.slice(2);
const arg = (k, d = null) => args.find((a) => a.startsWith(`--${k}=`))?.split('=').slice(1).join('=') ?? d;
const SCR = path.join(process.env.JOB_SCRATCH || '/tmp', 'known-errors');
const seedOf = (s) => parseInt(crypto.createHash('sha256').update(String(s)).digest('hex').slice(0, 8), 16);
const r3 = (x) => (x == null ? null : +x.toFixed(3));
export const jsonl = (f) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);

/** One arm's read of a page: { text } or { failed: why }. */
export function readOf(dir, pageId) {
  const t = path.join(dir, `${pageId}.txt`), m = path.join(dir, `${pageId}.meta.json`);
  if (!fs.existsSync(t)) return { failed: 'no read' };
  if (fs.existsSync(m)) { try { const meta = JSON.parse(fs.readFileSync(m, 'utf8')); if (meta.exit && meta.exit !== 0) return { failed: `exit ${meta.exit}` }; if (meta.error_class) return { failed: meta.error_class }; } catch { /* a meta we cannot read is not a failure of the read */ } }
  const text = fs.readFileSync(t, 'utf8');
  return text.trim().length < 5 ? { failed: 'empty' } : { text };
}

/** Score every settled item and clean page of `half` for one arm. Returns per-item and per-page rows. */
/** settled: the instrument. any: every item not disputed (the first verdict alone). agy: items the second family named
 * right even when its controls failed and settling was void (a secondary view, never the instrument). */
export const statusKeeps = (x, status) => status === 'any' ? x.settle?.status !== 'disputed' : status === 'agy' ? (x.settle?.agy_status ?? x.settle?.status) === 'settled' : x.settle?.status === status;

export function scoreArm({ items, clean, cleanTexts = null, readsDir, half = 'open', engine = null, status = 'settled', pages = null }) {
  const keep = (r) => (!pages || pages.has(r.page_id)) && (half === 'all' || (half === 'sealed' ? r.reserve : !r.reserve));
  const itemRows = [], pageRows = [];
  // status 'settled' (the instrument); 'any' scores every extracted item not disputed, on the first verdict alone
  for (const it of items.filter((x) => statusKeeps(x, status) && keep(x))) {
    const r = readOf(readsDir, it.page_id);
    const own = !!engine && it.ocr_model === engine;
    if (r.failed) { itemRows.push({ id: it.id, cell: it.cell, book_id: it.book_id, page_id: it.page_id, own, outcome: 'failed', why: r.failed }); continue; }
    const s = K.scoreItem(it.probe, r.text, it.script);
    itemRows.push({ id: it.id, cell: it.cell, book_id: it.book_id, page_id: it.page_id, own, outcome: s.outcome, core: s.core ?? null, closer: s.closer ?? null });
  }
  for (const p of clean.filter(keep)) {
    const ref = cleanTexts?.[p.page_id] ?? p.text;
    if (ref == null) continue;
    const r = readOf(readsDir, p.page_id);
    if (r.failed) { pageRows.push({ page_id: p.page_id, cell: p.cell, book_id: p.book_id, broken: true, cer: 1, why: r.failed }); continue; }
    const s = K.cleanPageScore(ref, r.text, p.script);
    if (s.unjudgeable) continue;
    pageRows.push({ page_id: p.page_id, cell: p.cell, book_id: p.book_id, ...s });
  }
  return { itemRows, pageRows };
}

const share = (rows, o) => (rows.length ? rows.filter((r) => r.outcome === o).length / rows.length : null);
/** Per-cell summary with ranges. */
export function summarize(arm, { itemRows, pageRows }) {
  const cells = [...new Set([...itemRows.map((r) => r.cell), ...pageRows.map((r) => r.cell)])].sort();
  const out = {};
  for (const cell of cells) {
    const it = itemRows.filter((r) => r.cell === cell), pg = pageRows.filter((r) => r.cell === cell);
    const ci = (o) => clusterCI(it, (r) => r.book_id, (d) => share(d, o), seedOf(`${arm}|${cell}|${o}`));
    const count = (o) => it.filter((r) => r.outcome === o).length;
    out[cell] = {
      items: it.length, books: new Set(it.map((r) => r.book_id)).size,
      repeated: count('repeated'), fixed: count('fixed'), other: count('other'), missing: count('missing'), failed: count('failed'), unjudgeable: count('unjudgeable'),
      repeated_share: r3(share(it, 'repeated')), repeated_ci: ci('repeated'),
      fixed_share: r3(share(it, 'fixed')), fixed_ci: ci('fixed'),
      clean_pages: pg.length,
      clean_cer_mean: pg.length ? r3(pg.reduce((a, r) => a + r.cer, 0) / pg.length) : null,
      clean_cer_ci: pg.length >= 5 ? clusterCI(pg, (r) => r.book_id, (d) => d.reduce((a, r) => a + r.cer, 0) / d.length, seedOf(`${arm}|${cell}|cer`)) : null,
      clean_broken: pg.filter((r) => r.broken).length,
    };
    const own = it.filter((r) => r.own);
    if (own.length) out[cell].own_errors = { items: own.length, repeated: own.filter((r) => r.outcome === 'repeated').length, fixed: own.filter((r) => r.outcome === 'fixed').length };
  }
  return out;
}

/** Paired difference in fixed share between two arms on the items both read, with a by-book range. */
export function pairedFixed(a, b, cell) {
  const B = new Map(b.itemRows.filter((r) => r.cell === cell).map((r) => [r.id, r]));
  const pairs = a.itemRows.filter((r) => r.cell === cell && B.has(r.id)).map((r) => ({ book_id: r.book_id, d: (r.outcome === 'fixed') - (B.get(r.id).outcome === 'fixed'), same: r.outcome === B.get(r.id).outcome }));
  if (!pairs.length) return null;
  const mean = (d) => d.reduce((s, x) => s + x.d, 0) / d.length;
  return { n: pairs.length, diff: r3(mean(pairs)), ci: clusterCI(pairs, (x) => x.book_id, mean, seedOf(`pair|${cell}`)), a_only: pairs.filter((x) => x.d > 0).length, b_only: pairs.filter((x) => x.d < 0).length, outcome_agreement: r3(pairs.filter((x) => x.same).length / pairs.length) };
}

export function loadSet(dataset = path.join(REPO, 'scripts/eval/dataset/known-errors-1382')) {
  const items = jsonl(path.join(dataset, 'items.jsonl'));
  const clean = jsonl(path.join(dataset, 'clean.jsonl'));
  return { items, clean };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const arms = args.filter((a) => a.startsWith('--arm=')).map((a) => a.slice(6));
  if (!arms.length) { console.error('usage: score.mjs --arm=NAME [--arm=…] [--reads=DIR] [--half=open|sealed|all] (see the header)'); process.exit(2); }
  const readsRoot = arg('reads', path.join(SCR, 'arms'));
  const half = arg('half', 'open');
  const { items, clean } = loadSet(arg('dataset') || undefined);
  const ctf = arg('clean-texts');
  const cleanTexts = ctf ? JSON.parse(zlib.gunzipSync(fs.readFileSync(ctf))) : null;
  if (!items.length) { console.error('no items: the set is scripts/eval/dataset/known-errors-1382/ (kept out of the public mirror)'); process.exit(2); }
  // --pages=FILE (a JSON list of page ids): score only the pages an arm was asked to read (a validation subsample)
  const pages = arg('pages') ? new Set(JSON.parse(fs.readFileSync(arg('pages'), 'utf8'))) : null;
  const res = {}, raw = {};
  for (const arm of arms) {
    raw[arm] = scoreArm({ items, clean, cleanTexts, readsDir: path.join(readsRoot, arm), half, engine: arg(`engine-${arm}`) || arg('engine'), status: arg('status', 'settled'), pages });
    res[arm] = summarize(arm, raw[arm]);
  }
  const cells = [...new Set(Object.values(res).flatMap((x) => Object.keys(x)))].sort();
  for (const cell of cells) {
    console.log(`\n${cell} (${half} half)`);
    console.log('arm'.padEnd(14), 'items', 'repeated', '      fixed [95%]', '      other missing failed', ' clean CER [95%]   broken');
    for (const arm of arms) {
      const s = res[arm][cell]; if (!s) continue;
      const rg = (c) => (c ? `[${c[0].toFixed(2)}–${c[1].toFixed(2)}]` : '[—]');
      console.log(arm.padEnd(14), String(s.items).padStart(5), `${s.repeated} (${s.repeated_share})`.padStart(9), `${s.fixed} (${s.fixed_share}) ${rg(s.fixed_ci)}`.padStart(22), String(s.other).padStart(6), String(s.missing).padStart(7), String(s.failed).padStart(6), `${s.clean_cer_mean ?? '—'} ${rg(s.clean_cer_ci)}`.padStart(20), `${s.clean_broken}/${s.clean_pages}`.padStart(8));
    }
  }
  if (arg('json')) fs.writeFileSync(arg('json'), JSON.stringify({ half, at: new Date().toISOString(), arms: res, rows: raw }, null, 1));
}
