#!/usr/bin/env node
// PRIOR ART: scripts/eval/latin-opus-633/run.mjs (#633) — the same draw, packet, rule and judge, wired to Latin only. This takes
//   --lang, and draws only from books that hold the live route's English (Greek has it on a few dozen books of ~1,100).
//
// v3#1950: may Opus (claude -p, one page a call) translate LANG in the leftover-week lane, as it does Latin?
//   node --env-file=ENV scripts/eval/leftover-cells-1950/run.mjs draw   --lang=Greek --run=DIR
//   node --env-file=ENV scripts/batch/claude-translate.mjs read --model=opus --per-call=1 --page-ids-file=DIR/ids.json --out=DIR/opus --ocr-checked="..."
//   node --env-file=ENV scripts/eval/leftover-cells-1950/run.mjs packet --lang=Greek --run=DIR   -> DIR/judge/{key,packet,second-judge-ids}.json
//   then haiku-translation-1958/judge.mjs --out=DIR/judge and haiku-translation-1958/score.mjs --out=DIR/judge
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { MongoClient } from 'mongodb';
import { isTranslatablePage, contentHash } from '../../lib/translate-core.mjs';
import { translationStaleness } from '../../lib/stale-translation.mjs';
import { getPageSource } from '../../lib/page-image-url.mjs';
import { plant } from '../haiku-translation-1958/plant.mjs';
import { pageLanguage } from '../../workers/leftover-translate.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const arg = (k, d = null) => process.argv.find((a) => a.startsWith(`--${k}=`))?.split('=').slice(1).join('=') ?? d;
const RUN = arg('run'), STAGE = process.argv[2], LANG = arg('lang');
if (!RUN || !LANG || !['draw', 'packet'].includes(STAGE)) { console.error('draw|packet --lang=Greek --run=DIR'); process.exit(2); }
const SALT = `leftover-cells-1950:${LANG}`, N = 30, LIVE = 'gemini-4-hydrogen-low';
// The engines behind the held books' translatable pages; raw Flash-Lite is what the OCR-first gate refuses.
const GOOD_OCR = ['gemini-3-flash-preview', 'gemini-3.8-flash-low', 'gemini-4-hydrogen-low', 'claude-opus-5-5', 'claude-opus-5-5-low'];
const hx = (s) => crypto.createHash('sha256').update(`${SALT}|${s}`).digest('hex').slice(0, 16);
const J = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
const W = (f, x) => { fs.mkdirSync(path.dirname(path.join(RUN, f)), { recursive: true }); fs.writeFileSync(path.join(RUN, f), JSON.stringify(x, null, 1)); };
const PROJ = { id: 1, book_id: 1, page_number: 1, page_type: 1, ocr: 1, translation: 1, translation_stale: 1, photo: 1, archived_photo: 1, enhanced_photo: 1, cropped_photo: 1, split_from_spread: 1, photo_original: 1 };
const c = new MongoClient(process.env.MONGODB_URI); await c.connect();
const db = c.db('bookstore');

if (STAGE === 'draw') {
  fs.mkdirSync(path.join(RUN, 'img'), { recursive: true });
  const prior = J(path.join(ROOT, 'scripts/eval/route-judge-6740/results/haiku-translation-1958/draw/sample.json')).pages;
  const seen = new Set(prior.map((s) => s.book_id));
  const frame = (await db.collection('books').find({ language: LANG, visible: true, pages_count: { $gt: 20 }, pages_translated: { $gt: 10 } }, { projection: { id: 1 } }).toArray()).map((b) => b.id);
  const withLive = new Set(await db.collection('pages').distinct('book_id', { book_id: { $in: frame }, 'translation.model': LIVE }));
  const ids = frame.filter((id) => withLive.has(id) && !seen.has(id)).sort((a, b) => hx(`book:${a}`).localeCompare(hx(`book:${b}`)));
  const sample = []; let looked = 0;
  for (const bid of ids) {
    if (sample.length >= N) break;
    looked++;
    const book = await db.collection('books').findOne({ id: bid }, { projection: { pages_count: 1, title: 1 } });
    const pool = (await db.collection('pages').find({ book_id: bid, 'translation.model': LIVE, 'ocr.model': { $in: GOOD_OCR }, page_number: { $gte: 4, $lte: book.pages_count - 2 } }, { projection: PROJ }).toArray())
      .filter((p) => isTranslatablePage(p).ok && pageLanguage(p.ocr.data) === LANG.toLowerCase() && p.ocr.data.length >= 500 && !/<script>\s*handwritten/i.test(p.ocr.data) && String(p.translation?.data || '').trim().length > 30
        && !p.translation.edited_by && !p.translation_stale && !translationStaleness(p).stale && getPageSource(p))
      .sort((a, b) => hx(`page:${a.id}`).localeCompare(hx(`page:${b.id}`)));
    if (!pool.length) continue;
    const p = pool[0], img = path.join(RUN, 'img', `${p.id}.jpg`);
    const r = await fetch(getPageSource(p)).catch(() => null);
    if (!r?.ok) continue;
    fs.writeFileSync(img, Buffer.from(await r.arrayBuffer()));
    sample.push({ page_id: p.id, book_id: bid, page_number: p.page_number, title: book.title?.slice(0, 80), ocr_model: p.ocr.model, ocr_chars: p.ocr.data.length, ocr_hash: contentHash(p.ocr.data), live_source: p.translation.source ?? null, live_at: p.translation.updated_at ?? null, image_file: img, image_url: getPageSource(p) });
    console.log(`${sample.length} ${bid} p${p.page_number} ocr=${p.ocr.model} ${book.title?.slice(0, 50)}`);
  }
  W('sample.json', { drawn_at: new Date().toISOString(), salt: SALT, n: N, good_ocr: GOOD_OCR, live: LIVE, books_in_frame: frame.length, books_with_live: ids.length, books_looked: looked, pages: sample });
  W('ids.json', sample.map((s) => s.page_id));
  W('ids-first10.json', sample.slice(0, 10).map((s) => s.page_id));
} else {
  const S = J(path.join(RUN, 'sample.json')).pages;
  const pages = new Map((await db.collection('pages').find({ id: { $in: S.map((s) => s.page_id) } }, { projection: PROJ }).toArray()).map((p) => [p.id, p]));
  const items = [], skipped = [];
  for (const s of S) {
    const p = pages.get(s.page_id), dir = path.join(RUN, 'opus');
    if (!p || contentHash(p.ocr.data) !== s.ocr_hash || p.translation?.model !== LIVE) { skipped.push({ page_id: s.page_id, why: 'the page changed since the draw' }); continue; }
    const base = { cell: 'new', page_id: s.page_id, book_id: s.book_id, page_number: s.page_number, lang: LANG, task: 'translation', source: p.ocr.data, image_file: s.image_file, image_url: s.image_url };
    const add = (route, text, model) => items.push({ ...base, id: hx(`item:${route}:${s.page_id}`), kind: 'item', route, model, text });
    add('hydrogen-low', p.translation.data, p.translation.model);
    let m = null, t = '';
    try { m = J(path.join(dir, `${s.page_id}.meta.json`)); t = fs.readFileSync(path.join(dir, `${s.page_id}.txt`), 'utf8'); } catch { /* not read */ }
    if (m?.exit === 0 && t.trim() && m.ocr_hash === s.ocr_hash) add('opus', t, m.model); else skipped.push({ route: 'opus', page_id: s.page_id, why: m ? `exit ${m.exit}` : 'no read' });
  }
  const by = (r) => items.filter((x) => x.route === r), pick = (xs, tag) => [...xs].sort((a, b) => hx(`${tag}:${a.id}`).localeCompare(hx(`${tag}:${b.id}`)));
  const extra = [];
  for (const r of ['opus', 'hydrogen-low']) {
    const own = pick(by(r), 'ctl');
    for (let i = 0; i < 3; i++) extra.push({ ...own[i], id: hx(`ctl:${own[i].id}`), kind: 'wrong_page', donor_page: own[i + 3].page_id, text: own[i + 3].text });
    for (const x of pick(by(r), 'rep').slice(0, 6)) extra.push({ ...x, id: hx(`rep:${x.id}`), kind: 'repeat', repeat_of: x.id });
  }
  const KINDS = ['negate', 'number', 'drop', 'invent'], hosts = new Set(); let k = 0;
  for (const x of pick(items, 'plant')) {
    if (k >= 8) break;
    if (hosts.has(x.page_id) || x.route !== ['opus', 'hydrogen-low'][(k + (k >> 2)) % 2]) continue;
    const q = plant(x.text, KINDS[k % 4]); if (!q) continue;
    hosts.add(x.page_id); k++;
    extra.push({ ...x, id: hx(`plant:${x.id}`), kind: 'planted', planted_of: x.id, plant: { kind: q.kind, planted: q.planted, orig: q.orig, dropped: q.dropped }, text: q.text });
  }
  const all = pick([...items, ...extra], 'order');
  W('judge/key.json', all.map(({ source, text, image_file, ...r }) => ({ ...r, judged_as: r.id, words: text.split(/\s+/).filter(Boolean).length })));
  W('judge/packet.json', { items: all.map(({ id, lang, task, source, text, image_file, image_url, page_id }) => ({ id, lang, task, source, text, image_file, image_url, page_id })) });
  const j2 = new Set(pick(by('opus').map((x) => ({ id: x.page_id })), 'j2').slice(0, 16).map((x) => x.id));
  W('judge/second-judge-ids.json', items.filter((x) => j2.has(x.page_id)).map((x) => x.id));
  W('judge/packet-skipped.json', skipped);
  const t = {}; for (const x of all) t[`${x.route}/${x.kind}`] = (t[`${x.route}/${x.kind}`] ?? 0) + 1;
  console.log(`packet: ${all.length} judge calls; skipped ${skipped.length}`, t, skipped);
}
await c.close();
