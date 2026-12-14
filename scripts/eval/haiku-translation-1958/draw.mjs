#!/usr/bin/env node
// PRIOR ART: scripts/eval/lite-vs-hydrogen-1923/judge.mjs packetA (the 70 #1380 pages with Hydrogen Low and Flash-Lite
//   English) and scripts/eval/qwen4-gemma4-tr-1948/packet.mjs (the same pages re-judged on 2026-12-08). Their stored
//   packet (route-judge-6740/results/qwen4-gemma4-translation-1948/packet.json.gz) is this run's PANEL: its source
//   text, both stored arms and their verdicts are reused, not re-made. route-judge-6740/judge.mjs draw is wired to OCR
//   cells and draws no translation page with/without English; scripts/batch/reader-request-lane.mjs `count` names the
//   books readers asked for but draws no pages. This file adds the new pages (one per book, by language, with and
//   without English) and the reader-request pages, and writes the page-id files claude-translate.mjs reads.
//
// v3#1958: is Haiku's English good enough, per language, against the live route and against Flash-Lite?
//   node --env-file=/root/sourcelibrary/.env.production.local scripts/eval/haiku-translation-1958/draw.mjs --out=$JOB_SCRATCH/run
// Writes OUT/sample.json (every page: stratum, language, OCR engine, incumbent engine), OUT/ids-<group>.json (page
// ids for the writers), OUT/panel-ocr.json (the panel's source text, pinned with claude-translate --ocr-file), OUT/img/.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { MongoClient } from 'mongodb';
import { isTranslatablePage } from '../../lib/translate-core.mjs';
import { translationStaleness } from '../../lib/stale-translation.mjs';
import { getPageSource } from '../../lib/page-image-url.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const arg = (k, d = null) => process.argv.find((a) => a.startsWith(`--${k}=`))?.split('=').slice(1).join('=') ?? d;
const OUT = arg('out');
if (!OUT) { console.error('--out=DIR'); process.exit(2); }
const SALT = 'haiku-translation-1958';
const hx = (s) => crypto.createHash('sha256').update(`${SALT}|${s}`).digest('hex');
const W = (f, x) => fs.writeFileSync(path.join(OUT, f), typeof x === 'string' ? x : JSON.stringify(x, null, 1));
fs.mkdirSync(path.join(OUT, 'img'), { recursive: true });

// Written before the draw (experiment file, 2026-12-08). Languages: the most pages waiting for English and the most
// reader requests in 90 days (Latin 59/118, German 15, Chinese 14; French 96K pages waiting).
export const LANGS = { Latin: 'Latin', German: 'German', French: 'French', Chinese: 'Chinese' };
export const WITH_EN = 10, NO_EN = 6;
// Transcriptions from the stronger readers only: raw Flash-Lite OCR is the "unchecked" text the OCR-first gate refuses.
export const GOOD_OCR = ['gemini-3-flash-preview', 'gemini-3.8-flash-low', 'gemini-4-hydrogen-low', 'claude-opus-5-5', 'PaddleOCR-VL-1.6-0.9B'];
// The four books with a reader's request and pages waiting (reader-request-lane.mjs count, 2026-12-08 15:20Z).
export const RR_BOOKS = ['6a94d6108e2a2ffc91d2a4bf', '6a42553b343d756d34e395ef', '6a491646ae20621d947e73b4', '69b8745b13506fe62959a523'];
export const RR_PAGES = 5;
const PANEL = path.join(ROOT, 'scripts/eval/route-judge-6740/results/qwen4-gemma4-translation-1948');

const hanCount = (t) => (String(t).match(/\p{Script=Han}/gu) || []).length;
const longEnough = (lang, t) => (lang === 'Chinese' ? hanCount(t) >= 150 : String(t || '').length >= 500);
const hasEn = (p) => String(p?.translation?.data || '').trim().length > 30;

async function fetchImage(url, file) {
  if (fs.existsSync(file)) return true;
  try { const r = await fetch(url); if (!r.ok) return false; fs.writeFileSync(file, Buffer.from(await r.arrayBuffer())); return true; } catch { return false; }
}

const c = new MongoClient(process.env.MONGODB_URI); await c.connect();
const db = c.db('bookstore');
const PROJ = { id: 1, book_id: 1, page_number: 1, page_type: 1, ocr: 1, translation: 1, photo: 1, archived_photo: 1, enhanced_photo: 1, cropped_photo: 1, split_from_spread: 1, photo_original: 1 };
const sample = [];

// 1. PANEL: the 70 pages of #1380/#1476/#1923/#1948, their source text as judged then.
const pk = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(PANEL, 'packet.json.gz'))).toString('utf8')).items;
const key = JSON.parse(fs.readFileSync(path.join(PANEL, 'key.json'), 'utf8'));
const pkBy = new Map(pk.map((x) => [x.id, x]));
const panelOcr = {};
const panelPages = new Map();
for (const k of key.filter((x) => x.kind === 'item' && ['hydrogen-low', 'flash-lite'].includes(x.route))) {
  const it = pkBy.get(k.judged_as);
  panelOcr[k.page_id] = it.source;
  panelPages.set(k.page_id, { stratum: 'panel', lang: k.lang, page_id: k.page_id, book_id: k.book_id });
}
const pDocs = new Map((await db.collection('pages').find({ id: { $in: [...panelPages.keys()] } }, { projection: PROJ }).toArray()).map((p) => [p.id, p]));
for (const s of panelPages.values()) {
  const p = pDocs.get(s.page_id);
  const img = path.join(OUT, 'img', `${s.page_id}.jpg`);
  const ok = p && await fetchImage(getPageSource(p), img);
  sample.push({ ...s, page_number: p?.page_number, ocr_model_now: p?.ocr?.model ?? null, ocr_same_as_panel: p ? p.ocr?.data === panelOcr[s.page_id] : null, incumbent: 'hydrogen-low (#1476 read, stored)', image_file: ok ? img : null });
}
const exclude = new Set([...sample.map((s) => s.book_id), ...RR_BOOKS]);

// 2. NEW PAGES: one page per book, by language; WITH_EN pages whose English is current, NO_EN pages with none.
for (const lang of Object.keys(LANGS)) {
  const ids = (await db.collection('books').find({ language: lang, visible: true, pages_count: { $gt: 20 }, pages_ocr: { $gt: 10 }, 'pipeline_auto.hold': { $exists: false } }, { projection: { id: 1 } }).toArray()).map((b) => b.id).filter((id) => !exclude.has(id));
  ids.sort((a, b) => hx(`book:${a}`).localeCompare(hx(`book:${b}`)));
  const got = { with_en: 0, no_en: 0 };
  for (const bid of ids) {
    if (got.with_en >= WITH_EN && got.no_en >= NO_EN) break;
    const book = await db.collection('books').findOne({ id: bid }, { projection: { pages_count: 1, title: 1 } });
    const pages = await db.collection('pages').find({ book_id: bid, 'ocr.model': { $in: GOOD_OCR }, page_number: { $gte: 4, $lte: Math.max(4, (book.pages_count || 0) - 2) } }, { projection: PROJ }).toArray();
    const cand = pages.filter((p) => isTranslatablePage(p).ok && longEnough(lang, p.ocr.data) && !/<script>\s*handwritten/i.test(p.ocr.data) && getPageSource(p))
      .map((p) => ({ p, en: hasEn(p) && !translationStaleness(p).stale ? 'with_en' : !hasEn(p) ? 'no_en' : null }))
      .filter((x) => x.en && got[x.en] < (x.en === 'with_en' ? WITH_EN : NO_EN));
    if (!cand.length) continue;
    // A book counts toward whichever stratum still needs pages: with English first.
    const want = cand.some((x) => x.en === 'with_en') && got.with_en < WITH_EN ? 'with_en' : 'no_en';
    const pool = cand.filter((x) => x.en === want).sort((a, b) => hx(`page:${a.p.id}`).localeCompare(hx(`page:${b.p.id}`)));
    if (!pool.length) continue;
    const p = pool[0].p;
    const img = path.join(OUT, 'img', `${p.id}.jpg`);
    if (!await fetchImage(getPageSource(p), img)) continue;
    got[want]++;
    sample.push({ stratum: want, lang, page_id: p.id, book_id: bid, page_number: p.page_number, title: book.title?.slice(0, 80), ocr_model: p.ocr.model, ocr_chars: p.ocr.data.length, incumbent: want === 'with_en' ? (p.translation?.model ?? 'unknown') : null, image_file: img });
    console.log(`${lang} ${want} ${got.with_en}/${got.no_en} ${bid} p${p.page_number} ocr=${p.ocr.model} en=${p.translation?.model ?? '-'}`);
  }
}

// 3. READER REQUESTS: RR_PAGES pages without English from each requested book, the asked page's book order.
for (const bid of RR_BOOKS) {
  const book = await db.collection('books').findOne({ id: bid }, { projection: { language: 1, title: 1 } });
  const pages = (await db.collection('pages').find({ book_id: bid }, { projection: PROJ }).toArray())
    .filter((p) => isTranslatablePage(p).ok && !hasEn(p) && String(p.ocr.data).length >= 300 && getPageSource(p))
    .sort((a, b) => hx(`rr:${a.id}`).localeCompare(hx(`rr:${b.id}`)));
  // No two adjacent pages: each is read alone, but a neighbour's fresh read would become the next page's context.
  const picked = [];
  for (const p of pages) { if (picked.length >= RR_PAGES) break; if (picked.some((q) => Math.abs(q.page_number - p.page_number) < 2)) continue; const img = path.join(OUT, 'img', `${p.id}.jpg`); if (await fetchImage(getPageSource(p), img)) picked.push({ ...p, img }); }
  for (const p of picked) sample.push({ stratum: 'reader_request', lang: book.language, page_id: p.id, book_id: bid, page_number: p.page_number, title: book.title?.slice(0, 80), ocr_model: p.ocr.model, ocr_chars: p.ocr.data.length, incumbent: null, image_file: p.img });
  console.log(`reader request ${book.language} ${bid}: ${picked.length} pages`);
}
await c.close();

W('sample.json', { drawn_at: new Date().toISOString(), salt: SALT, langs: Object.keys(LANGS), with_en: WITH_EN, no_en: NO_EN, good_ocr: GOOD_OCR, rr_books: RR_BOOKS, pages: sample });
W('panel-ocr.json', panelOcr);
// Writers read pages in file order; one page per call (--per-call=1).
W('ids-panel.json', sample.filter((s) => s.stratum === 'panel' && s.image_file).map((s) => s.page_id));
W('ids-new.json', sample.filter((s) => s.stratum !== 'panel').map((s) => s.page_id));
W('ids-all.json', sample.filter((s) => s.image_file).map((s) => s.page_id));
const t = {}; for (const s of sample) t[`${s.stratum}/${s.lang}`] = (t[`${s.stratum}/${s.lang}`] ?? 0) + 1;
console.log(t);
