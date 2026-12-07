#!/usr/bin/env node
// PRIOR ART: scripts/eval/typed-refs-1043/score.mjs — its typed span (the typed page whole: body then notes, folded with
// foldLatin, at[i]..at[i+1]) and its readText are copied here rule for rule. It does not fit as is: it needs the whole
// #1043 work tree (align.mjs's per-source aligned-pages and pairs files for 138 books); #1441's side panel is 35 pages in
// two books, whose alignment is already committed (typed-refs-1043/results/aligned-pages.jsonl.gz).
/**
 * #1441 §7 side panel: folded CER of the stored 3 Flash read, PERO and OvisOCR3 against the typed TCP page, and how the
 * agreement scores track the stored read's CER (Spearman). Read-only on Mongo.
 *   node --env-file=… scripts/eval/agree-route-1441/tcp-cer.mjs --work=DIR (build-work.mjs --books=…) --pages=tcp-latin-pages.json \
 *     --pero=pero-tcp.json --ovis=ovis-tcp.jsonl --out=tcp-cer.json
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { MongoClient } from 'mongodb';
import { foldLatin } from '../typed-refs-6012/lib.mjs';
import { prep, lev, d, b } from './agree.mjs';

const arg = (n) => process.argv.find((x) => x.startsWith(`--${n}=`))?.slice(n.length + 3);
const WORK = arg('work');
const readJsonl = (f) => fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
const META_BLOCKS = /<(vocab|warning|page-num|language|script|page-type|columns|header|footer|sig|signature|catchword|meta|image-desc|scan-quality|summary|keywords|detected-images|figure|caption)\b[^>]*>[\s\S]*?<\/\1>/gi;
const readText = (t) => String(t || '').replace(META_BLOCKS, '\n').replace(/<\/?[a-zA-Z][^<>]*>/g, ' ').replace(/^#+\s*/gm, '').replace(/&[a-z]{2,8};|&#\d+;/gi, ' ');
const DIRS = { 'eebo-tcp': 'eebo', 'ecco-tcp': 'ecco' };
function refOf(source, sid) {
  const dir = DIRS[source], m = readJsonl(path.join(WORK, dir, 'manifest.jsonl')).find((r) => r.source_id === sid);
  const r = zlib.gunzipSync(fs.readFileSync(path.join(WORK, dir, 'derived', m.derived_shard))).toString('utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).find((x) => x.source_id === sid);
  const at = [], parts = []; let off = 0;
  r.pages.forEach((p, i) => { at[i] = off; parts.push(foldLatin(p.text) + foldLatin(p.notes.join(' '))); off += parts[i].length; });
  return { L: parts.join(''), at };
}
const pages = JSON.parse(fs.readFileSync(arg('pages'), 'utf8')).filter((p) => p.ref_page_idx[0] === p.ref_page_idx[1] && p.congruent);
const P = JSON.parse(fs.readFileSync(arg('pero'), 'utf8'));
const O = new Map(fs.existsSync(arg('ovis') || '') ? readJsonl(arg('ovis')).map((r) => [r.page_id, r.text]) : []);
const c = new MongoClient(process.env.MONGODB_URI); await c.connect();
const cur = new Map((await c.db('bookstore').collection('pages').find({ id: { $in: pages.map((p) => p.page_id) } }, { projection: { _id: 0, id: 1, 'ocr.data': 1, 'ocr.model': 1 } }).toArray()).map((p) => [p.id, p]));
await c.close();
const refs = new Map(), rows = [];
for (const p of pages) {
  const s = cur.get(p.page_id); if (s?.ocr?.model !== 'gemini-3-flash-preview') continue;
  const k = `${p.source}|${p.source_id}`; if (!refs.has(k)) refs.set(k, refOf(p.source, p.source_id));
  const ref = refs.get(k), i = p.ref_page_idx[0], span = ref.L.slice(ref.at[i], ref.at[i + 1] ?? ref.L.length);
  if (span.length < 200) continue;
  const cer = (t) => (t == null ? null : +(lev(foldLatin(readText(t)), span) / span.length).toFixed(4));
  const A = prep(s.ocr.data), B = prep(P[p.page_id]?.text), C = prep(O.get(p.page_id));
  const r = { page_id: p.page_id, book_id: p.book_id, page_number: p.page_number, span_letters: span.length,
    cer: { '3flash': cer(s.ocr.data), pero: cer(P[p.page_id]?.text ?? ''), ovis: O.has(p.page_id) ? cer(O.get(p.page_id)) : null },
    d_AB: d(A, B), d_AC: d(A, C), d_BC: d(B, C), b_AB: b(A, B), b_AC: b(A, C), b_BC: b(B, C) };
  r.S1 = (r.d_AB + r.d_AC + r.d_BC) / 3; r.S2 = (r.d_AB + r.d_AC) / 2; r.S3 = Math.min(r.d_AB, r.d_AC); r.S4 = (r.b_AB + r.b_AC + r.b_BC) / 3;
  rows.push(r);
}
const rank = (xs) => { const s = xs.map((x, i) => [x, i]).sort((a, b) => a[0] - b[0]); const r = Array(xs.length); for (let i = 0; i < s.length;) { let j = i; while (j + 1 < s.length && s[j + 1][0] === s[i][0]) j++; for (let k = i; k <= j; k++) r[s[k][1]] = (i + j) / 2; i = j + 1; } return r; };
const sp = (a, bb) => { const ra = rank(a), rb = rank(bb), n = ra.length, ma = (n - 1) / 2; let x = 0, da = 0, db = 0; for (let i = 0; i < n; i++) { x += (ra[i] - ma) * (rb[i] - ma); da += (ra[i] - ma) ** 2; db += (rb[i] - ma) ** 2; } return +(x / Math.sqrt(da * db)).toFixed(3); };
const med = (xs) => { const s = xs.filter((x) => x != null).sort((a, b) => a - b); return s.length ? s[Math.floor(s.length / 2)] : null; };
const mean = (xs) => { const s = xs.filter((x) => x != null); return s.length ? +(s.reduce((a, x) => a + x, 0) / s.length).toFixed(4) : null; };
const out = { generated_by: 'scripts/eval/agree-route-1441/tcp-cer.mjs', n: rows.length, books: new Set(rows.map((r) => r.book_id)).size,
  cer_median: Object.fromEntries(['3flash', 'pero', 'ovis'].map((a) => [a, med(rows.map((r) => r.cer[a]))])),
  cer_mean: Object.fromEntries(['3flash', 'pero', 'ovis'].map((a) => [a, mean(rows.map((r) => r.cer[a]))])),
  spearman_score_vs_3flash_cer: O.size ? Object.fromEntries(['S1', 'S2', 'S3', 'S4'].map((S) => [S, sp(rows.map((r) => r[S]), rows.map((r) => r.cer['3flash']))])) : null, rows };
fs.writeFileSync(arg('out'), JSON.stringify(out, null, 1));
console.log(JSON.stringify({ n: out.n, books: out.books, cer_median: out.cer_median, cer_mean: out.cer_mean, spearman: out.spearman_score_vs_3flash_cer }));
