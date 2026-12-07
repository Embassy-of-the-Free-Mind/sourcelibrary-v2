#!/usr/bin/env node
// PRIOR ART: scripts/eval/typed-refs-6012/lib.mjs foldLatin (the fold, imported) and ground-truth-5935/lib.mjs bodyText
// (its tag list). bodyText does not fit: it drops margins, running heads, signatures and page numbers, which the two GPU
// drafts read as plain lines, so it would score layout as disagreement. Here only the elements that are NOT printed
// text (the OCR prompt's metadata) are dropped with their content; every other tag is dropped and its text kept.
/**
 * Agreement scores for #1441 (pre-registration §3). Pure; no network.
 *   node scripts/eval/agree-route-1441/agree.mjs --sample=sample.json --pero=pero.json --ovis=ovis.jsonl --out=scores.json
 * Per page: d_AB, d_AC, d_BC (Levenshtein / max length over folded letters), b_AB, b_AC, b_BC (1 − letter-trigram
 * multiset overlap / max trigram count), S1 = mean(d), S2 = mean(d_AB, d_AC), S3 = min(d_AB, d_AC), S4 = mean(b).
 */
import fs from 'node:fs';
import { foldLatin } from '../typed-refs-6012/lib.mjs';

const NOT_PRINTED = /<(scan-quality|language|script|page-type|meta|image-desc|vocab|warning|summary|keywords|detected-images)\b[^>]*>[\s\S]*?<\/\1>/gi;
export const prep = (t) => foldLatin(String(t || '').replace(NOT_PRINTED, ' ').replace(/<\/?[a-zA-Z][^<>]*>/g, ' ').replace(/[#*_|>`~\-\\$]/g, ' '));

export function lev(a, b) {
  if (a === b) return 0;
  if (!a.length) return b.length; if (!b.length) return a.length;
  let prev = new Uint32Array(b.length + 1), cur = new Uint32Array(b.length + 1);
  for (let j = 0; j <= b.length; j++) prev[j] = j;
  for (let i = 1; i <= a.length; i++) {
    cur[0] = i; const ca = a.charCodeAt(i - 1);
    for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (ca === b.charCodeAt(j - 1) ? 0 : 1));
    [prev, cur] = [cur, prev];
  }
  return prev[b.length];
}
export const d = (x, y) => (!x.length || !y.length ? 1 : lev(x, y) / Math.max(x.length, y.length, 1));
const tri = (s) => { const m = new Map(); for (let i = 0; i + 3 <= s.length; i++) { const g = s.slice(i, i + 3); m.set(g, (m.get(g) ?? 0) + 1); } return m; };
export function b(x, y) {
  if (!x.length || !y.length) return 1;
  const X = tri(x), Y = tri(y); let ov = 0, nx = 0, ny = 0;
  for (const v of X.values()) nx += v; for (const v of Y.values()) ny += v;
  for (const [g, v] of X) ov += Math.min(v, Y.get(g) ?? 0);
  return 1 - ov / Math.max(nx, ny, 1);
}
const mean = (a) => a.reduce((s, x) => s + x, 0) / a.length;

if (import.meta.url === `file://${process.argv[1]}`) {
  const arg = (n) => process.argv.find((x) => x.startsWith(`--${n}=`))?.slice(n.length + 3);
  const S = JSON.parse(fs.readFileSync(arg('sample'), 'utf8'));
  const P = JSON.parse(fs.readFileSync(arg('pero'), 'utf8'));
  const O = new Map(fs.readFileSync(arg('ovis'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)).map((r) => [r.page_id, r]));
  const rows = [];
  for (const p of S.pages) {
    const A = prep(p.text), B = prep(P[p.page_id]?.text), C = prep(O.get(p.page_id)?.text);
    const r = { page_id: p.page_id, book_id: p.book_id, half: p.half, stratum: p.stratum, letters: { A: A.length, B: B.length, C: C.length },
      ovis_finish: O.get(p.page_id)?.finish_reason ?? null, missing: [!P[p.page_id] && 'pero', !O.has(p.page_id) && 'ovis'].filter(Boolean),
      d_AB: d(A, B), d_AC: d(A, C), d_BC: d(B, C), b_AB: b(A, B), b_AC: b(A, C), b_BC: b(B, C) };
    r.S1 = mean([r.d_AB, r.d_AC, r.d_BC]); r.S2 = mean([r.d_AB, r.d_AC]); r.S3 = Math.min(r.d_AB, r.d_AC); r.S4 = mean([r.b_AB, r.b_AC, r.b_BC]);
    for (const k of Object.keys(r)) if (typeof r[k] === 'number') r[k] = +r[k].toFixed(4);
    rows.push(r);
  }
  fs.writeFileSync(arg('out'), JSON.stringify(rows, null, 1));
  console.log(`${rows.length} pages; missing pero ${rows.filter((r) => r.missing.includes('pero')).length}, ovis ${rows.filter((r) => r.missing.includes('ovis')).length}`);
}
