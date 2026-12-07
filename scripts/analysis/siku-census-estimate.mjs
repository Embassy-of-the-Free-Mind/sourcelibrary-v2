#!/usr/bin/env node
/**
 * Translated share of the Siku Zongmu (#784) from the n=1,000 blind draw: two instruments on every work (agy Flash-low
 * grounded, blind Sonnet), an Opus verifier on every positive, partial and dispute.
 *
 * PRIOR ART: scripts/analysis/translation-share-estimate.mjs — the European estimator (#7751, #783): binary translated vs
 * not found, Wilson 95%, unsure and container left out of the denominator. It reads Mongo-built frames under
 * scripts/output/ and settles disputes on a subset only; here both reads cover every work and every positive is verified,
 * so the final verdict is the verifier's wherever it ran, and the sensitivity is two-instrument capture–recapture.
 *
 * Final verdict per work: the Opus verifier's where it ran; else the two reads agree that nothing was found.
 * Origin: N = translated, composed in Chinese, same work; V = translated, and the work is a Chinese translation of a
 * work from another language (or the English is from that original). Partial = excerpts only (verdict not translated).
 * Sensitivity: truth = verified positives. agy's sensitivity = m/n2, Sonnet's = m/n1 (n1, n2 = verified positives each
 * read found, m = both). Chapman N̂ = (n1+1)(n2+1)/(m+1) − 1 estimates the positives in the draw, including those both
 * missed (assumes the two reads miss independently; positive dependence makes N̂ low). 2,000-rep bootstrap over works.
 *
 * Usage: node scripts/analysis/siku-census-estimate.mjs --agy 'out/agy-s*.jsonl' --sonnet out/sonnet.jsonl --opus out/opus.jsonl
 * Writes scripts/analysis/eval-data/siku-census-784/{siku-final-verdicts.jsonl,siku-estimate.json}
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'eval-data/siku-census-784');
const arg = (k, d) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d; };
const files = (spec) => spec.split(',').flatMap((s) => {
  if (!s.includes('*')) return [s];
  const d = path.dirname(s), re = new RegExp('^' + path.basename(s).replace(/\./g, '\\.').replace('*', '.*') + '$');
  return fs.readdirSync(d).filter((f) => re.test(f)).map((f) => path.join(d, f));
});
const readV = (spec) => { const m = new Map(); for (const f of files(spec)) if (fs.existsSync(f)) for (const l of fs.readFileSync(f, 'utf8').split('\n')) {
  if (!l.trim()) continue; const r = JSON.parse(l); if (r.translation_verdict && r.translation_verdict !== 'FAIL') m.set(r.key, r); } return m; };
const G = readV(arg('agy')), S = readV(arg('sonnet')), O = readV(arg('opus', '/dev/null'));
const blind = JSON.parse(fs.readFileSync(path.join(DIR, 'siku-blind.json'), 'utf8'));
const FRAME_N = blind.frame_n;

const tri = (v) => !v ? null : v.relationship === 'container' ? 'unsure' : v.translation_verdict === 'translated' ? 'translated' : v.translation_verdict === 'untranslated' ? 'not_found' : 'unsure';
const isPos = (v) => v && (v.translation_verdict === 'translated' || v.relationship === 'partial');
const wilson = (k, n, z = 1.96) => { if (!n) return null; const p = k / n, d = 1 + z * z / n, c = (p + z * z / (2 * n)) / d, h = (z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n))) / d; return { k, n, p: +p.toFixed(4), lo: +Math.max(0, c - h).toFixed(4), hi: +Math.min(1, c + h).toFixed(4) }; };
const yr = (x) => { const n = parseInt(String(x ?? '').match(/-?\d{3,4}/)?.[0], 10); return Number.isFinite(n) ? n : null; };
const groupOfYear = (y) => y == null ? 'unknown' : y < 960 ? 'pre-Song' : y < 1368 ? 'Song-Yuan' : y < 1644 ? 'Ming' : 'Qing';

const rows = []; const missing = { agy: 0, sonnet: 0, verify: 0 };
for (const w of blind.works) {
  const g = G.get(w.key), s = S.get(w.key), o = O.get(w.key);
  if (!g) missing.agy++; if (!s) missing.sonnet++;
  const needsVerify = isPos(g) || isPos(s) || (g && s && tri(g) !== tri(s));
  if (needsVerify && !o) missing.verify++;
  const fin = o ?? (g && s && !needsVerify ? g : null);
  if (!fin) { rows.push({ key: w.key, frame_key: w.frame_key, final: null }); continue; }
  const final = tri(fin);
  const origin = fin.origin ?? null;
  const tag = final !== 'translated' ? (fin.relationship === 'partial' ? 'partial' : null)
    : (origin === 'translated_into_chinese' || fin.relationship === 'different_source_language') ? 'V' : 'N';
  const comp = yr(o?.composition_year_est) ?? yr(g?.composition_year_est) ?? yr(s?.composition_year_est);
  rows.push({ key: w.key, frame_key: w.frame_key, title_zh: w.title_zh, author_zh: w.author_zh, dynasty: w.dynasty, part: w.part, class: w.class, cunmu: w.cunmu,
    dynasty_group: w.dynasty_group !== 'unknown' ? w.dynasty_group : groupOfYear(comp), dynasty_from: w.dynasty_group !== 'unknown' ? 'catalogue' : 'composition_year_est',
    composition_year_est: comp, agy: tri(g), sonnet: tri(s), verified: o ? tri(o) : null, final, tag, relationship: fin.relationship ?? null, origin, origin_source: fin.origin_source ?? null,
    prior: fin.prior ?? null, translator: fin.translator ?? null, publisher: fin.publisher ?? null,
    first_english_year: yr(fin.first_english_year) ?? yr(fin.translation_year), first_english_source: fin.first_english_source ?? fin.evidence_url ?? null,
    evidence_strength: fin.evidence_strength ?? null, agy_no_search: !!g?.no_search });
}
const done = rows.filter((r) => r.final);
const wp = done.filter((r) => r.final !== 'unsure');
const shareOf = (rs, pred) => { const x = rs.filter((r) => r.final && r.final !== 'unsure'); return wilson(x.filter(pred).length, x.length); };
const N = (r) => r.tag === 'N', NV = (r) => r.tag === 'N' || r.tag === 'V', PART = (r) => r.tag === 'partial', ANYEN = (r) => NV(r) || PART(r);
const proj = (w) => w && { works: Math.round(w.p * FRAME_N), lo: Math.round(w.lo * FRAME_N), hi: Math.round(w.hi * FRAME_N) };
const cut = (key, order) => Object.fromEntries((order ?? [...new Set(wp.map((r) => r[key]))].sort()).map((v) => {
  const rs = wp.filter((r) => r[key] === v); return [String(v), { n: rs.length, N: shareOf(rs, N), NV: shareOf(rs, NV), partial: shareOf(rs, PART) }]; }));

// Capture–recapture over the verified positives (any translated, N+V).
function cr(rs) {
  const P = rs.filter((r) => r.final === 'translated');
  const n1 = P.filter((r) => r.agy === 'translated').length, n2 = P.filter((r) => r.sonnet === 'translated').length;
  const m = P.filter((r) => r.agy === 'translated' && r.sonnet === 'translated').length;
  const chap = (n1 + 1) * (n2 + 1) / (m + 1) - 1;
  return { verified_positives: P.length, found_by_agy: n1, found_by_sonnet: n2, found_by_both: m, found_by_neither_read: P.length - (n1 + n2 - m),
    sens_agy: n2 ? +(m / n2).toFixed(3) : null, sens_sonnet: n1 ? +(m / n1).toFixed(3) : null, chapman_positives: +chap.toFixed(2),
    est_missed_by_both: +Math.max(0, chap - (n1 + n2 - m)).toFixed(2) };
}
const crAll = cr(wp), crN = cr(wp.map((r) => (r.final === 'translated' && r.tag !== 'N') ? { ...r, final: 'not_found' } : r));
let a = 784; const rnd = () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
function boot(pred, reps = 2000) {
  const xs = [];
  for (let b = 0; b < reps; b++) {
    const s = wp.map(() => wp[(rnd() * wp.length) | 0]);
    const sp = s.map((r) => (r.final === 'translated' && !pred(r)) ? { ...r, final: 'not_found' } : r);
    const c = cr(sp); const k = sp.filter((r) => r.final === 'translated').length;
    xs.push((k + c.est_missed_by_both) / s.length);
  }
  xs.sort((x, y) => x - y); return { lo: +xs[Math.floor(0.025 * reps)].toFixed(4), hi: +xs[Math.floor(0.975 * reps)].toFixed(4) };
}
const adj = (c, pred) => { const k = wp.filter((r) => r.final === 'translated' && pred(r)).length; const p = (k + c.est_missed_by_both) / wp.length; const b = boot(pred);
  return { p: +p.toFixed(4), ...b, works: Math.round(p * FRAME_N), works_lo: Math.round(b.lo * FRAME_N), works_hi: Math.round(b.hi * FRAME_N) }; };

const window = wp.filter((r) => r.composition_year_est != null ? (r.composition_year_est >= 1368 && r.composition_year_est <= 1700) : r.dynasty_group === 'Ming');
const decade = {}; for (const r of wp.filter(NV)) { const d = r.first_english_year ? `${Math.floor(r.first_english_year / 10) * 10}s` : 'unknown'; (decade[d] ??= []).push(r.key); }
const pairs = wp.filter((r) => r.agy && r.sonnet);
const agree = pairs.filter((r) => r.agy === r.sonnet).length;
const out = {
  generated: new Date().toISOString().slice(0, 10), issue: '#784', frame: 'Siku Quanshu Zongmu (zh.wikisource)', frame_n: FRAME_N, seed: blind.seed,
  n_drawn: blind.works.length, n_final: done.length, n_well_posed: wp.length, unsure_or_container: done.length - wp.length, missing,
  N: { ...shareOf(wp, N), projected: proj(shareOf(wp, N)) }, NV: { ...shareOf(wp, NV), projected: proj(shareOf(wp, NV)) },
  partial_only: { ...shareOf(wp, PART), projected: proj(shareOf(wp, PART)) }, any_english_incl_partial: { ...shareOf(wp, ANYEN), projected: proj(shareOf(wp, ANYEN)) },
  adjusted_capture_recapture: { NV: adj(crAll, NV), N: adj(crN, N) }, capture_recapture: { NV: crAll, N: crN },
  agy_alone_translated: wilson(pairs.filter((r) => r.agy === 'translated').length, wp.filter((r) => r.agy).length),
  sonnet_alone_translated: wilson(pairs.filter((r) => r.sonnet === 'translated').length, wp.filter((r) => r.sonnet).length),
  agreement_agy_sonnet: { n: pairs.length, agree, disputes: pairs.length - agree },
  verified_n: rows.filter((r) => r.verified).length,
  rejected_by_verifier: { agy: wp.filter((r) => r.agy === 'translated' && r.final !== 'translated').length, sonnet: wp.filter((r) => r.sonnet === 'translated' && r.final !== 'translated').length },
  by_dynasty: cut('dynasty_group', ['pre-Song', 'Song-Yuan', 'Ming', 'Qing', 'unknown']),
  by_part: cut('part', ['經', '史', '子', '集']), by_status: cut('cunmu', [false, true]),
  window_1368_1700: { n: window.length, N: shareOf(window, N), NV: shareOf(window, NV), partial: shareOf(window, PART) },
  pace_first_english_by_decade: Object.fromEntries(Object.entries(decade).sort().map(([d, ks]) => [d, ks.length])),
  agy_answered_without_search: wp.filter((r) => r.agy_no_search).length,
};
fs.writeFileSync(path.join(DIR, 'siku-final-verdicts.jsonl'), rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
fs.writeFileSync(path.join(DIR, 'siku-estimate.json'), JSON.stringify(out, null, 2));
const pc = (w) => w ? `${(100 * w.p).toFixed(2)}% [${(100 * w.lo).toFixed(2)}–${(100 * w.hi).toFixed(2)}] (${w.k}/${w.n})` : 'n/a';
console.log(`final ${done.length}/${blind.works.length}, well-posed ${wp.length}; missing`, missing);
console.log(`N ${pc(out.N)} · N+V ${pc(out.NV)} · partial ${pc(out.partial_only)} · agree ${agree}/${pairs.length}`);
console.log('capture-recapture N+V', crAll, 'adjusted', out.adjusted_capture_recapture.NV);
