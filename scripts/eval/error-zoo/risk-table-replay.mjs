#!/usr/bin/env node
/**
 * PRIOR ART: scripts/eval/error-zoo/policy-replay.py (replays page-level draws on the single-page random stratum; it
 * never scores the paired-fifths BOOK draw, whose risk stratum reads below its uniform one in the 11-16 and 11-23
 * digests); scripts/maintenance/book-check-priority.mjs (the risk table under test, read unchanged except for its
 * exports); scripts/audit/spare-paired-fifths.mjs (cellOf/bigCells, the language x form cells, reused).
 *
 * Does the risk part of book-check-priority aim? Replays its score on the paired-fifths book checks already read, and
 * compares it with the same score whose rate table is refit from the paired-fifths UNIFORM stratum by language x form
 * cell. READ-ONLY: one book_checks read and one books read, no model calls, no writes except --out.
 *
 *   node --env-file=/root/sourcelibrary/.env.production.local scripts/eval/error-zoo/risk-table-replay.mjs \
 *        --labels <loop>/<date>/labels.jsonl [--split 2026-11-20] [--m 10] [--boot 400] [--out report.json]
 *
 * Unit: a book check (10 pages). Target: the share of its pages read with a finding (loop-week.mjs's `serious`).
 * Fit: uniform checks before --split. Evaluate: every uniform and risk check from --split on, books not in the fit.
 * Also a book-grouped 5-fold cross-fit over all uniform checks, so the result does not hang on one date.
 * Thresholds and the bar were fixed before the first run: the refit table ships only if its page AUC beats the
 * deployed table's on the temporal split with a book-bootstrap 95% interval above 0, and the top decile of the
 * deployed draw score (reads x risk) is no worse than with the old table.
 */
import fs from 'node:fs';
import readline from 'node:readline';
import { MongoClient } from 'mongodb';
import { RATES, OVERALL, riskOfV1, ocrLane, formOf } from '../../maintenance/book-check-priority.mjs';
import { cellOf } from '../../audit/spare-paired-fifths.mjs';
import { mulberry32 } from '../../lib/paired-fifths.mjs';

const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i > 0 ? process.argv[i + 1] : d; };
const LABELS = arg('labels'), SPLIT = Date.parse(arg('split', '2026-11-20')), M = Number(arg('m', 10)), BOOT = Number(arg('boot', 400));
const OUT = arg('out');

// ---- data ----
const client = await MongoClient.connect(process.env.MONGODB_URI);
const checks = [], books = new Map();
try {
  const db = client.db('bookstore');
  for await (const c of db.collection('book_checks').find({ method_id: 'paired-fifths-check', 'frame.stratum': { $in: ['uniform', 'risk'] } },
    { projection: { book_id: 1, checked_at: 1, frame: 1, pages_read: 1, 'page_findings.page_number': 1 } }).batchSize(1000)) {
    const bad = new Set((c.page_findings || []).map((f) => f.page_number));
    const n = (c.pages_read || []).length; if (!n) continue;
    checks.push({ book_id: c.book_id, t: new Date(c.checked_at).getTime(), stratum: c.frame.stratum, cell: c.frame.cell ?? null, n, k: c.pages_read.filter((p) => bad.has(p)).length });
  }
  const ids = [...new Set(checks.map((c) => c.book_id))];
  for await (const b of db.collection('books').find({ id: { $in: ids } }, { projection: { _id: 0, id: 1, title: 1, language: 1, published: 1, human_read_count: 1, 'image_source.provider': 1 } }).batchSize(1000)) books.set(b.id, b);
} finally { await client.close(); }

// OCR engine of a book: the commonest ocr_model_at_check among its labelled pages (the deployed score looks up one page).
const engineVotes = new Map();
if (LABELS) {
  for await (const l of readline.createInterface({ input: fs.createReadStream(LABELS) })) {
    const i = l.indexOf('"ocr_model_at_check":'); if (i < 0) continue;
    const r = JSON.parse(l); if (!r.book_id || !r.ocr_model_at_check) continue;
    const v = engineVotes.get(r.book_id) ?? {}; v[r.ocr_model_at_check] = (v[r.ocr_model_at_check] ?? 0) + 1; engineVotes.set(r.book_id, v);
  }
}
const engineOf = (id) => { const v = engineVotes.get(id); return v ? ocrLane(Object.entries(v).sort((a, b) => b[1] - a[1])[0][0]) : null; };

const rows = checks.filter((c) => books.has(c.book_id)).map((c) => ({ ...c, b: books.get(c.book_id) }));

// ---- scores ----
const oldRisk = (r) => riskOfV1(r.b, engineOf(r.book_id)).risk;
/** The refit table: page share with a finding per language x form cell, on uniform checks, shrunk toward the pooled rate by m books. */
function fitTable(fit) {
  const K = fit.reduce((s, r) => s + r.k, 0), N = fit.reduce((s, r) => s + r.n, 0), overall = K / N;
  const by = {};
  for (const r of fit) { const c = r.cell ?? 'unknown'; (by[c] ??= { k: 0, n: 0, books: 0 }); by[c].k += r.k; by[c].n += r.n; by[c].books += 1; }
  const per = N / fit.length; // pages per book, so m books = m*per pseudo-pages
  const table = Object.fromEntries(Object.entries(by).map(([c, v]) => [c, { ...v, rate: (v.k + M * per * overall) / (v.n + M * per) }]));
  const big = new Set(Object.keys(table).filter((c) => !c.startsWith('other/')));
  return { overall, table, big };
}
const newRisk = (T, r) => { const c = cellOf(r.b, T.big); return (T.table[c] ?? T.table[`other/${formOf(r.b)}`])?.rate ?? T.overall; };
const reads = (r) => 1 + Math.log1p(r.b.human_read_count ?? 0);

// ---- metrics ----
/** Page AUC: each page carries its book's score; P(score of a page with a finding > score of a clean page), ties half. */
function auc(ev, s) {
  const pts = ev.map((r, i) => ({ s: s[i], pos: r.k, neg: r.n - r.k })).sort((a, b) => a.s - b.s);
  let negBelow = 0, num = 0, P = 0, Nn = 0;
  for (let i = 0; i < pts.length;) {
    let j = i, pos = 0, neg = 0;
    while (j < pts.length && pts[j].s === pts[i].s) { pos += pts[j].pos; neg += pts[j].neg; j++; }
    num += pos * (negBelow + neg / 2); negBelow += neg; P += pos; Nn += neg; i = j;
  }
  return P && Nn ? num / (P * Nn) : NaN;
}
/** Page rate with a finding in the top decile of books by score (ties broken by a seeded shuffle). */
function topDecile(ev, s, seed = 1) {
  const rng = mulberry32(seed);
  const idx = ev.map((_, i) => [s[i], rng(), i]).sort((a, b) => b[0] - a[0] || a[1] - b[1]).slice(0, Math.max(1, Math.round(ev.length / 10)));
  const k = idx.reduce((a, [, , i]) => a + ev[i].k, 0), n = idx.reduce((a, [, , i]) => a + ev[i].n, 0);
  return k / n;
}
/** Reader-weighted harm found per check in the top decile: mean of (1 + log1p(reads)) x page share with a finding. */
function topDecileHarm(ev, s, seed = 1) {
  const rng = mulberry32(seed);
  const idx = ev.map((_, i) => [s[i], rng(), i]).sort((a, b) => b[0] - a[0] || a[1] - b[1]).slice(0, Math.max(1, Math.round(ev.length / 10)));
  return idx.reduce((a, [, , i]) => a + reads(ev[i]) * (ev[i].k / ev[i].n), 0) / idx.length;
}
const rate = (ev) => ev.reduce((a, r) => a + r.k, 0) / ev.reduce((a, r) => a + r.n, 0);
function compare(ev, T, label) {
  const so = ev.map(oldRisk), sn = ev.map((r) => newRisk(T, r));
  const dOld = ev.map((r, i) => reads(r) * so[i]), dNew = ev.map((r, i) => reads(r) * sn[i]);
  const out = { label, books: ev.length, pages: ev.reduce((a, r) => a + r.n, 0), rate: rate(ev),
    auc_old: auc(ev, so), auc_new: auc(ev, sn), auc_reads_only: auc(ev, ev.map(reads)),
    auc_draw_old: auc(ev, dOld), auc_draw_new: auc(ev, dNew),
    top10_old: topDecile(ev, so), top10_new: topDecile(ev, sn), top10_draw_old: topDecile(ev, dOld), top10_draw_new: topDecile(ev, dNew),
    harm10_draw_old: topDecileHarm(ev, dOld), harm10_draw_new: topDecileHarm(ev, dNew), harm10_reads_only: topDecileHarm(ev, ev.map(reads)) };
  if (BOOT) {
    const rng = mulberry32(8632), byBook = new Map();
    ev.forEach((r, i) => { (byBook.get(r.book_id) ?? byBook.set(r.book_id, []).get(r.book_id)).push(i); });
    const keys = [...byBook.keys()], diffs = [], ddiffs = [];
    for (let bI = 0; bI < BOOT; bI++) {
      const pick = []; for (let j = 0; j < keys.length; j++) pick.push(...byBook.get(keys[Math.floor(rng() * keys.length)]));
      const e = pick.map((i) => ev[i]);
      diffs.push(auc(e, pick.map((i) => sn[i])) - auc(e, pick.map((i) => so[i])));
      ddiffs.push(topDecile(e, pick.map((i) => dNew[i])) - topDecile(e, pick.map((i) => dOld[i])));
    }
    const ci = (d) => { d.sort((a, b) => a - b); return [d[Math.floor(0.025 * d.length)], d[Math.floor(0.975 * d.length)]]; };
    out.auc_diff_ci = ci(diffs); out.top10_draw_diff_ci = ci(ddiffs);
  }
  return out;
}

// temporal split
const fitT = rows.filter((r) => r.stratum === 'uniform' && r.t < SPLIT);
const fitIds = new Set(fitT.map((r) => r.book_id));
const evT = rows.filter((r) => r.t >= SPLIT && !fitIds.has(r.book_id));
const T1 = fitTable(fitT);
const results = [compare(evT, T1, 'temporal: eval all strata'), compare(evT.filter((r) => r.stratum === 'risk'), T1, 'temporal: eval risk stratum only'),
  compare(evT.filter((r) => r.stratum === 'uniform'), T1, 'temporal: eval uniform stratum only')];

// book-grouped 5-fold cross-fit over every uniform check (each book scored by a table fit without it)
const uni = rows.filter((r) => r.stratum === 'uniform');
const fold = (id) => [...id].reduce((h, ch) => (h * 31 + ch.charCodeAt(0)) >>> 0, 7) % 5;
const cf = []; const cfNew = [];
for (let f = 0; f < 5; f++) {
  const T = fitTable(uni.filter((r) => fold(r.book_id) !== f));
  for (const r of uni.filter((x) => fold(x.book_id) === f)) { cf.push(r); cfNew.push(newRisk(T, r)); }
}
{ const so = cf.map(oldRisk); results.push({ label: 'cross-fit: uniform, 5 book folds', books: cf.length, pages: cf.reduce((a, r) => a + r.n, 0), rate: rate(cf),
  auc_old: auc(cf, so), auc_new: auc(cf, cfNew), top10_old: topDecile(cf, so), top10_new: topDecile(cf, cfNew) }); }

// the old table's spread, and why the deployed draw reads below uniform: cell mix of each stratum
const mix = (X) => { const m = {}; for (const r of X) { const c = cellOf(r.b, T1.big); m[c] = (m[c] ?? 0) + 1; } return Object.entries(m).sort((a, b) => b[1] - a[1]).slice(0, 8); };
const oldSpread = [...new Set(rows.map(oldRisk).map((x) => x.toFixed(3)))].sort();
const report = { built_at: new Date().toISOString(), split: new Date(SPLIT).toISOString().slice(0, 10), m: M, checks: rows.length,
  strata: { uniform: rows.filter((r) => r.stratum === 'uniform').length, risk: rows.filter((r) => r.stratum === 'risk').length },
  engine_known: rows.filter((r) => engineOf(r.book_id)).length, old_table_values: oldSpread, old_overall: OVERALL, old_rates_keys: Object.keys(RATES),
  fit_all: Object.fromEntries(Object.entries(fitTable(uni).table).sort((a, b) => b[1].rate - a[1].rate).map(([c, v]) => [c, { books: v.books, rate: +v.rate.toFixed(3) }])),
  fit_table: Object.fromEntries(Object.entries(T1.table).sort((a, b) => b[1].rate - a[1].rate).map(([c, v]) => [c, { books: v.books, rate: +v.rate.toFixed(3) }])),
  stratum_rate: { uniform: rate(rows.filter((r) => r.stratum === 'uniform')), risk: rate(rows.filter((r) => r.stratum === 'risk')) },
  mix: { uniform: mix(rows.filter((r) => r.stratum === 'uniform')), risk: mix(rows.filter((r) => r.stratum === 'risk')) },
  reads_median: { uniform: med(rows.filter((r) => r.stratum === 'uniform').map((r) => r.b.human_read_count ?? 0)), risk: med(rows.filter((r) => r.stratum === 'risk').map((r) => r.b.human_read_count ?? 0)) },
  results };
function med(a) { a = a.slice().sort((x, y) => x - y); return a[Math.floor(a.length / 2)]; }
console.log(JSON.stringify(report, (k, v) => (typeof v === 'number' && !Number.isInteger(v) ? +v.toFixed(4) : v), 2));
if (OUT) fs.writeFileSync(OUT, JSON.stringify(report, null, 2) + '\n');
