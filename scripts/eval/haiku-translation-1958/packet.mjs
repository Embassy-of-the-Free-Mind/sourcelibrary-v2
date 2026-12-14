#!/usr/bin/env node
// PRIOR ART: scripts/eval/lite-vs-hydrogen-1923/judge.mjs (packet-a: one blind stream, wrong-page controls from the
//   arm's own English for another book in the same language, repeats; and its `judge` stage, which judges THIS packet
//   unchanged) and scripts/eval/qwen4-gemma4-tr-1948/packet.mjs (the same for six arms). Neither reads a live page's
//   stored English as an arm, nor plants errors: route-judge-6740/judge.mjs plants syllables in Tibetan OCR only.
//   This file builds the #1958 packet in their key/packet layout and adds translation plants.
//
// v3#1958.
//   node --env-file=/root/sourcelibrary/.env.production.local scripts/eval/haiku-translation-1958/packet.mjs --run=$JOB_SCRATCH/run --out=$JOB_SCRATCH/run/judge
// Arms (route names are never shown to the judge):
//   haiku, sonnet, opus   claude-translate.mjs reads in RUN/arms/<arm>/ (exit 0); Sonnet and Opus on the panel only
//                         (Opus added by Derek's note of 15:20Z: the three Claude models side by side)
//   flash-lite            panel: the #1923 Flash-Lite English (stored in the #1948 packet); new pages: RUN/arms/lite/tr/
//   hydrogen-low          panel only: the #1476 Hydrogen Low English (stored in the #1948 packet)
//   incumbent             new pages with English: the page's stored translation.data as it stands now
// Cells: panel | new | rr. Sonnet and Opus items go to the END of the judge order, so a stopped run loses them first.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { MongoClient } from 'mongodb';
import { contentHash } from '../../lib/translate-core.mjs';
import { getPageSource } from '../../lib/page-image-url.mjs';
import { plant } from './plant.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const arg = (k, d = null) => process.argv.find((a) => a.startsWith(`--${k}=`))?.split('=').slice(1).join('=') ?? d;
const RUN = arg('run'), OUT = arg('out');
if (!RUN || !OUT) { console.error('--run=DIR --out=DIR'); process.exit(2); }
const hx = (s) => crypto.createHash('sha256').update(`haiku-translation-1958|${s}`).digest('hex').slice(0, 12);
const J = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
const PANEL = path.join(ROOT, 'scripts/eval/route-judge-6740/results/qwen4-gemma4-translation-1948');

const S = J(path.join(RUN, 'sample.json')).pages.filter((s) => !s.excluded);
const cellOf = (s) => (s.stratum === 'panel' ? 'panel' : s.stratum === 'reader_request' ? 'rr' : 'new');

// Stored panel arms.
const pk = new Map(JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(PANEL, 'packet.json.gz'))).toString('utf8')).items.map((x) => [x.id, x]));
const panelText = {};
for (const k of J(path.join(PANEL, 'key.json')).filter((x) => x.kind === 'item' && ['hydrogen-low', 'flash-lite'].includes(x.route))) {
  const it = pk.get(k.judged_as);
  (panelText[k.page_id] ??= { source: it.source })[k.route] = it.text;
}
const readArm = (dir, id) => {
  try { const m = J(path.join(dir, `${id}.meta.json`)); const t = fs.readFileSync(path.join(dir, `${id}.txt`), 'utf8'); return m.exit === 0 && t.trim() ? { text: t, meta: m } : null; } catch { return null; }
};

const c = new MongoClient(process.env.MONGODB_URI); await c.connect();
const pages = new Map((await c.db('bookstore').collection('pages').find({ id: { $in: S.map((s) => s.page_id) } }, { projection: { id: 1, 'ocr.data': 1, 'translation.data': 1, 'translation.model': 1, photo: 1, archived_photo: 1, enhanced_photo: 1, cropped_photo: 1, split_from_spread: 1, photo_original: 1 } }).toArray()).map((p) => [p.id, p]));
await c.close();

const items = [], skipped = [];
for (const s of S) {
  const cell = cellOf(s), p = pages.get(s.page_id);
  const source = cell === 'panel' ? panelText[s.page_id]?.source : p?.ocr?.data;
  const base = { cell, page_id: s.page_id, book_id: s.book_id, page_number: s.page_number, lang: s.lang, task: 'translation', source, image_file: s.image_file, image_url: p ? getPageSource(p) : null };
  const add = (route, text, extra = {}) => { if (text?.trim()) items.push({ ...base, id: hx(`item:${route}:${s.page_id}`), kind: 'item', route, text, ...extra }); else skipped.push({ route, page_id: s.page_id, why: 'no output' }); };
  for (const arm of cell === 'panel' ? ['haiku', 'sonnet', 'opus'] : ['haiku']) {
    const r = readArm(path.join(RUN, 'arms', arm), s.page_id);
    // The read must be of the text the judge is shown.
    if (r && r.meta.ocr_hash !== contentHash(source)) { skipped.push({ route: arm, page_id: s.page_id, why: 'read made from another transcription' }); continue; }
    add(arm, r?.text, r ? { model: r.meta.model, reused_from: r.meta.reused_from ? 'kept read' : undefined } : {});
  }
  if (cell === 'panel') {
    add('flash-lite', panelText[s.page_id]?.['flash-lite'], { from: '#1923 stored' });
    add('hydrogen-low', panelText[s.page_id]?.['hydrogen-low'], { from: '#1476 stored' });
  } else {
    const r = readArm(path.join(RUN, 'arms', 'lite', 'tr'), s.page_id);
    add('flash-lite', r?.text, { from: 'this run, Haiku prompt bytes', ...(r?.meta.tag_mismatch && { tag_mismatch: true }) });
    if (s.stratum === 'with_en') add('incumbent', p?.translation?.data, { engine: p?.translation?.model ?? s.incumbent });
  }
}

// Wrong-page controls: the arm's own English for another book's page in the same language, on this page's image.
const ctl = [];
for (const cell of ['panel', 'new', 'rr']) for (const route of [...new Set(items.filter((x) => x.cell === cell).map((x) => x.route))]) {
  const own = items.filter((x) => x.cell === cell && x.route === route).sort((a, b) => hx(`ctl:${a.id}`).localeCompare(hx(`ctl:${b.id}`)));
  let n = 0;
  for (const host of own) {
    if (n >= 2) break;
    const donor = own.find((d) => d.lang === host.lang && d.book_id !== host.book_id) ?? own.find((d) => d.book_id !== host.book_id);
    if (!donor) continue;
    ctl.push({ ...host, id: hx(`ctl:${route}:${host.page_id}`), kind: 'wrong_page', donor_page: donor.page_id, text: donor.text });
    n++;
  }
}
// Repeats: 5 per arm (the noise floor), new ids so the judge cannot tell.
const reps = [];
for (const route of [...new Set(items.map((x) => x.route))]) {
  for (const r of items.filter((x) => x.route === route).sort((a, b) => hx(`rep:${a.id}`).localeCompare(hx(`rep:${b.id}`))).slice(0, 5)) reps.push({ ...r, id: hx(`rep:${r.id}`), kind: 'repeat', repeat_of: r.id });
}

// Planted errors (12): a copy of a judged output with ONE change a reader would be misled by.
const plants = [];
const KINDS = ['negate', 'number', 'drop', 'invent'];
const hosts = items.filter((x) => ['haiku', 'flash-lite', 'incumbent', 'hydrogen-low'].includes(x.route) && x.cell !== 'rr').sort((a, b) => hx(`plant:${a.id}`).localeCompare(hx(`plant:${b.id}`)));
for (const host of hosts) {
  if (plants.length >= 12) break;
  const kind = KINDS[plants.length % 4];
  const want = ['haiku', 'flash-lite', ['incumbent', 'hydrogen-low']][plants.length % 3];
  if (!(Array.isArray(want) ? want.includes(host.route) : host.route === want)) continue;
  if (plants.some((p) => p.page_id === host.page_id)) continue;
  const p = plant(host.text, kind);
  if (!p) continue;
  plants.push({ ...host, id: hx(`plant:${host.id}`), kind: 'planted', planted_of: host.id, plant: { kind: p.kind, planted: p.planted, orig: p.orig, dropped: p.dropped }, text: p.text });
}

const all = [...items, ...ctl, ...reps, ...plants];
// Judge order: every Haiku, Flash-Lite and live-route item shuffled, then Sonnet's and Opus's shuffled.
const ord = (x) => `${['sonnet', 'opus'].includes(x.route) ? 1 : 0}:${hx(`order:${x.id}`)}`;
all.sort((a, b) => ord(a).localeCompare(ord(b)));
fs.mkdirSync(OUT, { recursive: true });
fs.writeFileSync(path.join(OUT, 'key.json'), JSON.stringify(all.map(({ source, text, image_file, ...k }) => ({ ...k, judged_as: k.id, words: String(text).split(/\s+/).filter(Boolean).length })), null, 1));
fs.writeFileSync(path.join(OUT, 'packet.json'), JSON.stringify({ items: all.map(({ id, lang, task, source, text, image_file, image_url, page_id }) => ({ id, lang, task, source, text, image_file, image_url, page_id })) }));
// The second judge (Sonnet, thinking off): every arm of 16 panel pages, for the Opus arm's self-preference check.
const panelPages = [...new Set(items.filter((x) => x.cell === 'panel').map((x) => x.page_id))].sort((a, b) => hx(`j2:${a}`).localeCompare(hx(`j2:${b}`))).slice(0, 16);
fs.writeFileSync(path.join(OUT, 'second-judge-ids.json'), JSON.stringify(items.filter((x) => panelPages.includes(x.page_id)).map((x) => x.id)));
fs.writeFileSync(path.join(OUT, 'packet-skipped.json'), JSON.stringify(skipped, null, 1));
const t = {}; for (const x of all) t[`${x.cell}/${x.route}/${x.kind}`] = (t[`${x.cell}/${x.route}/${x.kind}`] ?? 0) + 1;
console.log(`packet: ${all.length} judge calls; skipped ${skipped.length}`, t);
