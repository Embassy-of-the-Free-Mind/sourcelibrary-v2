#!/usr/bin/env node
// PRIOR ART: scripts/eval/paired-fifths-check.mjs is the check itself; this calibrates its --judge=agy-opus backend
// against the stored claude -p rows and runs nothing of its own for the study books. The controls are the #8478 kinds
// (scripts/eval/callshape-8478/run.mjs: plantPageDefect, caught; scripts/eval/paired-fifths-8405/run.mjs: plantCarry),
// imported. scripts/eval/results/hydrogen-panels-218/book-check/run.mjs re-judged stored v2 rows' pages with another
// reader too, but swapped the TRANSCRIPTION, not the judge, and wrote nothing. PR #552's quality-sample-controls.mjs
// (v3#550, unmerged) plants carry-over and wrong-leaf after a round; it calls claude -p only and cannot be imported yet.
/**
 * Calibration of the agy Opus judge against claude -p Opus on the paired-fifths check (v3 #553). Pre-registered in
 * scripts/eval/experiments/2026-11-19-agy-opus-judge-calibration-553.md before any agy call.
 *
 *   node --env-file=… run.mjs select                 the sample (30 uniform books) and control hosts → sample.json, books.jsonl
 *   node --env-file=… scripts/eval/paired-fifths-check.mjs --judge=agy-opus --books-file=<DIR>/books.jsonl \
 *        --run-id=agy-cal-553-uniform --evidence-dir=<DIR>/evidence --concurrency=4 --reader-warning=false --apply
 *   node --env-file=… run.mjs controls [--concurrency=4]   30 planted controls through the same agy call → controls.json
 *   node --env-file=… run.mjs score                  agreement, kappa, fix-rate difference, controls, divergences → result.json
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const arg = (n, d) => process.argv.find((a) => a.startsWith(`--${n}=`))?.split('=').slice(1).join('=') ?? d;
const W = (f, x) => fs.writeFileSync(path.join(HERE, f), JSON.stringify(x, null, 1) + '\n');
const J = (f) => JSON.parse(fs.readFileSync(path.join(HERE, f), 'utf8'));

/** Fixed in the pre-registration. */
export const PREREG = Object.freeze({
  seed: 553, n_books: 30, max_per_cell: 2, run_id: 'agy-cal-553-uniform', stratum: 'agy-calibration-553',
  controls_per_kind: 10, control_kinds: ['carry_over', 'wrong_leaf', 'page_defect'],
  bar: { agreement: 0.85, control_catch: 9, control_kinds_gating: ['carry_over', 'wrong_leaf'], fix_rate_diff_pts: 10, min_books: 25 },
  bootstrap: 10000,
});
const order = (id) => crypto.createHash('sha256').update(`${PREREG.seed}-${id}`).digest('hex');

// ── pure parts (tests/unit/agy-judge-calibration.test.ts) ──
/** Cohen's kappa over paired labels. */
export function kappa(pairs, labels = ['show', 'caveat', 'fix']) {
  const n = pairs.length;
  if (!n) return null;
  const po = pairs.filter(([a, b]) => a === b).length / n;
  const pe = labels.reduce((s, l) => s + (pairs.filter(([a]) => a === l).length / n) * (pairs.filter(([, b]) => b === l).length / n), 0);
  return pe === 1 ? null : (po - pe) / (1 - pe);
}
export function mulberry(seed) { let a = seed >>> 0; return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
/** Paired bootstrap over books: 95% interval of mean(f(x)) where x = [baseline, agy]. */
export function bootstrap(pairs, f, { B = PREREG.bootstrap, seed = PREREG.seed } = {}) {
  const rnd = mulberry(seed), n = pairs.length, out = [];
  for (let b = 0; b < B; b++) { let s = 0; for (let i = 0; i < n; i++) s += f(pairs[Math.floor(rnd() * n)]); out.push(s / n); }
  out.sort((x, y) => x - y);
  return [out[Math.floor(0.025 * B)], out[Math.floor(0.975 * B)]];
}
/** The pre-registered decision from the measured parts. */
export function decide({ n, agreement, fixDiffPts, controls }) {
  const why = [];
  if (n < PREREG.bar.min_books) return { result: 'NO DECISION', why: [`${n} books complete in both, under ${PREREG.bar.min_books}`] };
  if (!(agreement >= PREREG.bar.agreement)) why.push(`agreement ${(100 * agreement).toFixed(1)}% < ${100 * PREREG.bar.agreement}%`);
  if (!(Math.abs(fixDiffPts) <= PREREG.bar.fix_rate_diff_pts)) why.push(`fix-rate difference ${fixDiffPts.toFixed(1)} pts outside ±${PREREG.bar.fix_rate_diff_pts}`);
  for (const k of PREREG.bar.control_kinds_gating) {
    const c = controls[k] ?? { caught: 0, judged: 0 };
    if (!(c.judged >= PREREG.controls_per_kind && c.caught >= PREREG.bar.control_catch)) why.push(`${k} control ${c.caught}/${c.judged} (bar ${PREREG.bar.control_catch}/${PREREG.controls_per_kind})`);
  }
  return { result: why.length ? 'FAIL' : 'PASS', why };
}

// ── select ──
async function select() {
  const { withMongo } = await import('../../lib/mongo.mjs');
  const { contentHash } = await import('../../lib/write-provenance.mjs');
  const { pairedFifths } = await import('../../lib/paired-fifths.mjs');
  const { eligiblePage } = await import('../confidence-7866/lib.mjs');
  const { PAGE_PROJECTION } = await import('../paired-fifths-8405/run.mjs');
  const why = {};
  const no = (k) => { why[k] = (why[k] ?? 0) + 1; };
  const eligible = [];
  await withMongo(async (db) => {
    const rows = await db.collection('book_checks').find({ method_id: 'paired-fifths-check', method_version: '2', 'frame.stratum': 'uniform' },
      { projection: { book_id: 1, run_id: 1, checked_at: 1, frame: 1, pages_read: 1, reader: 1, verdict: 1, text_provenance: 1 } }).sort({ checked_at: -1 }).toArray();
    const latest = new Map();
    for (const r of rows) if (!latest.has(r.book_id)) latest.set(r.book_id, r);
    for (const r of [...latest.values()].sort((a, b) => (order(a.book_id) < order(b.book_id) ? -1 : 1))) {
      if (!/^claude-opus/.test(r.reader?.model ?? '') || (r.reader?.via && r.reader.via !== 'claude-p')) { no('not a claude -p Opus row'); continue; }
      if ((r.pages_read ?? []).length !== 10) { no('row read fewer than 10 pages'); continue; }
      const all = await db.collection('pages').find({ book_id: r.book_id }, { projection: PAGE_PROJECTION }).sort({ page_number: 1 }).toArray();
      const pairs = pairedFifths(all.map((p) => ({ page_number: p.page_number, eligible: eligiblePage(p) })), r.book_id);
      const redrawn = pairs.flatMap((p) => [p.first, p.second]).sort((a, b) => a - b);
      if (redrawn.join(',') !== [...r.pages_read].sort((a, b) => a - b).join(',')) { no('the draw today reads other pages'); continue; }
      const byNum = new Map(all.map((p) => [p.page_number, p]));
      const same = (r.text_provenance ?? []).length === 10 && r.text_provenance.every((t) => {
        const p = byNum.get(t.page_number);
        return p && t.ocr_hash === contentHash(p.ocr?.data ?? '') && t.translation_hash === contentHash(p.translation?.data ?? '');
      });
      if (!same) { no('a page text changed since the claude -p row'); continue; }
      eligible.push({ book_id: r.book_id, cell: r.frame?.cell ?? null, round: r.frame?.round ?? null, baseline_run: r.run_id, baseline_id: String(r._id), baseline_verdict_row: r.verdict, checked_at: r.checked_at, pages_read: r.pages_read, pairs });
      if (eligible.length >= 400) break; // enough for the sample, the control hosts and the donors
    }
  }, { noTimeout: true });
  const perCell = new Map(), sample = [], rest = [];
  for (const b of eligible) {
    const k = perCell.get(b.cell) ?? 0;
    if (sample.length < PREREG.n_books && k < PREREG.max_per_cell) { sample.push(b); perCell.set(b.cell, k + 1); } else rest.push(b);
  }
  W('sample.json', { prereg: PREREG, drawn_at: new Date().toISOString(), eligible_seen: eligible.length, not_eligible: why, sample, control_pool: rest.map(({ book_id, cell, pairs }) => ({ book_id, cell, pairs })) });
  fs.writeFileSync(path.join(HERE, 'books.jsonl'), sample.map((b) => JSON.stringify({ book_id: b.book_id, stratum: PREREG.stratum, cell: b.cell, round: PREREG.run_id })).join('\n') + '\n');
  console.log(`sample ${sample.length} books over ${perCell.size} cells; control pool ${rest.length}; not eligible ${JSON.stringify(why)}`);
}

// ── controls ──
async function controls() {
  const { withMongo } = await import('../../lib/mongo.mjs');
  const { imageUrl, sha } = await import('../confidence-7866/lib.mjs');
  const { imageFor, clean, plantCarry, PAGE_PROJECTION } = await import('../paired-fifths-8405/run.mjs');
  const { plantPageDefect, caught } = await import('../callshape-8478/run.mjs');
  const pfc = await import('../paired-fifths-check.mjs');
  const { agyQuota, agyClaudeJudgeGate } = await import('../../lib/agy-cli.mjs');
  const S = J('sample.json');
  const outF = path.join(HERE, 'controls.json');
  const state = fs.existsSync(outF) ? JSON.parse(fs.readFileSync(outF, 'utf8')) : { model: pfc.AGY_OPUS_MODEL, items: {} };
  const save = () => fs.writeFileSync(outF, JSON.stringify(state, null, 1) + '\n');
  const rnd = mulberry(PREREG.seed + 1);
  await withMongo(async (db) => {
    const page = (book_id, page_number) => db.collection('pages').findOne({ book_id, page_number }, { projection: PAGE_PROJECTION });
    const langOf = new Map((await db.collection('books').find({ id: { $in: S.control_pool.map((b) => b.book_id) } }, { projection: { id: 1, language: 1 } }).toArray()).map((b) => [b.id, b.language ?? 'unknown']));
    // Plan: hosts in the pool's seeded order, kinds in turn; a host that cannot take the kind (no English) is passed over.
    const plans = [];
    const used = new Set();
    for (let k = 0; k < PREREG.controls_per_kind; k++) for (const kind of PREREG.control_kinds) {
      for (const h of S.control_pool) {
        if (used.has(h.book_id)) continue;
        const pair = h.pairs[Math.floor(rnd() * h.pairs.length)];
        const [a, b] = await Promise.all([page(h.book_id, pair.first), page(h.book_id, pair.second)]);
        if (!a || !b) continue;
        const plan = { id: `${kind}:${h.book_id}`, kind, book_id: h.book_id, lang: langOf.get(h.book_id) ?? 'unknown', cell: h.cell, first: pair.first, second: pair.second };
        if (kind === 'carry_over' && !(clean(a.translation?.data) && clean(b.translation?.data))) continue;
        if (kind === 'page_defect') {
          const side = rnd() < 0.5 ? 'p01' : 'p02';
          const d = plantPageDefect((side === 'p01' ? a : b).translation?.data, rnd);
          if (!d) continue;
          Object.assign(plan, { page: side, token: d.token, plant_kind: d.kind, from: d.from, tr: d.tr });
        }
        if (kind === 'wrong_leaf') {
          const donor = S.control_pool.find((d) => d.book_id !== h.book_id && !used.has(d.book_id) && langOf.get(d.book_id) === plan.lang)
            ?? S.control_pool.find((d) => d.book_id !== h.book_id && !used.has(d.book_id));
          const dp = donor.pairs[Math.floor(rnd() * donor.pairs.length)];
          Object.assign(plan, { donor_book: donor.book_id, donor_page: dp.first });
        }
        used.add(h.book_id); plans.push(plan); break;
      }
    }
    state.planned = plans.length;
    save();
    const todo = plans.filter((p) => state.items[p.id]?.caught == null);
    const homes = pfc.agyAccounts();
    const open = new Map(homes.map((h) => [h, true]));
    const refresh = () => { for (const h of homes) if (open.get(h)) { const g = agyClaudeJudgeGate(h, { quota: agyQuota(h, { ttlMs: 0 }) }); open.set(h, g.ok); console.log(`  agy ${pfc.accountName(h)}: ${g.reason}`); } };
    refresh();
    const conc = Math.min(Number(arg('concurrency', 4)), pfc.AGY_PER_ACCOUNT * homes.length);
    let done = 0;
    await Promise.all(Array.from({ length: conc }, async (_, w) => {
      const home = homes[w % homes.length];
      while (todo.length && open.get(home)) {
        const pl = todo.shift();
        const [a, b] = await Promise.all([page(pl.book_id, pl.first), page(pl.book_id, pl.second)]);
        const A = { page_number: a.page_number, ocr: clean(a.ocr?.data), tr: clean(a.translation?.data) };
        const B = { page_number: b.page_number, ocr: clean(b.ocr?.data), tr: clean(b.translation?.data) };
        const plant = { kind: pl.kind, page: pl.page ?? 'p02', break: 'p01/p02', ...(pl.token && { token: pl.token, plant_kind: pl.plant_kind }) };
        if (pl.kind === 'carry_over') { const c = plantCarry(a.translation?.data, b.translation?.data); B.tr = c.planted; plant.quote = c.quote; }
        if (pl.kind === 'page_defect') (pl.page === 'p01' ? A : B).tr = pl.tr;
        if (pl.kind === 'wrong_leaf') { const dn = await page(pl.donor_book, pl.donor_page); B.ocr = clean(dn.ocr?.data); B.tr = clean(dn.translation?.data); }
        const ws = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'cal553-'));
        try {
          fs.writeFileSync(path.join(ws, 'p01.jpg'), await imageFor(a.id, imageUrl(a)));
          fs.writeFileSync(path.join(ws, 'p02.jpg'), await imageFor(b.id, imageUrl(b)));
          const prompt = pfc.batchPrompt(pl.lang, [A, B]);
          const r = await pfc.agyJudgeCall(prompt, ws, home);
          if (r.cls === 'quota') { open.set(home, false); todo.unshift(pl); break; }
          const v = pfc.parseBatch(r.text, 2);
          if (!v) { state.items[pl.id] = { ...pl, caught: null, error: `no verdict (${r.cls ?? 'unparseable'})`, pool: pfc.accountName(home) }; save(); continue; }
          const byTag = Object.fromEntries(v.pages.map((p, i) => [p.page ?? `p0${i + 1}`, p]));
          const hit = caught(plant, byTag, [{ break: 'p01/p02', verdict: v.breaks[0] }]);
          state.items[pl.id] = { ...pl, caught: hit, model: r.model, pool: pfc.accountName(home), prompt_sha: sha(prompt).slice(0, 16), usage: r.usage, secs: Math.round(r.secs ?? 0), verdict: v, judged_at: new Date().toISOString() };
          console.log(JSON.stringify({ control: pl.id, caught: hit, n: ++done }));
        } catch (e) { state.items[pl.id] = { ...pl, caught: null, error: e.message }; } finally { fs.rmSync(ws, { recursive: true, force: true }); }
        save();
      }
    }));
  }, { noTimeout: true });
  save();
}

// ── score ──
async function score() {
  const { withMongo } = await import('../../lib/mongo.mjs');
  const { summariseRow } = await import('../../audit/spare-paired-fifths.mjs');
  const S = J('sample.json');
  const C = fs.existsSync(path.join(HERE, 'controls.json')) ? J('controls.json') : { items: {} };
  const proj = { _id: 1, book_id: 1, run_id: 1, frame: 1, verdict: 1, pages_read: 1, page_findings: 1, exposure: 1, checked_at: 1, reader: 1 };
  const rows = [];
  await withMongo(async (db) => {
    const langs = new Map((await db.collection('books').find({ id: { $in: S.sample.map((b) => b.book_id) } }, { projection: { id: 1, language: 1 } }).toArray()).map((b) => [b.id, b.language ?? 'unknown']));
    for (const b of S.sample) {
      const base = await db.collection('book_checks').findOne({ book_id: b.book_id, run_id: b.baseline_run }, { projection: proj, sort: { checked_at: -1 } });
      const agy = await db.collection('book_checks').findOne({ book_id: b.book_id, run_id: PREREG.run_id }, { projection: proj });
      if (!base || !agy) { rows.push({ book_id: b.book_id, cell: b.cell, missing: !base ? 'baseline row' : 'agy row' }); continue; }
      const same = [...agy.pages_read].sort().join(',') === [...base.pages_read].sort().join(',');
      const sb = summariseRow(base), sa = summariseRow(agy);
      rows.push({ book_id: b.book_id, cell: b.cell, language: langs.get(b.book_id), hand: String(b.cell ?? '').split('/')[1] ?? null, same_pages: same, pool: agy.reader?.pool ?? null,
        claude_p: sb.verdict, agy: sa.verdict, claude_p_serious: sb.serious_pages, agy_serious: sa.serious_pages, claude_p_ocr: sb.ocr_pages, agy_ocr: sa.ocr_pages, claude_p_en: sb.translation_pages, agy_en: sa.translation_pages, claude_p_breaks: sb.break_findings, agy_breaks: sa.break_findings });
    }
  });
  const ok = rows.filter((r) => !r.missing && r.same_pages);
  const pairs = ok.map((r) => [r.claude_p, r.agy]);
  const n = ok.length;
  const agreement = n ? pairs.filter(([a, b]) => a === b).length / n : 0;
  const fix = (x) => (x === 'fix' ? 1 : 0);
  const fixDiffPts = n ? (100 * pairs.reduce((s, [a, b]) => s + fix(b) - fix(a), 0)) / n : 0;
  const ci = n ? bootstrap(pairs, ([a, b]) => 100 * (fix(b) - fix(a))) : [null, null];
  const agreeCi = n ? bootstrap(pairs, ([a, b]) => (a === b ? 1 : 0)) : [null, null];
  const confusion = {};
  for (const [a, b] of pairs) confusion[`${a}→${b}`] = (confusion[`${a}→${b}`] ?? 0) + 1;
  const ctl = {};
  for (const k of PREREG.control_kinds) {
    const items = Object.values(C.items).filter((i) => i.kind === k);
    ctl[k] = { caught: items.filter((i) => i.caught === true).length, judged: items.filter((i) => i.caught != null).length, failed: items.filter((i) => i.caught == null).length };
  }
  const by = (key) => {
    const g = {};
    for (const r of ok) { const k = r[key] ?? 'unknown'; g[k] ??= { n: 0, agree: 0, claude_p_fix: 0, agy_fix: 0, diverged: [] }; g[k].n++; if (r.claude_p === r.agy) g[k].agree++; else g[k].diverged.push(`${r.claude_p}→${r.agy}`); g[k].claude_p_fix += fix(r.claude_p); g[k].agy_fix += fix(r.agy); }
    return g;
  };
  const sum = (k) => ok.reduce((s, r) => s + r[k], 0);
  const decision = decide({ n, agreement, fixDiffPts, controls: ctl });
  const result = {
    prereg: PREREG, model: C.model ?? null, scored_at: new Date().toISOString(), books: rows.length, complete: n,
    agreement, agreement_ci95: agreeCi, kappa: kappa(pairs), confusion,
    fix_rate: { claude_p: n ? pairs.filter(([a]) => a === 'fix').length / n : null, agy: n ? pairs.filter(([, b]) => b === 'fix').length / n : null, diff_pts: fixDiffPts, diff_ci95_pts: ci },
    serious_pages: { claude_p: sum('claude_p_serious'), agy: sum('agy_serious'), ocr: [sum('claude_p_ocr'), sum('agy_ocr')], english: [sum('claude_p_en'), sum('agy_en')], breaks: [sum('claude_p_breaks'), sum('agy_breaks')] },
    controls: ctl, by_language: by('language'), by_hand: by('hand'), decision, rows,
  };
  W('result.json', result);
  console.log(JSON.stringify({ n, agreement, kappa: result.kappa, fix_rate: result.fix_rate, controls: ctl, confusion, decision }, null, 1));
}

const stage = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url) ? process.argv[2] : null;
if (stage === 'select') await select();
else if (stage === 'controls') await controls();
else if (stage === 'score') await score();
else if (stage) { console.error('stages: select | controls | score'); process.exit(2); }
