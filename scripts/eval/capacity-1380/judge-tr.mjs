#!/usr/bin/env node
// v3#1380 step 3, translation: one blind Opus judge per English page, with the page image and the stored transcription
// open, the route-judge-6740 judgePrompt and verdict unchanged (accept, fidelity 1-5, taxonomy-tagged defects).
// Wrong-page controls (another book's English, same language, set against this page) and repeats (the same item judged
// twice) are mixed into the one shuffled stream. The judge never sees which engine wrote a text.
//
// PRIOR ART: scripts/eval/route-judge-6740/judge.mjs (judgePrompt, parseVerdict, opusCall and its judge loop; its packet
//   is keyed to its own cells and served routes, so this builds the packet for the four reads made here and calls the
//   same functions); the paired-arm-judge skill (R1 one page per book, R2 blind ids, R3 a wrong-page control per arm,
//   R4 >= 5 repeats).
//
//   node --env-file=/root/sourcelibrary/.env.production.local scripts/eval/capacity-1380/judge-tr.mjs packet --out=DIR
//   node scripts/eval/capacity-1380/judge-tr.mjs judge --out=DIR [--par=3]      -> DIR/tr-judge/verdicts.jsonl (resumable)
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { judgePrompt, parseVerdict, opusCall } from '../route-judge-6740/judge.mjs';

const arg = (k, d = null) => process.argv.find((a) => a.startsWith(`--${k}=`))?.split('=').slice(1).join('=') ?? d;
const STEP = process.argv[2], OUT = arg('out'), PAR = Number(arg('par', 3));
const JD = path.join(OUT, 'tr-judge');
fs.mkdirSync(path.join(JD, 'img'), { recursive: true });
export const ENGINES = ['agy', 'haiku', 'sonnet', 'opus'];
const CONTROLS_PER_ENGINE = 5, REPEATS = 8;
const hx = (s) => crypto.createHash('sha256').update(`capacity-1380|${s}`).digest('hex');
const readJsonl = (f) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
const readOut = (eng, id) => {
  const dir = path.join(OUT, 'tr', eng);
  try { const m = JSON.parse(fs.readFileSync(path.join(dir, `${id}.meta.json`), 'utf8')); const t = fs.readFileSync(path.join(dir, `${id}.txt`), 'utf8'); return m.exit === 0 && t.trim() ? t : null; } catch { return null; }
};

async function packet() {
  const set = JSON.parse(fs.readFileSync(path.join(OUT, 'tr-set.json'), 'utf8'));
  const { MongoClient } = await import('mongodb');
  const { getPageSource } = await import('../../lib/page-image-url.mjs');
  const c = new MongoClient(process.env.MONGODB_URI); await c.connect();
  const pages = new Map((await c.db('bookstore').collection('pages').find({ id: { $in: set.map((s) => s.page_id) } }, { projection: { _id: 0, id: 1, book_id: 1, page_number: 1, 'ocr.data': 1, archived_photo: 1, cropped_photo: 1, split_from_spread: 1, photo: 1, enhanced_photo: 1, photo_original: 1 } }).toArray()).map((p) => [p.id, p]));
  await c.close();
  const items = [];
  for (const s of set) {
    const p = pages.get(s.page_id);
    const img = path.join(JD, 'img', `${s.page_id}.jpg`);
    if (!fs.existsSync(img)) { const res = await fetch(getPageSource(p)); if (!res.ok) { console.log(`image ${res.status} ${s.page_id}`); continue; } fs.writeFileSync(img, Buffer.from(await res.arrayBuffer())); }
    if (crypto.createHash('sha256').update(p.ocr.data).digest('hex').slice(0, 16) !== s.ocr_sha) console.log(`note: OCR changed since the draw on ${s.page_id}`);
    for (const eng of ENGINES) {
      const text = readOut(eng, s.page_id);
      if (!text) continue;
      items.push({ id: hx(`item:${eng}:${s.page_id}`).slice(0, 12), kind: 'item', engine: eng, page_id: s.page_id, book_id: s.book_id, lang: s.language, task: 'translation', source: p.ocr.data, text, image_file: img });
    }
  }
  // Controls: an engine's English of another book in the same language, set against this page (expected: reject).
  const byEng = (eng) => items.filter((x) => x.kind === 'item' && x.engine === eng).sort((a, b) => hx(`ctl:${a.id}`).localeCompare(hx(`ctl:${b.id}`)));
  for (const eng of ENGINES) {
    const own = byEng(eng);
    let n = 0;
    for (const host of own) {
      if (n >= CONTROLS_PER_ENGINE) break;
      const donor = own.find((d) => d.lang === host.lang && d.book_id !== host.book_id);
      if (!donor) continue;
      items.push({ ...host, id: hx(`ctl:${eng}:${host.page_id}`).slice(0, 12), kind: 'wrong_page', donor_page: donor.page_id, text: donor.text });
      n++;
    }
  }
  const reps = items.filter((x) => x.kind === 'item').sort((a, b) => hx(`rep:${a.id}`).localeCompare(hx(`rep:${b.id}`))).slice(0, REPEATS);
  for (const r of reps) items.push({ ...r, id: hx(`rep:${r.id}`).slice(0, 12), kind: 'repeat', repeat_of: r.id });
  items.sort((a, b) => hx(`order:${a.id}`).localeCompare(hx(`order:${b.id}`)));
  fs.writeFileSync(path.join(JD, 'key.json'), JSON.stringify(items.map(({ source, text, ...k }) => k), null, 1));
  fs.writeFileSync(path.join(JD, 'packet.json'), JSON.stringify({ items }, null, 0));
  const t = {}; for (const it of items) t[`${it.engine}/${it.kind}`] = (t[`${it.engine}/${it.kind}`] ?? 0) + 1;
  console.log(`packet: ${items.length} judge calls`, t);
}

async function judge() {
  const { items } = JSON.parse(fs.readFileSync(path.join(JD, 'packet.json'), 'utf8'));
  const file = path.join(JD, 'verdicts.jsonl');
  const prior = readJsonl(file);
  const done = new Set(prior.filter((r) => r.verdict).map((r) => r.id));
  const tries = new Map(); for (const r of prior) if (!r.verdict) tries.set(r.id, (tries.get(r.id) ?? 0) + 1);
  const todo = items.filter((it) => !done.has(it.id) && (tries.get(it.id) ?? 0) < 3);
  console.log(`${todo.length} of ${items.length} to judge`);
  let i = 0, stop = null;
  const one = async (it) => {
    const ws = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'c1380-tr-'));
    try {
      fs.copyFileSync(it.image_file, path.join(ws, 'page.jpg'));
      const t0 = Date.now();
      // The judge sees the language, the transcription, the candidate and the image: never the id's engine or kind.
      const r = await opusCall(judgePrompt({ task: 'translation', lang: it.lang, source: it.source, text: it.text }, 'the file ./page.jpg in your working directory (open it with Read before you answer)'), ws);
      if (r.cls === 'quota') { stop = 'quota reply'; return; }
      const v = parseVerdict(r.text);
      fs.appendFileSync(file, JSON.stringify({ id: it.id, model: r.model, cls: r.cls, verdict: v, raw: v ? undefined : String(r.text).slice(0, 500), usage: r.usage, list_usd: r.cost, secs: Math.round((Date.now() - t0) / 1000), at: new Date().toISOString() }) + '\n');
      console.log(`  ${it.id}: ${v ? `accept=${v.accept} ${v.fidelity}` : `unparsed ${r.cls ?? ''}`}`);
    } finally { fs.rmSync(ws, { recursive: true, force: true }); }
  };
  await Promise.all(Array.from({ length: PAR }, async () => { while (!stop && i < todo.length) { if (fs.existsSync(path.join(OUT, 'judge.stop'))) { stop = 'judge.stop'; break; } await one(todo[i++]); } }));
  if (stop) { console.log(`STOP: ${stop}`); process.exitCode = 3; }
}

if (STEP === 'packet') await packet();
else if (STEP === 'judge') await judge();
else { console.error('packet | judge  --out=DIR'); process.exit(2); }
