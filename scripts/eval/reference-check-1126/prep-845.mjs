#!/usr/bin/env node
// PRIOR ART: scripts/eval/route-judge-6740/results/typed-gt-845/bin/score.py and locate.py — the typed-gt-845 span
// (spans.json: the edition document, char_from/char_to over its NFC text) and the CJK fold (fold.py: Kanripo house table,
// a few print variants, OpenCC jp2t then t2s, kana folded) are rebuilt here in node (fold.py needs the Python OpenCC,
// which this box does not have; opencc-js is the same OpenCC tables). Only the CJK score cells kor and jpr: the Persian
// cells cannot decide (rules.json invented_lines_unusable) and are not covered by the check.
//
//   node --env-file=<repo>/.env.production.local scripts/eval/reference-check-1126/prep-845.mjs --dir=$JOB_SCRATCH/pull/845 --out=$JOB_SCRATCH/pages-typed-gt-845.json
// DIR holds the #845 run's pages.json and new-arms.json (gex45:/root/jobs/typed-gt-845/work). READ-ONLY on Mongo (page photo).
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { Converter } from 'opencc-js';
import { MongoClient } from 'mongodb';
import { getPageSource } from '../../lib/page-image-url.mjs';

const arg = (n) => process.argv.find((a) => a.startsWith(`--${n}=`))?.split('=').slice(1).join('=');
const DIR = path.resolve(arg('dir')), OUT = arg('out');
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../../..');
const RES = path.join(ROOT, 'scripts/eval/route-judge-6740/results/typed-gt-845');
const pages = JSON.parse(fs.readFileSync(path.join(DIR, 'pages.json'), 'utf8'));
const extra = JSON.parse(fs.readFileSync(path.join(DIR, 'new-arms.json'), 'utf8'));
const spans = JSON.parse(fs.readFileSync(path.join(RES, 'spans.json'), 'utf8'));
const scores = JSON.parse(fs.readFileSync(path.join(RES, 'scores.json'), 'utf8'));
const CACHE = path.join(path.dirname(OUT), 'cache-845'); fs.mkdirSync(CACHE, { recursive: true });
const UA = { 'user-agent': 'SourceLibraryEval/1.0 (typed-edition reference check #1126; research)' };

// ── fold.py, ported ──
const KR = { '徳': '德', '増': '增', '䘮': '喪', '録': '錄', '説': '說', '衞': '衛', '庿': '廟', '蔵': '藏', '逺': '遠', '嵗': '歲', '圎': '圓', '曽': '曾', '黄': '黃', '爲': '為', '𤣥': '玄', '摠': '總', '盖': '蓋', '却': '卻', '卽': '即', '旣': '既', '敎': '教', '毎': '每', '靑': '青', '呉': '吳', '别': '別', '兾': '冀', '竒': '奇', '着': '著', '隂': '陰', '恊': '協' };
const EXTRA = { '冝': '宜', '㒺': '罔', '觧': '解', '徃': '往', '囙': '因', '乗': '乘', '於': '於', '无': '無', '亊': '事', '𫝊': '傳', '脩': '修', '叅': '參', '廼': '乃', '迺': '乃', '荅': '答', '觀': '觀', '舩': '船', '恠': '怪', '捴': '總', '揔': '總', '虗': '虛', '虚': '虛', '勑': '敕', '敇': '敕', '畧': '略', '峯': '峰', '啇': '商', '卄': '廿', '冨': '富', '凢': '凡', '𠃔': '允', '珎': '珍', '茟': '筆', '々': '々' };
const HAN = /[㐀-䶿一-鿿豈-﫿\u{20000}-\u{3ffff}々〆〇]/u, KANA = /[ぁ-ゖァ-ヺーゝゞヽヾ]/u, HANGUL = /[가-힯ᄀ-ᇿ㄰-㆏]/u;
const jp2t = Converter({ from: 'jp', to: 't' }), t2s = Converter({ from: 't', to: 'cn' });
const SMALL = Object.fromEntries([...'ぁぃぅぇぉっゃゅょゎゕゖ'].map((c, i) => [c, 'あいうえおつやゆよわかけ'[i]]));
function kanaFold(c) {
  const o = c.codePointAt(0); if (o >= 0x30a1 && o <= 0x30f6) c = String.fromCodePoint(o - 0x60);
  c = SMALL[c] || c; c = c.normalize('NFD').replace(/[゙゚]/g, '').normalize('NFC');
  if ('ゝゞヽヾ'.includes(c)) c = 'ゝ'; if (c === 'ゐ') c = 'い'; if (c === 'ゑ') c = 'え'; if (c === 'ー') c = '';
  return c;
}
const memo = new Map();
const foldCh = (c) => { if (!memo.has(c)) memo.set(c, KANA.test(c) ? kanaFold(c) : HAN.test(c) ? t2s(jp2t(EXTRA[KR[c] || c] || KR[c] || c)) : c); return memo.get(c); };
const isLetter = (c) => HAN.test(c) || KANA.test(c) || HANGUL.test(c);
/** [[fold, raw]] of the CJK letters of a text, with their positions in the NFC text. */
function letterToks(t) {
  t = t.normalize('NFC'); const toks = [], pos = []; let i = 0;
  for (const c of t) { if (isLetter(c)) { const f = foldCh(c); if (f) { toks.push([[...f][0], c]); pos.push(i); } } i++; }   // code-point index, as Python's
  return { t, toks, pos };
}

// ── locate.py fetch, ported ──
async function get(url) {
  const f = path.join(CACHE, createHash('sha1').update(url).digest('hex'));
  if (fs.existsSync(f)) return fs.readFileSync(f, 'utf8');
  for (let k = 0; k < 3; k++) {
    try { const r = await fetch(url, { headers: UA }); if (r.status === 404) return null; if (r.ok) { const t = await r.text(); fs.writeFileSync(f, t); return t; } } catch { /* retry */ }
    await new Promise((s) => setTimeout(s, 3000 * (k + 1)));
  }
  return null;
}
const unesc = (s) => s.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos|nbsp);/gi, (m, e) => (e[0] === '#' ? String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : Number(e.slice(1))) : { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' }[e.toLowerCase()]));
async function fetchDoc(c) {
  const s = c.source, u = c.url;
  if (s === 'Kanripo') { const m = u.match(/https:\/\/github.com\/kanripo\/(\w+)\/blob\/master\/(.+)$/); const t = await get(`https://raw.githubusercontent.com/kanripo/${m[1]}/master/${m[2]}`); return t.replace(/^#.*$/gm, '').replace(/<pb:[^>]+>/g, ''); }
  if (s === 'CBETA') { const m = c.doc.match(/(\S+) juan (\d+)/); const j = JSON.parse(await get(`https://cbdata.dila.edu.tw/stable/juans?work=${m[1]}&juan=${m[2]}`) || '{}'); return unesc(((j.results || [''])[0]).replace(/<[^>]+>/g, '')); }
  if (s.startsWith('ITKC')) { const k = u.split('dataId=')[1]; const t = await get(`https://db.itkc.or.kr/dir/node?dataId=${k}&viewSync=OT`); const m = t.match(/<div class="text_body[^"]*"[^>]*>([\s\S]*?)<\/div>\s*<\/div>/); return unesc((m ? m[1] : t).replace(/<[^>]+>/g, '')); }
  if (s.endsWith('wikisource')) { const lang = s.split('.')[0]; const t = await get(`https://${lang}.wikisource.org/w/index.php?title=${encodeURIComponent(c.doc).replace(/%2F/g, '/')}&action=raw`); return t.replace(/<ref[^>]*>[\s\S]*?<\/ref>/g, ''); }
  throw new Error(s);
}

const c = new MongoClient(process.env.MONGODB_URI); await c.connect();
const PG = c.db('bookstore').collection('pages');
const out = [];
for (const p of pages) {
  if (!['kor', 'jpr'].includes(p.cell)) continue;
  const s = spans[p.page_id]; if (!s || s.rejected) continue;
  let raw = await fetchDoc(s); if (!raw) { console.log(p.page_id, 'fetch failed'); continue; }
  const sha = (x) => createHash('sha256').update(x.normalize('NFC')).digest('hex');
  if (sha(raw) !== s.doc_sha256 && sha(raw.replace(/\r\n?/g, '\n')) === s.doc_sha256) raw = raw.replace(/\r\n?/g, '\n');   // line ends only
  const L = letterToks(raw);
  const same = sha(raw) === s.doc_sha256;
  let lo = L.pos.indexOf(s.char_from), hi = L.pos.indexOf(s.char_to - 1) + 1;
  if (!same || lo < 0 || hi <= 0) {
    // the document moved since #845: find the span again by its first and last 25 letters
    const R = L.toks.map((x) => x[1]).join('');
    const a = s.head ? R.indexOf(s.head) : -1, b = s.tail ? R.lastIndexOf(s.tail) : -1;
    if (a < 0 || b < a) { console.log(p.page_id, 'document changed and span not found; skipped'); continue; }
    lo = [...R.slice(0, a)].length; hi = [...R.slice(0, b)].length + [...s.tail].length;
    console.log(p.page_id, 'document changed; span found again by head/tail');
  }
  const refToks = L.toks.slice(lo, hi);
  const check = same && createHash('sha256').update([...L.t].slice(s.char_from, s.char_to).join('')).digest('hex') === s.span_sha256;
  const ctx = 100;
  const routes = { ...Object.fromEntries(Object.entries(p.routes).map(([k, r]) => [k, r.text])), ...(extra[p.page_id] || {}) };
  const arms = Object.fromEntries(Object.entries(routes).map(([k, t]) => [k, letterToks(t || '').toks]));
  const doc = await PG.findOne({ $or: [{ id: p.page_id }, { _id: p.page_id }] }, { projection: { cropped_photo: 1, split_from_spread: 1, enhanced_photo: 1, archived_photo: 1, photo: 1, photo_original: 1 } });
  const leaf = (p.image_file || '').match(/-([LRS])\.jpg$/)?.[1] || null;
  const nScored = scores.filter((r) => r.page_id === p.page_id).length;
  out.push({ source: 'typed-gt-845', page_id: p.page_id, book_id: p.book_id, score_cell: p.cell, image_url: doc ? getPageSource(doc) : null, leaf,
    script: 'han', lang: p.cell === 'kor' ? 'Classical Chinese (Korean print)' : 'Japanese (kanbun and kana)',
    ref: L.toks.slice(Math.max(0, lo - ctx), hi + ctx), span_in_ref: [lo - Math.max(0, lo - ctx), hi - Math.max(0, lo - ctx)], ref_id: `${s.source} ${s.doc} [${s.char_from}, ${s.char_to})${same ? '' : ' (document changed)'}`, span_sha_ok: check, arms, n_score_rows: nScored });
  console.log(p.page_id, p.cell, s.source, 'doc same', same, 'span ok', check, 'arms', Object.keys(arms).length, 'leaf', leaf);
}
await c.close();
fs.writeFileSync(OUT, JSON.stringify(out));
console.log(`${out.length} pages -> ${OUT}`);
