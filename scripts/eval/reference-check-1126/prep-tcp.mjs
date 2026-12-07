#!/usr/bin/env node
// PRIOR ART: scripts/eval/typed-refs-1043/score.mjs (refOf: the typed page whole, body then notes, folded by
// typed-refs-6012 foldLatin; readText: the read with forme work and metadata blocks out, notes kept; both restated here
// because score.mjs runs on import) and scripts/eval/typed-refs-1043/build-work.mjs (the TCP texts: EEBO from #6012's
// derived shards on R2, ECCO/Evans from the TCP GitHub XML through teiPages; done here for the needed texts only).
//
//   node --env-file=<repo>/.env.production.local scripts/eval/reference-check-1126/prep-tcp.mjs --arm-agy=$JOB_SCRATCH/pull/tcp/arm-agy --out=$JOB_SCRATCH/pages-tcp-1043.json
// The pages: every page with >= 2 arms in typed-refs-1043/results/scores.json.gz. The stored read is the page's OCR in
// Mongo now (a read that changed since #1043 scored it is reported as drift); the agy read is the arm file #1043 scored
// (main:/mnt/HC_Volume_105839809/jobs/eebo-1043/arm-agy). READ-ONLY on Mongo and R2. TCP text stays in scratch.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { MongoClient } from 'mongodb';
import { getPageSource } from '../../lib/page-image-url.mjs';
import { foldLatin, getToFile, keyOf, decodeBytes, teiPages, PARSE_VERSION, UA } from '../typed-refs-6012/lib.mjs';

const arg = (n) => process.argv.find((a) => a.startsWith(`--${n}=`))?.split('=').slice(1).join('=');
const OUT = arg('out'), AGY = arg('arm-agy');
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../../..');
const RES = path.join(ROOT, 'scripts/eval/typed-refs-1043/results');
const gz = (f) => JSON.parse(zlib.gunzipSync(fs.readFileSync(f)).toString('utf8'));
const rows = gz(path.join(RES, 'scores.json.gz')), index = new Map(gz(path.join(RES, 'scored-pages.json.gz')).map((p) => [p.page_id, p]));
const byPage = new Map(); for (const r of rows) { if (!byPage.has(r.page_id)) byPage.set(r.page_id, []); byPage.get(r.page_id).push(r); }
// the router's score cell (language + the stored draft) is the evidence file's, not the scored century cell
const evCell = new Map(gz(path.join(ROOT, 'scripts/eval/estimator/router-table/evidence/typed-edition/tcp-1043.json.gz')).map((r) => [r.page_id, r.cell]));
const want = [...byPage].filter(([, rs]) => rs.length >= 2).map(([pid]) => index.get(pid));
const CACHE = path.join(path.dirname(OUT), 'cache-tcp'); fs.mkdirSync(CACHE, { recursive: true });

// ── typed texts ──
const texts = new Map();
const eebo = [...new Set(want.filter((w) => w.source === 'eebo-tcp').map((w) => w.source_id))];
if (eebo.length) {
  const mf = path.join(CACHE, 'eebo-manifest.jsonl.gz');
  if (!fs.existsSync(mf)) await getToFile(keyOf('manifests/eebo-tcp.manifest.jsonl.gz'), mf);
  const man = zlib.gunzipSync(fs.readFileSync(mf)).toString('utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((r) => eebo.includes(r.source_id));
  for (const s of [...new Set(man.map((r) => r.derived_shard))]) {
    const f = path.join(CACHE, 'shard.gz');
    await getToFile(keyOf(`derived/eebo/${PARSE_VERSION}/${s}`), f);
    for (const l of zlib.gunzipSync(fs.readFileSync(f)).toString('utf8').split('\n')) { if (!l) continue; const r = JSON.parse(l); if (eebo.includes(r.source_id)) texts.set(r.source_id, r.pages); }
    fs.rmSync(f);
  }
}
for (const sid of [...new Set(want.filter((w) => w.source !== 'eebo-tcp').map((w) => w.source_id))]) {
  const f = path.join(CACHE, `${sid}.xml`);
  if (!fs.existsSync(f)) { const r = await fetch(`https://raw.githubusercontent.com/textcreationpartnership/${sid}/master/${sid}.xml`, { headers: { 'user-agent': UA } }); if (!r.ok) { console.log('fetch', sid, r.status); continue; } fs.writeFileSync(f, Buffer.from(await r.arrayBuffer())); }
  texts.set(sid, teiPages(decodeBytes(fs.readFileSync(f))));
}

// ── score.mjs, restated ──
const META_BLOCKS = /<(vocab|warning|page-num|language|script|page-type|columns|header|footer|sig|signature|catchword|meta|image-desc|scan-quality|summary|keywords|detected-images|figure|caption)\b[^>]*>[\s\S]*?<\/\1>/gi;
const readText = (t) => String(t || '').replace(META_BLOCKS, '\n').replace(/<\/?[a-zA-Z][^<>]*>/g, ' ').replace(/^#+\s*/gm, '').replace(/&[a-z]{2,8};|&#\d+;/gi, ' ');
function lev(a, b) {
  const n = a.length, m = b.length; if (!n) return m; if (!m) return n;
  let prev = new Int32Array(m + 1), cur = new Int32Array(m + 1);
  for (let j = 0; j <= m; j++) prev[j] = j;
  for (let i = 1; i <= n; i++) { cur[0] = i; const ca = a.charCodeAt(i - 1); for (let j = 1; j <= m; j++) { const d = prev[j - 1] + (ca === b.charCodeAt(j - 1) ? 0 : 1); const u = prev[j] + 1, l = cur[j - 1] + 1; cur[j] = d < u ? (d < l ? d : l) : (u < l ? u : l); } [prev, cur] = [cur, prev]; }
  return prev[m];
}
const routeOf = (model) => { const m = String(model || '').toLowerCase(); if (/flash-lite/.test(m)) return 'lite'; if (/gemini-3-flash/.test(m)) return '3flash'; if (/gemini-3\.8-flash-low/.test(m)) return 'agy-flash-low-read'; return `stored:${m || 'unknown'}`; };
/** words of a text as [foldLatin(word), raw word]; a word broken at a line end by a hyphen is joined first */
const words = (t) => String(t).replace(/(\p{L})[-¬]\s*\n\s*/gu, '$1').split(/\s+/).map((w) => [foldLatin(w), w]).filter((x) => x[0]);

const c = new MongoClient(process.env.MONGODB_URI); await c.connect();
const P = c.db('bookstore').collection('pages');
const out = [];
for (const w of want) {
  const pages = texts.get(w.source_id); if (!pages) { console.log(w.page_id, 'no typed text'); continue; }
  const at = []; let off = 0; const parts = [];
  pages.forEach((p, i) => { at[i] = off; parts.push(foldLatin(p.text) + foldLatin(p.notes.join(' '))); off += parts[i].length; });
  const i = at.indexOf(w.span[0]);
  const span = parts.join('').slice(w.span[0], w.span[1]);
  if (i < 0 || parts[i] !== span) { console.log(w.page_id, 'span not rebuilt'); continue; }
  const ref = words(pages[i].text + '\n' + pages[i].notes.join('\n'));
  const p = await P.findOne({ $or: [{ id: w.page_id }, { _id: w.page_id }] }, { projection: { 'ocr.data': 1, 'ocr.model': 1, cropped_photo: 1, split_from_spread: 1, enhanced_photo: 1, archived_photo: 1, photo: 1, photo_original: 1 } });
  const arms = {}, drift = [];
  const sc = byPage.get(w.page_id);
  const add = (route, text) => {
    const q = foldLatin(readText(text)), cer = Math.round((lev(q, span) / span.length) * 10000) / 10000;
    const r = sc.find((x) => x.route === route);
    if (!r) { drift.push(`${route}: not a scored arm`); return; }
    if (Math.abs(r.cer_fold - cer) > 0.0005) drift.push(`${route} ${r.cer_fold}->${cer}`);
    arms[route] = words(readText(text));
  };
  if (p?.ocr?.data) add(routeOf(p.ocr.model), p.ocr.data);
  const f = path.join(AGY, `${w.page_id}.txt`); if (fs.existsSync(f)) add('agy-flash-low-read', fs.readFileSync(f, 'utf8'));
  if (drift.length) console.log(w.page_id, 'drift', drift.join('; '));
  const cell = evCell.get(w.page_id) || sc[0].cell;
  out.push({ source: 'tcp-1043', page_id: w.page_id, book_id: w.book_id, score_cell: cell, image_url: p ? getPageSource(p) : null, leaf: null,
    script: 'latin', lang: /latin/.test(cell) ? 'Latin' : 'English', ref, ref_id: `${w.source} ${w.source_id} typed page ${i}`, arms });
}
await c.close();
fs.writeFileSync(OUT, JSON.stringify(out));
console.log(`${out.length} pages -> ${OUT}`);
