#!/usr/bin/env node
/**
 * PRIOR ART: scripts/lib/ocr-english-checks.mjs `sentenceShortfall` and scripts/eval/error-zoo/detector-suite.mjs score
 * sentence counts per PAGE (T9 AUC 0.55), which cannot see a paragraph lost from a long page; they are reused here as
 * the baseline. scripts/eval/error-zoo/fetch-pages.mjs fetches every label's page plus neighbours and has no freshness
 * check against the label, so it does not fit a test that must use only text the reader saw.
 *
 * t9-paragraph-check.mjs — the next test of v3#45: do paragraph-aligned counts find T9 (silent omission in the English)?
 *   node --env-file=<env> scripts/eval/error-zoo/t9-paragraph-check.mjs fetch <labels.jsonl> <pages.jsonl>   (read-only)
 *   node scripts/eval/error-zoo/t9-paragraph-check.mjs score <labels.jsonl> <pages.jsonl> <out.json>
 * No model, no writes. Thresholds below were fixed before any page text was fetched.
 */
import fs from 'node:fs';
import { body, langKey, sentenceCount, sentenceShortfall } from '../../lib/ocr-english-checks.mjs';

const [mode, LABELS, PAGES, OUT] = process.argv.slice(2);
const FLAG_AT = 0.2, LEN_FLOOR = 0.5, SENT_FLOOR = 0.6, SKIP_COST = 2, MIN_NORM_PAGES = 30, T9_RANDOM_RATE = 0.022;
const readJsonl = (f) => fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
const serious = (r) => (r.errors || []).filter((e) => e.severity === 'serious');
const isWeeklyRandom = (r) => /^spare_audit/.test(r.source) && r.selection === 'random' && r.exposure === 'served';
const isPf = (r) => r.method === 'paired-fifths-check';
const hasT9 = (r) => serious(r).some((e) => e.class === 'T9');

if (mode === 'fetch') {
  const { MongoClient } = await import('mongodb');
  const ids = [...new Set(readJsonl(LABELS).filter((r) => r.page_id && (hasT9(r) || isPf(r))).map((r) => r.page_id))];
  const client = await MongoClient.connect(process.env.MONGODB_URI);
  const db = client.db('bookstore'), out = fs.createWriteStream(PAGES), lang = new Map();
  try {
    for (let i = 0; i < ids.length; i += 200) {
      const batch = ids.slice(i, i + 200);
      const docs = await db.collection('pages').find({ id: { $in: batch } }, { projection: { id: 1, book_id: 1, 'ocr.data': 1, 'ocr.updated_at': 1, 'translation.data': 1, 'translation.updated_at': 1 } }).toArray();
      const need = [...new Set(docs.map((d) => d.book_id).filter((b) => !lang.has(b)))];
      if (need.length) for (const b of await db.collection('books').find({ id: { $in: need } }, { projection: { id: 1, language: 1 } }).toArray()) lang.set(b.id, b.language);
      for (const d of docs) out.write(JSON.stringify({ page_id: d.id, book_id: d.book_id, language: lang.get(d.book_id) ?? null, ocr_text: d.ocr?.data ?? null, translation: d.translation?.data ?? null, ocr_updated_at: d.ocr?.updated_at ?? null, tr_updated_at: d.translation?.updated_at ?? null }) + '\n');
      await new Promise((r) => setTimeout(r, 150));
    }
  } finally { out.end(); await client.close(); }
  console.log('asked', ids.length);
  process.exit(0);
}

// ── the check ──────────────────────────────────────────────────────────────────────────────
const paragraphs = (t) => body(String(t || '').replace(/<(note|gloss)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ')).split(/\n\s*\n/).map((s) => s.trim()).filter(Boolean);
const isCjk = (k) => k === 'cjk';

/** Monotone alignment of source to English paragraphs. Returns [[srcIdx…],[enIdx…]] units. */
export function align(src, en, ratio) {
  const n = src.length, m = en.length, cost = Array.from({ length: n + 1 }, () => new Float64Array(m + 1).fill(Infinity)), back = Array.from({ length: n + 1 }, () => new Array(m + 1));
  cost[0][0] = 0;
  const len = (a, i, k) => a.slice(i, i + k).reduce((s, x) => s + x.length, 0);
  for (let i = 0; i <= n; i++) for (let j = 0; j <= m; j++) {
    if (cost[i][j] === Infinity) continue;
    for (const [a, b] of [[1, 1], [1, 2], [2, 1], [2, 2], [1, 0], [0, 1]]) {
      if (i + a > n || j + b > m) continue;
      const c = a && b ? Math.abs(Math.log(Math.max(len(en, j, b), 1) / Math.max(len(src, i, a) * ratio, 1))) : SKIP_COST;
      if (cost[i][j] + c < cost[i + a][j + b]) { cost[i + a][j + b] = cost[i][j] + c; back[i + a][j + b] = [a, b]; }
    }
  }
  const units = [];
  for (let i = n, j = m; i > 0 || j > 0;) { const [a, b] = back[i][j]; units.unshift([src.slice(i - a, i), en.slice(j - b, j)]); i -= a; j -= b; }
  return units;
}

/** Share of source characters in aligned units whose English is short against the language norm; null = unjudgeable. */
export function paragraphShortfall(ocr, en, key, norm) {
  const src = paragraphs(ocr), eng = paragraphs(en);
  if (src.length < 2 || !eng.length || !norm) return null;
  const min = isCjk(key) ? 30 : 80;
  let total = 0, short = 0;
  for (const [s, e] of align(src, eng, norm.len)) {
    const st = s.join('\n\n'), et = e.join('\n\n'), L = st.length;
    if (!L) continue;
    total += L;
    if (L < min) continue;
    const ss = sentenceCount(st), lowLen = et.length / L < LEN_FLOOR * norm.len, lowSent = ss >= 2 && sentenceCount(et) / ss < SENT_FLOOR * norm.sent;
    if (!et.length || lowLen || lowSent) short += L;
  }
  return total ? short / total : null;
}

if (mode !== 'score') { console.error('usage: t9-paragraph-check.mjs fetch|score …'); process.exit(2); }
const median = (a) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.floor(s.length / 2)] : null; };
const labels = readJsonl(LABELS).filter((r) => r.page_id);
const live = new Map(readJsonl(PAGES).map((p) => [p.page_id, p]));
const iso = (d) => (d ? new Date(d).toISOString() : null);
// The text the reader saw: the weekly audit's labels carry it; a book check's label must still match the stored timestamps.
const seen = (r) => {
  if (r.stale !== false) return null;
  if (r.ocr_text && r.translation) return { page_id: r.page_id, book_id: r.book_id, language: r.language, ocr_text: r.ocr_text, translation: r.translation };
  const p = live.get(r.page_id);
  if (!p?.ocr_text || !p?.translation) return null;
  return iso(p.ocr_updated_at) === iso(r.ocr_updated_at_check) && iso(p.tr_updated_at) === iso(r.tr_updated_at_check) ? p : null;
};
const blocked = new Set(labels.filter((r) => serious(r).length).map((r) => r.page_id));
const texts = new Map();
for (const r of labels) { const t = seen(r); if (t && !texts.has(r.page_id)) texts.set(r.page_id, t); }

const byLang = new Map();
for (const p of texts.values()) {
  const k = langKey(p.language) || String(p.language || '?'), b = byLang.get(k) || { len: [], sent: [] }; byLang.set(k, b);
  const s = sentenceShortfall(p.ocr_text, p.translation); if (s.lenRatio != null) b.len.push(s.lenRatio); if (s.ratio != null) b.sent.push(s.ratio);
}
const NORM = new Map([...byLang].filter(([, b]) => b.len.length >= MIN_NORM_PAGES && b.sent.length >= MIN_NORM_PAGES).map(([k, b]) => [k, { len: median(b.len), sent: median(b.sent) }]));
const scoreOf = (p) => {
  const k = langKey(p.language) || String(p.language || '?'), norm = NORM.get(k), s = sentenceShortfall(p.ocr_text, p.translation);
  return { para: paragraphShortfall(p.ocr_text, p.translation, k, norm), base: s.ratio == null || !norm ? null : norm.sent / Math.max(s.ratio, 0.01) };
};
const half = (b) => (parseInt(String(b).slice(-2), 16) % 2 ? 'B' : 'A');
function auc(P, N) { let s = 0; for (const a of P) for (const b of N) s += a > b ? 1 : a === b ? 0.5 : 0; return P.length && N.length ? s / (P.length * N.length) : null; }
function wilson(k, n) { if (!n) return [null, null]; const z = 1.96, p = k / n, d = 1 + z * z / n, c = p + z * z / (2 * n), w = z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)); return [(c - w) / d, (c + w) / d].map((x) => +x.toFixed(3)); }
let seed = 8632; const rnd = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32;
function bootDiff(pos, neg, draws = 1000) {
  const group = (xs) => { const m = new Map(); for (const x of xs) (m.get(x.book) || m.set(x.book, []).get(x.book)).push(x); return [...m.values()]; };
  const gp = group(pos), gn = group(neg), out = [];
  const pick = (g) => Array.from({ length: g.length }, () => g[Math.floor(rnd() * g.length)]).flat();
  for (let i = 0; i < draws; i++) { const p = pick(gp), n = pick(gn); out.push([auc(p.map((x) => x.para0), n.map((x) => x.para0)), auc(p.map((x) => x.base0), n.map((x) => x.base0))]); }
  const q = (a, f) => +[...a].sort((x, y) => x - y)[Math.floor(f * (a.length - 1))].toFixed(3);
  const para = out.map((x) => x[0]), diff = out.map((x) => x[0] - x[1]);
  return { para_auc_ci: [q(para, 0.025), q(para, 0.975)], diff_vs_baseline_ci: [q(diff, 0.025), q(diff, 0.975)] };
}
const row = (id) => { const p = texts.get(id), s = scoreOf(p); return { id, book: p.book_id, half: half(p.book_id), para: s.para, base: s.base, para0: s.para ?? 0, base0: s.base ?? 0 }; };
const posIds = new Set(labels.filter((r) => hasT9(r) && seen(r)).map((r) => r.page_id));
const frames = {
  P_paired_fifths: { pos: new Set(labels.filter((r) => isPf(r) && hasT9(r) && seen(r)).map((r) => r.page_id)), neg: new Set(labels.filter((r) => isPf(r) && seen(r) && !blocked.has(r.page_id)).map((r) => r.page_id)) },
  W_weekly_random_negatives: { pos: posIds, neg: new Set(labels.filter((r) => isWeeklyRandom(r) && seen(r) && !blocked.has(r.page_id)).map((r) => r.page_id)) },
};
const report = { generated_at: new Date().toISOString(), flag_at: FLAG_AT, norms: Object.fromEntries(NORM), frames: {} };
for (const [name, f] of Object.entries(frames)) {
  report.frames[name] = {};
  for (const part of ['A', 'B', 'all']) {
    const pos = [...f.pos].map(row).filter((x) => part === 'all' || x.half === part), neg = [...f.neg].map(row).filter((x) => part === 'all' || x.half === part);
    const kp = pos.filter((x) => x.para0 >= FLAG_AT).length, kn = neg.filter((x) => x.para0 >= FLAG_AT).length;
    const bp = pos.filter((x) => x.base0 >= 1 / 0.7).length, bn = neg.filter((x) => x.base0 >= 1 / 0.7).length;
    const rec = pos.length ? kp / pos.length : 0, fpr = neg.length ? kn / neg.length : 0, prec = rec * T9_RANDOM_RATE / ((rec * T9_RANDOM_RATE + fpr * (1 - T9_RANDOM_RATE)) || 1);
    const sc = (a) => a.filter((x) => x.para != null);
    report.frames[name][part] = { pos: pos.length, neg: neg.length, books_pos: new Set(pos.map((x) => x.book)).size, books_neg: new Set(neg.map((x) => x.book)).size,
      scored_pos: sc(pos).length, scored_neg: sc(neg).length, recall: +rec.toFixed(3), recall_ci: wilson(kp, pos.length), false_flag: +fpr.toFixed(3), false_flag_ci: wilson(kn, neg.length), precision_at_t9_rate: +prec.toFixed(3),
      auc_all_pages: +auc(pos.map((x) => x.para0), neg.map((x) => x.para0)).toFixed(3), auc_scored_only: sc(pos).length && sc(neg).length ? +auc(sc(pos).map((x) => x.para), sc(neg).map((x) => x.para)).toFixed(3) : null,
      baseline: { recall: +(pos.length ? bp / pos.length : 0).toFixed(3), false_flag: +(neg.length ? bn / neg.length : 0).toFixed(3), auc_all_pages: +auc(pos.map((x) => x.base0), neg.map((x) => x.base0)).toFixed(3) },
      ...bootDiff(pos, neg) };
  }
}
// Control added after the first read of the result, so it is a diagnostic and not part of the fixed test: plant a known
// loss on clean pages. If the check finds planted losses and misses the real ones, real T9 is not paragraph-sized.
{
  const clean = [...frames.P_paired_fifths.neg].map((id) => texts.get(id)).filter((p) => paragraphs(p.translation).length >= 3);
  const planted = (cut) => { let k = 0, n = 0; for (const p of clean) { const key = langKey(p.language) || String(p.language || '?'), norm = NORM.get(key), en = paragraphs(p.translation); const i = en.reduce((b, x, j) => (x.length > en[b].length ? j : b), 0); const v = paragraphShortfall(p.ocr_text, cut(en, i).join('\n\n'), key, norm); if (v == null) continue; n++; if (v >= FLAG_AT) k++; } return { pages: n, flagged: k, recall: +(k / (n || 1)).toFixed(3), ci: wilson(k, n) }; };
  report.planted_control = {
    longest_paragraph_removed: planted((en, i) => en.filter((_, j) => j !== i)),
    second_half_of_longest_paragraph_removed: planted((en, i) => en.map((x, j) => (j === i ? x.slice(0, Math.floor(x.length / 2)) : x))),
  };
}
fs.writeFileSync(OUT, JSON.stringify(report, null, 1));
console.log(JSON.stringify(report.frames, null, 1));
