#!/usr/bin/env node
// PRIOR ART: scripts/batch/claude-ocr.mjs (Opus through `claude -p` on the subscription, one read dir per run that
// cli-ocr.mjs apply writes from) reads a page with no text beside it; the #734 pilot's arms.mjs sent the collate prompt
// for 30 hand-placed pages. This walks whole books: each page is read with the edition text of where the last page
// ended, and the read is placed again to find where it ends.
/**
 * Collate-read whole Hebrew manuscript books against Sefaria (v3#744). READ stage only: writes no page.
 *
 *   node --env-file=<main>/.env.production.local scripts/eval/collate-write-744/run.mjs [--books=short,short] [--conc=4] [--seg=40]
 *
 * Per book, pages (page_number > 0, in order) are cut into segments of --seg pages that are walked in parallel. A
 * segment starts with a FREE read (the live OCR prompt, no edition) of its first page, placed in the whole work by word
 * 3-gram votes (lib.mjs locate). Every page is then read with the COLLATE prompt (the pilot's, unchanged: live prompt +
 * edition window + rules + VARIANTS list) on the window that starts where the previous page's read ended. A reply that
 * says the edition does not match is placed in the whole work from its own text and read once more on that window; a
 * page that still cannot be placed, or that is blank, is `unplaced` and is never put in the apply dir.
 *
 * OUT: $JOB_SCRATCH/reads/<short>/ — <page_id>.txt (the transcription, VARIANTS cut off) + .meta.json for every PLACED
 * page (claude-ocr.mjs format: `cli-ocr.mjs apply --out=<dir>` writes from it); pages.jsonl (one row per page: status,
 * window, refs, Sefaria version + licence, placement); variants.jsonl; raw/ (every reply); prompts/<hash>.txt.
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createHash } from 'node:crypto';
import { MongoClient } from 'mongodb';
import { spawnSync } from 'node:child_process';
import { opusCall } from '../route-judge-6740/judge.mjs';
import { claudeBlocked } from '../../lib/model-limits.mjs';
import { liveOcrPrompt } from '../../lib/live-ocr-prompt.mjs';
import { languageInstruction } from '../../batch/claude-ocr.mjs';
import { contentHash } from '../../lib/write-provenance.mjs';
import { ocrReadProblem } from '../../lib/cli-chatter.mjs';
import { getPageSource } from '../../lib/page-image-url.mjs';
import { keepRead } from '../../lib/candidate-reads.mjs';
import { S, buildStream, locate, windowText, windowMeta, prepImages, readJsonl, transcriptionOf, variantsOf, NO_MATCH } from './lib.mjs';
import { WORKS, BOOKS } from './specs.mjs';
import { IMAGES, COLLATE, labelOf } from './prompt.mjs';

const arg = (n) => process.argv.find((a) => a.startsWith(`--${n}=`))?.split('=').slice(1).join('=');
const CONC = Number(arg('conc') || 4);
const SEG = Number(arg('seg') || 40);
const WEEKLY_MAX = Number(arg('weekly-max') || 60);
const only = arg('books')?.split(',');
const READ_SITE = 'scripts/eval/collate-write-744/run.mjs';
const ROUTE = 'collate-opus-sefaria (v3#744; cell test #734/PR #737)';
const CLI_VERSION = spawnSync('claude', ['--version'], { encoding: 'utf8' }).stdout?.trim();

// Placement thresholds (calibrated on the pilot's reads, see the experiment file).
// Pilot reads: placed collate reads 0.25-0.72 of their 3-grams (68-573 hits); free reads of the same pages 0.07-0.47
// (32-151 hits) where placeable; a read placed in the wrong work 3-5 hits. Hence hits and a clear lead, not share.
const GLOBAL = { score: 0.05, hits: 15, ratio: 3 };   // a free or no-match read placed in the whole work
const LOCAL = { score: 0.12, hits: 15 };              // a collate read placed near its window



const client = new MongoClient(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 60000 });
await client.connect();
const db = client.db('bookstore');
const live = await liveOcrPrompt(db, languageInstruction('Hebrew'));
const LIVE = live.base;

const streams = {};
const books = BOOKS.filter((b) => !only || only.includes(b.short) || only.includes(b.id));
for (const w of new Set(books.map((b) => b.work))) { const t0 = Date.now(); streams[w] = await buildStream(WORKS[w]); console.log(`stream ${w}: ${streams[w].tokens.length} words, ${streams[w].segs.length} segments (${Math.round((Date.now() - t0) / 1000)}s)`); }

const segments = [];
const finals = new Map(), waiting = new Map();
const queue = [];
const ctx = {};
for (const b of books) {
  const dir = path.join(S, 'reads', b.short);
  for (const d of ['raw', 'prompts', 'unplaced']) fs.mkdirSync(path.join(dir, d), { recursive: true });
  fs.writeFileSync(path.join(dir, 'prompt-ref.json'), JSON.stringify(live.ref));
  const book = await db.collection('books').findOne({ id: b.id }, { projection: { language: 1 } });
  const pages = await db.collection('pages').find({ book_id: b.id, page_number: { $gt: 0 } }, { projection: { id: 1, book_id: 1, page_number: 1, archived_photo: 1, cropped_photo: 1, split_from_spread: 1, photo: 1, enhanced_photo: 1, photo_original: 1 } }).sort({ page_number: 1 }).toArray();
  const done = new Map(readJsonl(path.join(dir, 'pages.jsonl')).filter((r) => r.status !== 'error').map((r) => [r.page_id, r]));
  ctx[b.short] = { b, dir, st: streams[b.work], language: book?.language ?? null, done };
  for (let i = 0; i < pages.length; i += SEG) {
    const seg = pages.slice(i, i + SEG);
    segments.push({ short: b.short, idx: i / SEG, pages: seg });
  }
  console.log(`${b.short}: ${pages.length} pages, ${done.size} done, ${Math.ceil(pages.length / SEG)} segments`);
}
await client.close();

let stop = null, calls = 0;
async function call(c, kind, page, prompt, buf) {
  const blocked = claudeBlocked({ weeklyMax: WEEKLY_MAX, sessionMax: 90 });
  if (blocked) { stop = blocked.reason; return null; }
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'cw-'));
  try {
    await prepImages(buf, ws);
    const hash = contentHash(prompt);
    const pf = path.join('prompts', `${hash}.txt`);
    if (!fs.existsSync(path.join(c.dir, pf))) fs.writeFileSync(path.join(c.dir, pf), prompt);
    const t0 = new Date();
    const r = await opusCall(prompt, ws);
    calls++;
    if (r.cls === 'quota') { stop = `quota: ${r.text.slice(0, 160)}`; return null; }
    const id = `${kind}-${page.page_number}-${Date.now().toString(36)}`;
    fs.writeFileSync(path.join(c.dir, 'raw', `${page.id}.${id}.txt`), r.text);
    fs.appendFileSync(path.join(c.dir, 'calls.jsonl'), JSON.stringify({ at: t0.toISOString(), id, kind, page_id: page.id, page_number: page.page_number, cls: r.cls, model: r.model, secs: Math.round((Date.now() - t0) / 1000), usage: r.usage && { in: r.usage.input_tokens, out: r.usage.output_tokens, cr: r.usage.cache_read_input_tokens, cc: r.usage.cache_creation_input_tokens } }) + '\n');
    return { ...r, id, prompt, hash, pf, started_at: t0.toISOString(), finished_at: new Date().toISOString() };
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
}

const BLANK = /<page-type>\s*(blank|cover|binding|flyleaf|endpaper)\s*<\/page-type>/i;
const hebWords = (t) => (transcriptionOf(t).replace(/<[^>]+>/g, ' ').match(/[א-ת]{2,}/g) || []).length;
const strong = (L) => L && L.score >= GLOBAL.score && L.hits >= GLOBAL.hits && L.best >= GLOBAL.ratio * Math.max(1, L.second);
const refAt = (st, p) => st.segs[st.tokens[Math.max(0, Math.min(st.tokens.length - 1, p))].seg].ref;

async function page(c, p, state) {
  const st = c.st;
  const rec = { page_id: p.id, book_id: p.book_id, page_number: p.page_number };
  const src = getPageSource(p);
  if (!src) return { rec: { ...rec, status: 'error', why: 'no image' }, state };
  let buf;
  for (let i = 0; i < 4 && !buf; i++) { try { const res = await fetch(src); if (res.ok) buf = Buffer.from(await res.arrayBuffer()); else if (res.status < 500) break; } catch { /* retry */ } if (!buf) await new Promise((r) => setTimeout(r, 3000 * (i + 1))); }
  if (!buf) return { rec: { ...rec, status: 'error', why: 'image fetch failed' }, state };
  const sha = createHash('sha256').update(buf).digest('hex');
  let win = null, anchor = null;
  if (!state) {
    const r = await call(c, 'free', p, LIVE + IMAGES, buf);
    if (!r) return null;
    if (r.cls) return { rec: { ...rec, status: 'error', why: r.cls }, state };
    if (BLANK.test(r.text) || hebWords(r.text) < 15) return { rec: { ...rec, status: 'blank', free_raw: r.id, heb_words: hebWords(r.text) }, state: null };
    const L = locate(st, r.text);
    anchor = L && { score: +L.score.toFixed(3), hits: L.hits, best: L.best, second: L.second, ref: L.start != null ? refAt(st, L.start) : null };
    if (!strong(L)) return { rec: { ...rec, status: 'unplaced', why: 'free read not placed in the work', anchor, free_raw: r.id }, state: null };
    const Lr = Math.max(150, L.end - L.start);
    win = [L.start - 60 - 0.2 * Lr, L.end + 60 + 0.3 * Lr];
  } else win = [state.end - 40, state.end + Math.max(300, 1.8 * state.L) + (state.gap || 0) * state.L];
  let r, relocated = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    win = [Math.max(0, Math.round(win[0])), Math.min(st.tokens.length, Math.round(win[1]))];
    const meta = windowMeta(st, win[0], win[1]);
    const prompt = LIVE + COLLATE(windowText(st, win[0], win[1]), labelOf(meta)) + IMAGES;
    r = await call(c, attempt ? 'recollate' : 'collate', p, prompt, buf);
    if (!r) return null;
    if (r.cls) return { rec: { ...rec, status: 'error', why: r.cls }, state };
    r.meta = meta; r.win = win;
    if (BLANK.test(r.text) && hebWords(r.text) < 15) return { rec: { ...rec, status: 'blank', raw: r.id }, state };
    if (!NO_MATCH.test(variantsOf(r.text) || '')) break;
    // The reader says the edition does not match: place its own reading in the whole work.
    const G = locate(st, r.text);
    const g = G && { score: +G.score.toFixed(3), hits: G.hits, best: G.best, second: G.second, ref: G.start != null ? refAt(st, G.start) : null };
    if (attempt || !strong(G) || (G.start < win[1] && G.end > win[0])) return { rec: { ...rec, status: 'unplaced', why: attempt ? 'no match on the relocated window either' : 'edition does not match and the read was not placed elsewhere', window: win, refs: r.meta, anchor, relocate: g, raw: r.id }, state: null };
    relocated = { from: win, ...g };
    const Lr = Math.max(150, G.end - G.start);
    win = [G.start - 60 - 0.2 * Lr, G.end + 60 + 0.3 * Lr];
  }
  const trans = transcriptionOf(r.text), vars = variantsOf(r.text);
  const L = locate(st, trans, { lo: r.win[0] - 300, hi: r.win[1] + 600 });
  const placed = L && { score: +L.score.toFixed(3), hits: L.hits, start: L.start, end: L.end, ref_start: L.start != null ? refAt(st, L.start) : null, ref_end: L.end != null ? refAt(st, L.end) : null };
  const header = (trans.match(/<page-type>/g) || []).length;
  const problems = [];
  if (vars == null) problems.push('no VARIANTS section');
  if (header !== 1) problems.push(`${header} <page-type> headers`);
  if (/^\s*leaf:.*\|\s*edition:/m.test(trans) || /EDITION \(/.test(trans)) problems.push('variant lines or the edition label inside the transcription');
  if (!(L && L.score >= LOCAL.score && L.hits >= LOCAL.hits)) problems.push('read not placed in its window');
  const chatter = ocrReadProblem(trans);
  if (chatter) problems.push(`chatter: ${chatter}`);
  const out = { ...rec, window: r.win, refs: r.meta, anchor, relocated, placed, raw: r.id, variants_n: vars ? vars.split('\n').filter((l) => /\|/.test(l)).length : null, heb_words: hebWords(trans) };
  if (problems.length) {
    fs.writeFileSync(path.join(c.dir, 'unplaced', `${p.id}.txt`), r.text);
    return { rec: { ...out, status: 'unplaced', why: problems.join('; ') }, state: null };
  }
  fs.writeFileSync(path.join(c.dir, `${p.id}.txt`), trans);
  const metaFile = { page_id: p.id, book_id: p.book_id, page_number: p.page_number, cli: 'claude', cli_version: CLI_VERSION, read_site: READ_SITE, model: r.model || 'opus', model_requested: 'opus', call_id: r.id, call_pages: 1, started_at: r.started_at, finished_at: r.finished_at, prompt_sent_chars: r.prompt.length, prompt_sent_hash: r.hash, prompt_sent_file: r.pf, language: 'Hebrew', book_language: c.language, language_override: false, call_position: 1, exit: 0, error_class: null, image_url: src, image_bytes: buf.length, image_sha256: sha, chars: trans.length, chatter: null, collate: { route: ROUTE, sefaria: r.meta, window_words: r.win, placed, relocated } };
  fs.writeFileSync(path.join(c.dir, `${p.id}.meta.json`), JSON.stringify(metaFile, null, 1));
  fs.appendFileSync(path.join(c.dir, 'variants.jsonl'), JSON.stringify({ page_id: p.id, book_id: p.book_id, page_number: p.page_number, refs: r.meta.map((m) => m.ref), version: r.meta.map((m) => m.version), variants: vars }) + '\n');
  await keepRead({ page_id: p.id, book_id: p.book_id, page_number: p.page_number, field: 'ocr', text: trans, model: 'opus', job: 'collate-write-744', meta: metaFile, prompt_text: r.prompt, source_path: path.join(c.dir, `${p.id}.txt`) }).catch(() => null);
  const span = Math.max(60, L.end - L.start);
  return { rec: { ...out, status: 'placed' }, state: { end: L.end, L: state ? 0.6 * state.L + 0.4 * span : span } };
}

// A segment whose first text page cannot be placed from a free read waits for the segment before it and starts from
// where that one ended. After a page that is not placed the walk keeps its last position (a lacuna, a commentary
// page) and widens the next window; three unplaced text pages in a row and it starts again from a free read.
async function runSegment(sg) {
  const c = ctx[sg.short];
  let state = sg.inherit ?? null, miss = 0, anyText = false;
  for (const p of sg.pages) {
    if (stop) return;
    const prev = c.done.get(p.id);
    if (prev) {
      if (prev.status === 'placed') { state = { end: prev.placed.end, L: Math.max(60, prev.placed.end - prev.placed.start), gap: 0 }; miss = 0; anyText = true; }
      else if (prev.status !== 'blank') { anyText = true; if (state) state = { ...state, gap: (state.gap || 0) + 1 }; if (++miss >= 3) state = null; }
      continue;
    }
    const res = await page(c, p, state);
    if (!res) return;   // stopped
    const r = res.rec;
    // (inheritTried: the segment before already ended, possibly with no position; then walk on from free reads —
    // without it a predecessor that ended lost re-queued this segment forever, one free read each time)
    if (!anyText && sg.idx > 0 && !sg.inherit && !sg.inheritTried && r.status === 'unplaced' && !r.window) {
      // the first text page of a later segment did not place from a free read: wait for the segment before
      console.log(`${sg.short} seg ${sg.idx}: p.${p.page_number} not placed from a free read; waits for seg ${sg.idx - 1}`);
      if (finals.has(`${sg.short}:${sg.idx - 1}`)) { queue.push({ ...sg, inherit: finals.get(`${sg.short}:${sg.idx - 1}`) ?? null, inheritTried: true }); }
      else waiting.set(`${sg.short}:${sg.idx}`, sg);
      return;
    }
    fs.appendFileSync(path.join(c.dir, 'pages.jsonl'), JSON.stringify({ ...r, at: new Date().toISOString() }) + '\n');
    c.done.set(p.id, r);
    if (r.status === 'placed') { state = res.state; state.gap = 0; miss = 0; anyText = true; }
    else if (r.status === 'blank') { /* keep the position */ }
    else if (r.status === 'error') { /* keep the position; the page is read again on the next run */ }
    else { anyText = true; if (state) state = { ...state, gap: (state.gap || 0) + 1 }; if (++miss >= 3) state = null; }
    console.log(`${sg.short} p.${p.page_number}: ${r.status}${r.placed ? ` ${r.placed.ref_start} → ${r.placed.ref_end} (${r.placed.score})` : ''}${r.why ? ` — ${r.why}` : ''}${r.relocated ? ' [relocated]' : ''}  [calls ${calls}]`);
  }
  const key = `${sg.short}:${sg.idx}`;
  finals.set(key, state);
  const next = `${sg.short}:${sg.idx + 1}`;
  if (waiting.has(next)) { const w = waiting.get(next); waiting.delete(next); queue.push({ ...w, inherit: state, inheritTried: true }); }
}

console.log(`${segments.length} segments to walk, ${CONC} at a time; weekly max ${WEEKLY_MAX}%`);
queue.push(...segments);
let active = 0;
await Promise.all(Array.from({ length: CONC }, async () => {
  for (;;) {
    if (stop) return;
    const sg = queue.shift();
    if (!sg) { if (!active) return; await new Promise((r) => setTimeout(r, 5000)); continue; }
    active++;
    try { await runSegment(sg); } finally { active--; }
  }
}));
// Segments still waiting when nothing else ran (their predecessor never finished this run): walked from free reads.
if (!stop && waiting.size) console.log(`${waiting.size} segment(s) still waiting: run again`);
console.log(`\ncalls ${calls}${stop ? `; STOPPED: ${stop}` : ''}`);
process.exit(stop ? 3 : 0);
