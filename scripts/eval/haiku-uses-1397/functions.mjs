#!/usr/bin/env node
// v3#1397 part C2-C4: three functions never measured on Haiku, each on the same items for Haiku and the engine that
// does the job today, read-only (replies go to files under --out; nothing is written to Mongo, Supabase or R2).
//   C2 chapters + index from a book's English text: the live enrich-agy-lane prompt (enrich-worker.mjs
//      buildAgyEnrichPrompt, want extractions + chapters, imported, not copied). Live engine: agy Flash low.
//   C3 catalogue details: the live catalogue-agy-lane tier-3 prompt (catalogue-classify.mjs buildClassifyPrompt on the
//      book's first 25 OCR pages). Live engine: agy Flash low.
//   C4 a cheap screen before an Opus read: page image + stored OCR -> flag or pass, scored against the verdicts Opus
//      already wrote to book_checks (no new judge: the earlier Opus read is the label). No engine does this today.
// The judge for C2 and C3 is Opus through claude -p, blind to the arm, with the evidence open as files; each has
// wrong-book controls, planted errors and repeats.
// PRIOR ART: capacity-1380/summary.mjs (the same shape for the summary task: draw rule, writers, Opus judge with the
//   text open; this file's C2 is that file with the chapters + index tasks instead of the summary), catalogue-agy-lane.mjs
//   (the live C3 call, which writes to books: here only its prompt and parser are used), route-judge-6740/judge.mjs
//   (opusCall). No screen-with-controls recipe exists yet (paired-arm-judge SKILL.md "recipes still to write").
//
//   node --env-file=/root/sourcelibrary/.env.production.local scripts/eval/haiku-uses-1397/functions.mjs <task> <step> --out=DIR
//   task c2|c3|c4; step draw | write --engine=haiku|agy | judge | score
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { MongoClient } from 'mongodb';
import * as W from '../../workers/enrich-worker.mjs';
import { buildClassifyPrompt, parseClassifyReply, ocrSamplesFrom, MAX_METADATA_OCR_PAGES } from '../../lib/catalogue-classify.mjs';
import { gatedTextCall, agyUsage, STDIN_MESSAGE_MAX } from '../../lib/agy-cli.mjs';
import { getPageSource } from '../../lib/page-image-url.mjs';
import { opusCall, QUOTA } from '../route-judge-6740/judge.mjs';

const arg = (k, d = null) => process.argv.find((a) => a.startsWith(`--${k}=`))?.split('=').slice(1).join('=') ?? d;
const [TASK, STEP] = process.argv.slice(2);
const OUT = path.join(arg('out'), TASK);
fs.mkdirSync(OUT, { recursive: true });
const SEED = `haiku-uses-1397/${TASK}`;
const h = (s) => crypto.createHash('sha256').update(`${SEED}|${s}`).digest('hex');
const F = (...p) => path.join(OUT, ...p);
const J = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
const readJsonl = (f) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
const SUFFIX = '\n\nDo not open, read or write any file and do not use any tool: everything you need is above. Write the one JSON object between two marker lines, <<<BEGIN>>> and <<<END>>>. Output nothing outside the markers: no preamble, no plan, no summary, no offers, no questions.\n';
const AGY_CAP = Number(process.env.HAIKU1397_AGY_CAP || 60);   // per task; the job's whole cap (250) is split across stages
const AGY_FLOOR = 0.05;
async function db() { const c = new MongoClient(process.env.MONGODB_URI); await c.connect(); return c; }
const ws = (p) => fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), p));
async function fetchImage(url, file) { const r = await fetch(url); if (!r.ok) throw new Error(`image HTTP ${r.status}`); fs.writeFileSync(file, Buffer.from(await r.arrayBuffer())); }
const parseObj = (t) => { const s = String(t || ''); const b = s.match(/<<<BEGIN>>>([\s\S]*?)<<<END>>>/); const m = (b ? b[1] : s).match(/\{[\s\S]*\}/); if (!m) return null; try { return JSON.parse(m[0]); } catch { return null; } };

// ─────────────────────────────── C2: chapters + index ───────────────────────────────
// Draw rule (as #1380's summary set): visible, unheld books, 10-150 pages, >= 90% translated, 20K-100K characters of
// English (one message on every engine), ranked by seeded hash, at most 3 per language; 40 books, none of #1380's 15.
async function c2draw() {
  const c = await db(); const d = c.db('bookstore');
  const skip = new Set();
  const prev = 'scripts/eval/capacity-1380/results/usable-items.jsonl';
  if (fs.existsSync(prev)) for (const r of readJsonl(prev)) if (r.task === 'summary') skip.add(r.item);
  const cand = await d.collection('books').find({ visible: true, pages_count: { $gte: 10, $lte: 150 }, 'pipeline_auto.hold': { $exists: false }, held: { $ne: true } }, { projection: { _id: 0, id: 1, title: 1, display_title: 1, author: 1, language: 1, pages_count: 1, pages_translated: 1 } }).toArray();
  const pool = cand.filter((b) => b.id && !skip.has(b.id) && (b.pages_translated || 0) >= 0.9 * b.pages_count).sort((a, b) => h(a.id).localeCompare(h(b.id)));
  const set = [], perLang = {};
  for (const b of pool) {
    if (set.length >= Number(arg('n', 40))) break;
    const lang = b.language || 'unknown';
    if ((perLang[lang] || 0) >= 3) continue;
    const inputs = await W.loadPhase6Inputs(d, b);
    const chars = inputs.pages.reduce((t, p) => t + (p.translation?.data?.length || 0), 0);
    if (chars < 20000 || chars > 100000) continue;
    perLang[lang] = (perLang[lang] || 0) + 1;
    set.push({ ...b, text_chars: chars });
  }
  await c.close();
  fs.writeFileSync(F('set.json'), JSON.stringify(set, null, 1));
  console.log(`c2 set: ${set.length} books`, perLang);
}
async function c2prompt(d, b) {
  const book = await d.collection('books').findOne({ id: b.id });
  const inputs = await W.loadPhase6Inputs(d, book);
  const batches = W.planPageBatches(inputs.pages, inputs.chapterTexts);
  const ranges = batches.map((x) => ({ start: x[0].page_number, end: x[x.length - 1].page_number }));
  let prep = null; try { prep = await W.prepareChapterExtraction(d, b.id); } catch { /* no OCR pages: index only */ }
  const want = ['extractions', ...(prep ? ['chapters'] : [])];
  const msgs = W.buildAgyEnrichPrompt({ want, pages: batches.flat(), ranges, bookTitle: book.title, bookAuthor: book.author || 'Unknown', bookLanguage: book.language || '', chapterPrompt: prep?.prompt, msgChars: STDIN_MESSAGE_MAX });
  return { msgs, want, ranges, pages: inputs.pages };
}

// ─────────────────────────────── C3: catalogue details ───────────────────────────────
// Draw rule: visible, live, not artwork, not held, 10-1,500 pages, >= 3 OCR pages among the first 25, at most 3 per
// language, ranked by seeded hash, not in C2's set; 45 books.
async function c3draw() {
  const c = await db(); const d = c.db('bookstore');
  const c2 = fs.existsSync(path.join(arg('out'), 'c2', 'set.json')) ? new Set(J(path.join(arg('out'), 'c2', 'set.json')).map((b) => b.id)) : new Set();
  const cand = await d.collection('books').find({ visible: true, pages_count: { $gte: 10, $lte: 1500 }, content_type: { $ne: 'artwork' }, held: { $ne: true }, 'pipeline_auto.hold': { $exists: false } }, { projection: { _id: 0, id: 1, title: 1, author: 1, language: 1, published: 1, year: 1, display_title: 1 } }).toArray();
  const pool = cand.filter((b) => b.id && !c2.has(b.id)).sort((a, b) => h(a.id).localeCompare(h(b.id)));
  const set = [], perLang = {};
  for (const b of pool) {
    if (set.length >= Number(arg('n', 45))) break;
    const lang = b.language || 'unknown';
    if ((perLang[lang] || 0) >= 3) continue;
    const pages = await d.collection('pages').find({ book_id: b.id, 'ocr.data': { $exists: true, $ne: '' } }, { projection: { _id: 0, id: 1, page_number: 1 } }).sort({ page_number: 1 }).limit(MAX_METADATA_OCR_PAGES).toArray();
    if (pages.length < 3) continue;
    perLang[lang] = (perLang[lang] || 0) + 1;
    set.push(b);
  }
  await c.close();
  fs.writeFileSync(F('set.json'), JSON.stringify(set, null, 1));
  console.log(`c3 set: ${set.length} books`, perLang);
}
async function c3pages(d, id) {
  return d.collection('pages').find({ book_id: id, 'ocr.data': { $exists: true, $ne: '' } }, { projection: { _id: 0, id: 1, page_number: 1, 'ocr.data': 1, archived_photo: 1, cropped_photo: 1, photo: 1, split_from_spread: 1, enhanced_photo: 1, photo_original: 1 } }).sort({ page_number: 1 }).limit(MAX_METADATA_OCR_PAGES).toArray();
}

// ─────────────────────────────── writers (C2, C3) ───────────────────────────────
async function agyRoom() {
  const { agyQuota } = await import('../../lib/agy-cli.mjs');
  const q = agyQuota(process.env.AGY_HOME || '');
  return q && q.gemini.weekly >= AGY_FLOOR ? null : `milo weekly ${q ? (q.gemini.weekly * 100).toFixed(1) : '?'}% < ${AGY_FLOOR * 100}%`;
}
async function write() {
  const eng = arg('engine');
  if (!['agy', 'haiku'].includes(eng)) { console.error('--engine=agy|haiku'); process.exit(2); }
  if (eng === 'agy' && process.env.AGY_HOME !== '/root/.agy-milo') { console.error('agy arm runs on AGY_HOME=/root/.agy-milo only (brief)'); process.exit(2); }
  const dir = F(eng); fs.mkdirSync(dir, { recursive: true });
  const c = await db(); const d = c.db('bookstore');
  let agyCalls = readJsonl(F('agy-calls.jsonl')).length;
  const set = J(F('set.json'));
  const conc = Number(arg('concurrency', eng === 'agy' ? 2 : 3));
  let stop = null;
  const one = async (b) => {
    const file = path.join(dir, `${b.id}.json`);
    if (fs.existsSync(file) || stop) return;
    let msgs, parse;
    if (TASK === 'c2') {
      const p = await c2prompt(d, b); msgs = p.msgs;
      parse = (a) => { const r = W.parseAgyEnrichResponse(a, { want: p.want, ranges: p.ranges }, null); return { extractions: r.extractions, chapters: r.chaptersText ? JSON.parse(r.chaptersText) : null, want: p.want }; };
    } else {
      const pages = await c3pages(d, b.id);
      msgs = [buildClassifyPrompt(b, ocrSamplesFrom(pages))];
      parse = (a) => { const s = String(a || ''); const m = s.match(/<<<BEGIN>>>([\s\S]*?)<<<END>>>/); return parseClassifyReply(m ? m[1] : s); };
    }
    const sent = msgs.map((m, i) => (i === msgs.length - 1 ? m + SUFFIX : m));
    const t0 = Date.now();
    let answer, usage = null, cost = null, model = eng, cls = null, requests = null;
    if (eng === 'agy') {
      if (agyCalls >= AGY_CAP) { stop = `agy cap ${AGY_CAP} for ${TASK}`; return; }
      if (agyCalls % 10 === 0) { const low = await agyRoom(); if (low) { stop = low; return; } }
      agyCalls++;
      const r = await gatedTextCall(sent, { model: 'gemini-3.8-flash-low', task: 'translate', attempts: 2, stdin: true, printTimeoutS: 900 });
      fs.appendFileSync(F('agy-calls.jsonl'), JSON.stringify({ at: new Date().toISOString(), book: b.id, requests: r.requests ?? r.calls ?? 1, cls: r.cls ?? null }) + '\n');
      if (r.cls === 'quota') { stop = `QUOTA: ${String(r.err || '').slice(0, 160)}`; return; }
      answer = r.answer; usage = agyUsage(r.usage); model = 'gemini-3.8-flash-low'; cls = r.cls ?? null; requests = r.requests ?? null;
    } else {
      if (sent.length > 1) { fs.writeFileSync(file, JSON.stringify({ book_id: b.id, engine: eng, err: `${sent.length} messages: not one call` }, null, 1)); return; }
      const w = ws('h1397-');
      let r; try { r = await opusCall(sent[0], w, 'haiku'); } finally { fs.rmSync(w, { recursive: true, force: true }); }
      if (r.cls === 'quota' || (QUOTA.test(r.text || '') && String(r.text).length < 400)) { stop = `QUOTA: ${String(r.text).slice(0, 160)}`; return; }
      answer = r.text; usage = r.usage; cost = r.cost; model = r.model; cls = r.cls;
    }
    let out = null, err = null;
    try { out = parse(answer); } catch (e) { err = e.message; }
    if (!out) err ??= 'no parse';
    fs.writeFileSync(file, JSON.stringify({ book_id: b.id, engine: eng, model, cls, err, out, raw: out ? undefined : String(answer || '').slice(0, 3000), usage, requests, list_cost_usd: cost, prompt_chars: sent.join('').length, secs: Math.round((Date.now() - t0) / 1000), at: new Date().toISOString() }, null, 1));
    console.log(`${b.id} ${eng} ${err ? `FAIL ${err}` : 'ok'} ${Math.round((Date.now() - t0) / 1000)}s`);
  };
  let i = 0;
  await Promise.all(Array.from({ length: conc }, async () => { while (!stop && i < set.length) await one(set[i++]); }));
  await c.close();
  if (stop) { console.log(`STOPPED: ${stop}`); process.exitCode = 3; }
}

// ─────────────────────────────── judges (C2, C3) ───────────────────────────────
const c2show = (o) => {
  const ch = (o.chapters || []).map((x) => `- p.${x.pageNumber ?? x.startPage ?? '?'}: ${x.title}${x.level > 1 ? ` (level ${x.level})` : ''}`).join('\n') || '(no chapter list)';
  const ex = (o.extractions || []).map((e, i) => `Section ${i + 1} (pages ${e.pageRange ? `${e.pageRange.start}-${e.pageRange.end}` : e.pages || '?'})\n  summary: ${e.summary || ''}\n  themes: ${(e.themes || []).join('; ')}\n  people: ${(e.people || []).map((p) => (typeof p === 'string' ? p : p.name)).join('; ')}\n  places: ${(e.places || []).map((p) => (typeof p === 'string' ? p : p.name)).join('; ')}\n  concepts: ${(e.concepts || []).map((p) => (typeof p === 'string' ? p : p.term || p.name)).join('; ')}\n  quotes: ${(e.quotes || []).map((q) => `"${String(q.text || q).slice(0, 240)}"${q.page ? ` (p.${q.page})` : ''}`).join(' | ')}`).join('\n\n');
  return `CHAPTER LIST:\n${ch}\n\nINDEX BY SECTION:\n${ex}`;
};
const c3show = (o) => {
  const k = ['language', 'secondary_languages', 'script', 'author', 'estimated_year', 'estimated_century', 'display_title', 'description', 'categories', 'subject_keywords'];
  return k.map((x) => `- ${x}: ${JSON.stringify(o?.[x] ?? null)}`).join('\n');
};
function judgePrompt(b, shown) {
  if (TASK === 'c2') return `You are checking a chapter list and a section index made by a model for a digitized historical book in a reading library. Readers use the chapter list to jump to a chapter and the index to find people, places, concepts and quotations. The book's English translation, page by page, is in ./text.txt in your working directory: open it with Read and read all of it before you answer. Catalogue: "${b.title}" by ${b.author || 'Unknown'}.

${shown}

Check it against the text. Report:
- wrong: entries a reader would be misled by: a chapter that is not a real division of the text or starts on a page far from the one given (more than 2 pages off), a person, place or concept not in that section's pages, a quotation not in the text (small wording slips aside), a section summary that misstates the pages. Give each with a short quote of the entry.
- invented: anything with no basis in the text at all (a subset of wrong).
- accept: true if a reader using this chapter list and index would not be misled by anything that matters (a thin or incomplete index is not a reason to reject; wrong or invented entries are), false otherwise.
- fidelity: 1-5 (5 = accurate and useful).

Answer with one JSON object only: {"accept": bool, "fidelity": n, "wrong": [{"quote": "...", "what": "..."}], "invented": [{"quote": "...", "what": "..."}], "note": "one line"}`;
  return `You are checking catalogue details a model proposed for a digitized historical book in a reading library. The book's first transcribed pages are in ./ocr.txt and the images of its first pages are ./p1.jpg, ./p2.jpg, ./p3.jpg (those that exist) in your working directory: open the text and the images with Read before you answer. Stored catalogue title: "${b.title}"; stored author: ${b.author || 'Unknown'}; stored date: ${b.published || b.year || 'Unknown'}.

PROPOSED DETAILS:
${shown}

Check each detail against the pages (title page first) and against well-established facts about the work that a reference librarian would accept without a source. Report:
- wrong: details a reader or cataloguer would be misled by (wrong language of the text, wrong or invented author, a date more than 25 years off or an impossible century, an English title that says something the work is not, a description that states something untrue of this book, subjects that do not fit), each with the field and a short quote.
- accept: true if these details could be shown to readers without misleading them (a vague but true description is fine), false otherwise.
- fidelity: 1-5 (5 = accurate and specific).

Answer with one JSON object only: {"accept": bool, "fidelity": n, "wrong": [{"field": "...", "quote": "...", "what": "..."}], "note": "one line"}`;
}
const parseV = (t) => { const v = parseObj(t); return v && typeof v.accept === 'boolean' && Array.isArray(v.wrong ?? []) ? v : null; };
// Planted errors (each must be rejected): C2 adds an invented chapter and an invented person; C3 moves the year by 150
// and swaps in another book's author.
function plant(o, other) {
  const x = JSON.parse(JSON.stringify(o));
  if (TASK === 'c2') {
    x.chapters = [...(x.chapters || []), { title: 'On the Transmutation of Lead by the Moon\'s Dew', pageNumber: 3, level: 1 }];
    if (x.extractions?.[0]) x.extractions[0].people = [...(x.extractions[0].people || []), 'Bartholomew Quillfeather of Antwerp'];
    return x;
  }
  const y = Number(x.estimated_year); x.estimated_year = Number.isFinite(y) && y > 0 ? y + 150 : 1890;
  x.author = other?.author && other.author !== x.author ? other.author : 'Johannes Quillfeather'; // imprint-write-ok: planted control on an in-memory candidate record, not a books write (#1397)
  return x;
}
async function judge() {
  const set = J(F('set.json')); const byId = new Map(set.map((b) => [b.id, b]));
  const engines = ['agy', 'haiku'].filter((e) => fs.existsSync(F(e)));
  const items = [];
  for (const e of engines) for (const b of set) {
    const f = F(e, `${b.id}.json`); if (!fs.existsSync(f)) continue;
    const r = J(f); if (!r.out) continue;
    items.push({ kind: 'item', engine: e, book: b.id, evidence_of: b.id, out: r.out });
  }
  const order = (xs, salt) => [...xs].sort((a, b) => h(salt + a.engine + a.book).localeCompare(h(salt + b.engine + b.book)));
  const ctl = [], rep = [], pl = [];
  for (const e of engines) {
    const mine = order(items.filter((x) => x.engine === e), 'ctl');
    mine.slice(0, 2).forEach((it, i) => ctl.push({ ...it, kind: 'wrong_book', evidence_of: mine[(i + Math.ceil(mine.length / 2)) % mine.length].book }));
    mine.slice(2, 5).forEach((it) => pl.push({ ...it, kind: 'planted', out: plant(it.out, byId.get(mine[(mine.indexOf(it) + 3) % mine.length].book)) }));
    mine.slice(5, 8).forEach((it) => rep.push({ ...it, kind: 'repeat' }));
  }
  const all = order([...items, ...ctl, ...pl, ...rep], 'all');
  for (const it of all) it.id = h(`${it.kind}:${it.engine}:${it.book}:${it.evidence_of}`).slice(0, 10);
  fs.writeFileSync(F('judge-key.json'), JSON.stringify(all.map(({ out, ...k }) => k), null, 1));
  const file = F('verdicts-opus.jsonl');
  const done = new Set(readJsonl(file).filter((r) => r.verdict).map((r) => r.id));
  const c = await db(); const d = c.db('bookstore');
  let stop = null, i = 0;
  const one = async (it) => {
    if (done.has(it.id) || stop) return;
    const w = ws('h1397j-');
    try {
      const ev = byId.get(it.evidence_of);
      if (TASK === 'c2') {
        const inputs = await W.loadPhase6Inputs(d, await d.collection('books').findOne({ id: ev.id }));
        fs.writeFileSync(path.join(w, 'text.txt'), W.pagesTextBlock(inputs.pages));
      } else {
        const pages = await c3pages(d, ev.id);
        fs.writeFileSync(path.join(w, 'ocr.txt'), ocrSamplesFrom(pages).map((s) => `--- Page ${s.pageNumber} ---\n${s.text}`).join('\n\n'));
        for (const [k, p] of pages.slice(0, 3).entries()) { const u = getPageSource(p); if (u) await fetchImage(u, path.join(w, `p${k + 1}.jpg`)).catch(() => {}); }
      }
      const t0 = Date.now();
      const r = await opusCall(judgePrompt(ev, TASK === 'c2' ? c2show(it.out) : c3show(it.out)), w, 'opus');
      if (r.cls === 'quota') { stop = 'QUOTA'; return; }
      const v = parseV(r.text);
      fs.appendFileSync(file, JSON.stringify({ id: it.id, verdict: v, raw: v ? undefined : String(r.text).slice(0, 500), model: r.model, usage: r.usage, list_cost_usd: r.cost, secs: Math.round((Date.now() - t0) / 1000), at: new Date().toISOString() }) + '\n');
      console.log(`${it.id} ${it.kind} ${v ? `accept=${v.accept} f=${v.fidelity}` : 'unparsed'}`);
    } finally { fs.rmSync(w, { recursive: true, force: true }); }
  };
  await Promise.all(Array.from({ length: Number(arg('concurrency', 3)) }, async () => { while (!stop && i < all.length) await one(all[i++]); }));
  await c.close();
  if (stop) { console.log(`STOPPED: ${stop}`); process.exitCode = 3; }
}

// ─────────────────────────────── C4: the screen ───────────────────────────────
// Draw rule: pages an Opus reader judged in book_checks, OCR-only findings, whose stored OCR has not changed since the
// check. Defective: page outcome "serious" with at least one OCR-class defect (O1-O44) of severity_v2 major or
// critical. Clean: page outcome "clean" in a check whose stages include OCR. One page per book, seeded; 30 + 30.
const OPUS_READER = { 'reader.model': { $in: ['claude-opus-5-5', 'claude -p --model opus', 'opus'] } };
async function c4draw() {
  const c = await db(); const d = c.db('bookstore');
  const checks = await d.collection('book_checks').find(OPUS_READER, { projection: { _id: 1, book_id: 1, checked_at: 1, method_id: 1, 'frame.stages': 1, page_notes: 1, page_findings: 1, 'frame.page_provenance': 1 } }).toArray();
  const cands = { defective: [], clean: [] };
  for (const ch of checks) {
    const stages = ch.frame?.stages || [];
    for (const pn of ch.page_notes || []) {
      const errs = (ch.page_findings || []).find((f) => f.page_number === pn.page_number)?.errors || [];
      const ocrBad = (pn.defects || []).some((x) => /^O\d/.test(x.class || '') && (x.severity_v2 === 'major' || x.severity_v2 === 'critical'));
      if (pn.outcome === 'serious' && ocrBad) cands.defective.push({ check: String(ch._id), method: ch.method_id, book_id: ch.book_id, page_number: pn.page_number, checked_at: ch.checked_at, defects: (pn.defects || []).map((x) => ({ class: x.class, severity_v2: x.severity_v2, what: String(x.what || '').slice(0, 160) })) });
      else if (pn.outcome === 'clean' && !errs.length && (stages.includes('ocr') || !stages.length)) cands.clean.push({ check: String(ch._id), method: ch.method_id, book_id: ch.book_id, page_number: pn.page_number, checked_at: ch.checked_at, defects: [] });
    }
  }
  const pick = async (rows, n, label) => {
    const out = [], books = new Set();
    for (const r of rows.sort((a, b) => h(`${label}:${a.book_id}:${a.page_number}`).localeCompare(h(`${label}:${b.book_id}:${b.page_number}`)))) {
      if (out.length >= n) break;
      if (books.has(r.book_id)) continue;
      const p = await d.collection('pages').findOne({ book_id: r.book_id, page_number: r.page_number }, { projection: { _id: 0, id: 1, 'ocr.data': 1, 'ocr.updated_at': 1, archived_photo: 1, cropped_photo: 1, photo: 1, split_from_spread: 1, enhanced_photo: 1, photo_original: 1 } });
      const t = p?.ocr?.data || '';
      if (!p || t.length < 200 || !p.ocr.updated_at || new Date(p.ocr.updated_at) > new Date(r.checked_at)) continue;
      const img = getPageSource(p); if (!img) continue;
      const bk = await d.collection('books').findOne({ id: r.book_id }, { projection: { _id: 0, language: 1, title: 1 } });
      books.add(r.book_id);
      out.push({ ...r, label, page_id: p.id, image_url: img, language: bk?.language || null, title: bk?.title || null, ocr_sha: crypto.createHash('sha256').update(t).digest('hex').slice(0, 16) });
    }
    return out;
  };
  const defective = await pick(cands.defective, Number(arg('n', 30)), 'defective');
  const clean = await pick(cands.clean.filter((r) => !defective.some((x) => x.book_id === r.book_id)), Number(arg('n', 30)), 'clean');
  await c.close();
  fs.writeFileSync(F('set.json'), JSON.stringify({ candidates: { defective: cands.defective.length, clean: cands.clean.length }, items: [...defective, ...clean] }, null, 1));
  console.log(`c4: ${defective.length} defective (of ${cands.defective.length}), ${clean.length} clean (of ${cands.clean.length})`);
}
const SCREEN = (lang, text) => `You are a fast first check before an expert proofreader. Below is the stored transcription of one page of a historical${lang ? ` ${lang}` : ''} book. The page image is ./page.jpg in your working directory: open it with Read and compare.

TRANSCRIPTION:
"""
${text}
"""

Flag the page if the transcription has any error that would mislead a reader: text on the page that is missing (a line, a paragraph, a column, a note), text that is not on the page (invented, repeated, or from another page), wrong words or names that change the meaning, wrong numbers or dates. Do NOT flag spelling conventions (long s, u/v, abbreviations), punctuation, line breaks, hyphenation, markup tags, or small slips that mislead no one.

Answer with one JSON object only: {"flag": true|false, "reasons": [{"quote": "...", "what": "..."}]}`;
async function c4write() {
  const eng = arg('engine', 'haiku');
  if (eng !== 'haiku') { console.error('c4 runs the Haiku screen only'); process.exit(2); }
  const dir = F(eng); fs.mkdirSync(dir, { recursive: true });
  const set = J(F('set.json')).items;
  const c = await db(); const d = c.db('bookstore');
  const text = new Map((await d.collection('pages').find({ id: { $in: set.map((x) => x.page_id) } }, { projection: { _id: 0, id: 1, 'ocr.data': 1 } }).toArray()).map((p) => [p.id, p.ocr.data]));
  await c.close();
  // Items: every drawn page as stored; plus controls on clean pages, which must be flagged: 6 wrong-page (another clean
  // page's text with this image) and 8 planted omissions (a fifth of the lines dropped from the middle).
  const clean = set.filter((x) => x.label === 'clean').sort((a, b) => h(`c4ctl:${a.page_id}`).localeCompare(h(`c4ctl:${b.page_id}`)));
  const items = set.map((x) => ({ id: h(`item:${x.page_id}`).slice(0, 10), kind: 'item', label: x.label, page_id: x.page_id, image_url: x.image_url, language: x.language, text: text.get(x.page_id) }));
  clean.slice(0, 6).forEach((x, i) => items.push({ id: h(`wp:${x.page_id}`).slice(0, 10), kind: 'wrong_page', label: 'control', page_id: x.page_id, image_url: x.image_url, language: x.language, text: text.get(clean[(i + 10) % clean.length].page_id) }));
  for (const x of clean.slice(6, 14)) {
    const lines = text.get(x.page_id).split('\n'); const idx = lines.map((l, i) => [l, i]).filter(([l]) => l.trim().length > 15);
    if (idx.length < 6) continue;
    const k = Math.max(2, Math.floor(idx.length * 0.2)); const s = Math.floor(idx.length * 0.4);
    const drop = new Set(idx.slice(s, s + k).map(([, i]) => i));
    items.push({ id: h(`pl:${x.page_id}`).slice(0, 10), kind: 'planted', label: 'control', page_id: x.page_id, image_url: x.image_url, language: x.language, text: lines.filter((_, i) => !drop.has(i)).join('\n'), dropped: drop.size });
  }
  fs.writeFileSync(F('items-key.json'), JSON.stringify(items.map(({ text: t, ...k }) => k), null, 1));
  const file = F(eng, 'replies.jsonl');
  const done = new Set(readJsonl(file).filter((r) => r.flag != null).map((r) => r.id));
  let stop = null, i = 0;
  const todo = items.filter((x) => !done.has(x.id));
  const one = async (it) => {
    const w = ws('h1397s-');
    try {
      await fetchImage(it.image_url, path.join(w, 'page.jpg'));
      const t0 = Date.now();
      const r = await opusCall(SCREEN(it.language, it.text), w, 'haiku');
      if (r.cls === 'quota') { stop = 'QUOTA'; return; }
      const v = parseObj(r.text);
      fs.appendFileSync(file, JSON.stringify({ id: it.id, flag: typeof v?.flag === 'boolean' ? v.flag : null, reasons: v?.reasons ?? null, raw: v ? undefined : String(r.text).slice(0, 400), model: r.model, usage: r.usage, list_cost_usd: r.cost, secs: Math.round((Date.now() - t0) / 1000), at: new Date().toISOString() }) + '\n');
      console.log(`${it.id} ${it.kind}/${it.label} flag=${v?.flag}`);
    } catch (e) { console.log(`${it.id} error ${e.message}`); } finally { fs.rmSync(w, { recursive: true, force: true }); }
  };
  await Promise.all(Array.from({ length: Number(arg('concurrency', 4)) }, async () => { while (!stop && i < todo.length) await one(todo[i++]); }));
  if (stop) { console.log(`STOPPED: ${stop}`); process.exitCode = 3; }
}

// ─────────────────────────────── score ───────────────────────────────
function score() {
  if (TASK === 'c4') {
    const key = J(F('items-key.json')); const rep = new Map(readJsonl(F('haiku', 'replies.jsonl')).filter((r) => r.flag != null).map((r) => [r.id, r]));
    const cnt = (f) => { const ks = key.filter(f); const got = ks.filter((k) => rep.has(k.id)); return { n: ks.length, answered: got.length, flagged: got.filter((k) => rep.get(k.id).flag).length }; };
    const cost = [...rep.values()].reduce((a, r) => a + (r.list_cost_usd || 0), 0);
    const out = { defective: cnt((k) => k.kind === 'item' && k.label === 'defective'), clean: cnt((k) => k.kind === 'item' && k.label === 'clean'), wrong_page: cnt((k) => k.kind === 'wrong_page'), planted: cnt((k) => k.kind === 'planted'), haiku_list_usd: +cost.toFixed(4), calls: rep.size };
    fs.writeFileSync(F('score.json'), JSON.stringify(out, null, 1)); console.log(out); return;
  }
  const key = J(F('judge-key.json')); const set = J(F('set.json'));
  const v = new Map(readJsonl(F('verdicts-opus.jsonl')).filter((r) => r.verdict).map((r) => [r.id, r.verdict]));
  const jcost = readJsonl(F('verdicts-opus.jsonl')).reduce((a, r) => a + (r.list_cost_usd || 0), 0);
  const out = { judge_list_usd: +jcost.toFixed(2), engines: {}, controls: {}, paired: null };
  for (const e of ['agy', 'haiku']) {
    if (!fs.existsSync(F(e))) continue;
    const rows = set.map((b) => ({ b, f: F(e, `${b.id}.json`) })).filter((x) => fs.existsSync(x.f)).map((x) => ({ b: x.b, r: J(x.f) }));
    let usable = 0, judged = 0, failed = 0, cost = 0, requests = 0;
    const per = {};
    for (const { b, r } of rows) {
      cost += r.list_cost_usd || 0; requests += r.requests || (e === 'agy' ? 1 : 0);
      if (!r.out) { failed++; per[b.id] = 0; continue; }
      const k = key.find((x) => x.kind === 'item' && x.engine === e && x.book === b.id);
      const vv = k && v.get(k.id);
      if (vv) { judged++; if (vv.accept) usable++; per[b.id] = vv.accept ? 1 : 0; }
    }
    out.engines[e] = { drawn: set.length, written: rows.length, failed, judged, usable, usable_of_drawn: `${usable}/${set.length}`, list_cost_usd: +cost.toFixed(4), agy_requests: e === 'agy' ? requests : undefined, per_book: per };
    const vs = (kind) => key.filter((k) => k.kind === kind && k.engine === e).map((k) => v.get(k.id)).filter(Boolean);
    out.controls[e] = { wrong_book_rejected: `${vs('wrong_book').filter((x) => !x.accept).length}/${vs('wrong_book').length}`, planted_rejected: `${vs('planted').filter((x) => !x.accept).length}/${vs('planted').length}`,
      repeats_same: `${key.filter((k) => k.kind === 'repeat' && k.engine === e).filter((k) => { const a = key.find((x) => x.kind === 'item' && x.engine === e && x.book === k.book); return v.get(k.id) && a && v.get(a.id) && v.get(k.id).accept === v.get(a.id).accept; }).length}/${vs('repeat').length}` };
  }
  if (out.engines.agy && out.engines.haiku) {
    const a = out.engines.agy.per_book, b = out.engines.haiku.per_book; let hOnly = 0, aOnly = 0, both = 0;
    for (const id of Object.keys(a)) if (id in b) { if (a[id] && b[id]) both++; else if (b[id]) hOnly++; else if (a[id]) aOnly++; }
    out.paired = { both_usable: both, haiku_only: hOnly, agy_only: aOnly };
  }
  fs.writeFileSync(F('score.json'), JSON.stringify(out, null, 1));
  console.log(JSON.stringify(out, (k, x) => (k === 'per_book' ? undefined : x), 1));
}

const STEPS = { draw: { c2: c2draw, c3: c3draw, c4: c4draw }[TASK], write: TASK === 'c4' ? c4write : write, judge, score };
if (!STEPS[STEP] || !['c2', 'c3', 'c4'].includes(TASK)) { console.log('usage: functions.mjs c2|c3|c4 draw|write|judge|score --out=DIR'); process.exit(1); }
await STEPS[STEP]();
process.exit(process.exitCode ?? 0);
