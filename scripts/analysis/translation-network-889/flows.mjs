#!/usr/bin/env node
/**
 * Translation network (#889), step 5: the flow table, the pairs file, the Sankey data and the headline shares.
 *
 * PRIOR ART: scripts/analysis/translation-share-two-instrument.mjs (#783) — its Wilson interval is reused; nothing builds
 * a source × target × period table.
 *
 * Precision adjustment. The Opus check (precision-check.mjs) gives, per stratum (matched / statement-only), the share of
 * relations whose match AND direction hold: p with a Wilson interval. A cell's adjusted count is its raw count × p of
 * its stratum, and its interval is the raw count × the Wilson bounds (a cell is too small to have its own precision;
 * this assumes precision does not vary by cell, which the paper must state).
 *
 * Reads (in --dir): relations.jsonl, precision.json (optional)
 * Writes (--out, the committed eval-data dir): pairs.jsonl.gz (USTC numbers and our fields only, #882 terms),
 *   flows.csv, sankey.json, summary.json (with --flow-precision: summary.vernacular_to_latin_adjusted)
 */
import fs from 'node:fs';
import zlib from 'node:zlib';
import path from 'node:path';

const arg = (k, d) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d; };
const DIR = arg('dir', process.env.JOB_SCRATCH || '.');
const OUT = arg('out', DIR);
fs.mkdirSync(OUT, { recursive: true });
const rels = fs.readFileSync(path.join(DIR, 'relations.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
const precF = path.join(DIR, arg('precision', 'precision.json')); // the draw scored on the published network
const prec = fs.existsSync(precF) ? JSON.parse(fs.readFileSync(precF, 'utf8')) : null;
const wilson = (k, n, z = 1.96) => { if (!n) return null; const p = k / n, d = 1 + z * z / n, c = (p + z * z / (2 * n)) / d, h = (z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n))) / d; return { k, n, p, lo: Math.max(0, c - h), hi: Math.min(1, c + h) }; };
const BIN = 25, Y0 = 1450;
const CLASSICAL = ['Greek', 'Hebrew', 'Arabic', 'Aramaic', 'Syriac'];
const bin = (y) => { const b = Y0 + Math.floor((y - Y0) / BIN) * BIN; return `${b}-${b + BIN - 1}`; };
const pOf = (kind) => prec?.both?.[kind] || prec?.both?.all || null; // {p, lo, hi}
// #937: the vernacular→Latin flow has its own precision draw (precision-check.mjs --flow vernacular-latin); when given,
// relations in that flow are weighted by it and every other relation by --precision, per stratum (matched / statement-only)
const fprecF = arg('flow-precision', null);
const fprec = fprecF && fs.existsSync(path.join(DIR, fprecF)) ? JSON.parse(fs.readFileSync(path.join(DIR, fprecF), 'utf8')) : null;
const fpOf = (kind) => fprec?.both?.[kind] || fprec?.both?.all || null;
const isVernLat = (r) => r.target === 'Latin' && r.source !== 'Latin' && !CLASSICAL.includes(r.source);
const weight = (r, f) => { const p = isVernLat(r) && fprec ? fpOf(r.kind) : pOf(r.kind); return p ? p[f] : null; };
const adjSum = (rs, f) => rs.reduce((t, r) => t + (weight(r, f) ?? 0), 0);

// pairs file: USTC numbers and our own fields only (no USTC titles, authors, imprints)
const gz = zlib.createGzip(); const ws = fs.createWriteStream(path.join(OUT, 'pairs.jsonl.gz')); gz.pipe(ws);
for (const r of rels) gz.write(JSON.stringify({ id: `${r.cid}:${r.target}`, kind: r.kind, source: r.source, target: r.target, original: r.original,
  rule: r.rule, agy_reviewed: !!r.reviewed, matched_via: r.via || null, orig_first_year: r.orig_year, trans_first_year: r.trans_year, lag: r.lag,
  orig_first_ustc: r.orig_sn, trans_first_ustc: r.trans_sn, orig_ustc: r.orig_sns, trans_ustc: r.trans_sns, anonymous: r.kind === 'statement_only' ? !!r.anonymous : false }) + '\n');
gz.end(); await new Promise((r) => ws.on('finish', r));

// flow table
const cells = new Map();
for (const r of rels) {
  if (!(r.trans_year >= 1450 && r.trans_year <= 1700)) continue;
  const k = `${r.source}\u0001${r.target}\u0001${bin(r.trans_year)}`;
  if (!cells.has(k)) cells.set(k, { source: r.source, target: r.target, period: bin(r.trans_year), matched: 0, statement_only: 0, lags: [] });
  const c = cells.get(k); c[r.kind]++; if (r.lag != null) c.lags.push(r.lag);
}
const med = (xs) => { if (!xs.length) return null; const s = xs.slice().sort((a, b) => a - b); return s[Math.floor(s.length / 2)]; };
const rows = [...cells.values()].map((c) => {
  const pm = pOf('matched'), ps = pOf('statement_only');
  const adj = (n, p, f) => (p ? n * p[f] : null);
  const a = (f) => (pm || ps ? (adj(c.matched, pm, f) ?? 0) + (adj(c.statement_only, ps, f) ?? 0) : null);
  return { ...c, raw: c.matched + c.statement_only, adjusted: a('p'), adjusted_lo: a('lo'), adjusted_hi: a('hi'), median_lag: med(c.lags), lags: undefined };
}).sort((a, b) => a.period.localeCompare(b.period) || b.raw - a.raw);
const r1 = (x) => (x == null ? '' : Math.round(x * 10) / 10);
fs.writeFileSync(path.join(OUT, 'flows.csv'), 'source,target,period,raw,matched,statement_only,adjusted,adjusted_lo,adjusted_hi,median_lag\n' +
  rows.map((r) => [r.source, r.target, r.period, r.raw, r.matched, r.statement_only, r1(r.adjusted), r1(r.adjusted_lo), r1(r.adjusted_hi), r.median_lag ?? ''].join(',')).join('\n') + '\n');

// Sankey: per period, links source → target (raw and adjusted); the slider steps through periods
const periods = [...new Set(rows.map((r) => r.period))].sort();
const sankey = { unit: 'translations (a work put into a language; first edition dated in the period)', periods,
  links: rows.map((r) => ({ period: r.period, source: r.source, target: r.target, value: r.raw, adjusted: r.adjusted })) };
fs.writeFileSync(path.join(OUT, 'sankey.json'), JSON.stringify(sankey));

// headline shares
const inFrame = rels.filter((r) => r.trans_year >= 1450 && r.trans_year <= 1700);
const share = (sel, of) => { const k = inFrame.filter((r) => of(r) && sel(r)).length, n = inFrame.filter(of).length; return wilson(k, n); };
// 1700 is the frame's last year and sits alone in a 1700-1724 bin
const byPeriod = periods.map((p) => {
  const rs = inFrame.filter((r) => bin(r.trans_year) === p);
  const intoLatin = rs.filter((r) => r.target === 'Latin');
  return { period: p, translations: rs.length, into_latin: intoLatin.length, vernacular_to_latin: intoLatin.filter((r) => !['Greek', 'Hebrew', 'Arabic', 'Aramaic', 'Syriac'].includes(r.source)).length,
    from_latin: rs.filter((r) => r.source === 'Latin').length, into_english: rs.filter((r) => r.target === 'English').length,
    share_into_latin: wilson(intoLatin.length, rs.length),
    // of the translations made FROM a vernacular, the share made into Latin (does Latin stop being a target?)
    from_vernacular: rs.filter((r) => r.source !== 'Latin' && !CLASSICAL.includes(r.source)).length,
    share_vernacular_into_latin: wilson(intoLatin.filter((r) => r.source !== 'Latin' && !CLASSICAL.includes(r.source)).length, rs.filter((r) => r.source !== 'Latin' && !CLASSICAL.includes(r.source)).length) };
});
const tally = (f) => { const t = {}; for (const r of inFrame) { const k = f(r); t[k] = (t[k] || 0) + 1; } return Object.entries(t).sort((a, b) => b[1] - a[1]); };
const summary = { generated: new Date().toISOString(), relations: rels.length, in_frame_1450_1700: inFrame.length,
  by_kind: tally((r) => r.kind), by_rule: tally((r) => r.rule), top_flows: tally((r) => `${r.source}→${r.target}`).slice(0, 40),
  vernacular_to_latin_share_of_all: share((r) => r.target === 'Latin' && !['Greek', 'Hebrew', 'Arabic', 'Aramaic', 'Syriac'].includes(r.source), () => true),
  into_latin_share_of_all: share((r) => r.target === 'Latin', () => true), by_period: byPeriod,
  lag_matched: (() => { const l = inFrame.filter((r) => r.lag != null && r.lag >= 0).map((r) => r.lag).sort((a, b) => a - b); return { n: l.length, median: l[Math.floor(l.length / 2)], p25: l[Math.floor(l.length / 4)], p75: l[Math.floor(3 * l.length / 4)] }; })(),
  precision: prec, flow_precision: fprec };
if (prec && fprec) {
  // precision-adjusted vernacular→Latin: numerator weighted by the flow draw; denominator by the flow draw for its own
  // members and by the whole-network draw for the rest. Point estimate only for shares (bounds per count below).
  const vl = inFrame.filter(isVernLat);
  const fromV = (rs) => rs.filter((r) => r.source !== 'Latin' && !CLASSICAL.includes(r.source));
  const cnt = (rs) => ({ raw: rs.length, adjusted: adjSum(rs, 'p'), adjusted_lo: adjSum(rs, 'lo'), adjusted_hi: adjSum(rs, 'hi') });
  summary.vernacular_to_latin_adjusted = { ...cnt(vl), share_of_all: adjSum(vl, 'p') / adjSum(inFrame, 'p'),
    by_period: periods.map((p) => { const rs = inFrame.filter((r) => bin(r.trans_year) === p); const v = rs.filter(isVernLat), fv = fromV(rs);
      return { period: p, ...cnt(v), from_vernacular_adjusted: adjSum(fv, 'p'), share_vernacular_into_latin_adjusted: adjSum(fv, 'p') ? adjSum(v, 'p') / adjSum(fv, 'p') : null }; }) };
}
fs.writeFileSync(path.join(OUT, 'summary.json'), JSON.stringify(summary, null, 1));
console.log(JSON.stringify({ ...summary, by_period: summary.by_period.map((p) => `${p.period}: ${p.translations} tr, ${p.into_latin} into Latin (${p.vernacular_to_latin} vern), ${p.from_latin} from Latin, ${p.into_english} into English`) }, null, 1));
