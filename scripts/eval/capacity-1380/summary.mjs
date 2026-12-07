#!/usr/bin/env node
// v3#1380 inbox note 2026-11-29 23:35Z, point 2: one enrichment task read from text, the book summary ("About this
// book": brief, abstract, detailed), agy against Haiku and Sonnet, on the same books. Read-only: nothing is written to
// Mongo, Supabase or R2; replies go to OUT/sum/<engine>/<book>.json.
//
// PRIOR ART: scripts/workers/lib/enrich-agy-lane.mjs (the live lane: one agy conversation per book reading the whole
//   English text; its prompt builder, summary prompt, material line and parse are imported from enrich-worker.mjs, not
//   copied). The lane asks extractions + summary + chapters in one reply; this asks the summary task alone, so the
//   three engines answer the same, smaller question over the same input. scripts/eval/enrich-from-page-summaries-8512.mjs
//   (a summary A/B with a pairwise judge: it compares two agy arms, and its judge picks a winner rather than saying
//   whether one summary is usable). route-judge-6740/judge.mjs opusCall (the claude -p call, with usage and list cost).
//
//   node --env-file=/root/sourcelibrary/.env.production.local scripts/eval/capacity-1380/summary.mjs <cmd> --out=OUT
//   draw                       15 books, seeded, one per book (rule below) -> OUT/sum/set.json
//   write --engine=agy|haiku|sonnet|opus
//   judge                      blind Opus judge, the English text open, + 3 wrong-book controls + 3 repeats
//   score                      usable share per engine (judge accept), mechanical style breaks beside it
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { MongoClient } from 'mongodb';
import * as W from '../../workers/enrich-worker.mjs';
import { gatedTextCall, agyUsage, STDIN_MESSAGE_MAX } from '../../lib/agy-cli.mjs';
import { opusCall, QUOTA } from '../route-judge-6740/judge.mjs';

const arg = (k, d = null) => process.argv.find((a) => a.startsWith(`--${k}=`))?.split('=').slice(1).join('=') ?? d;
const cmd = process.argv[2];
const OUT = path.join(arg('out'), 'sum');
fs.mkdirSync(OUT, { recursive: true });
const SEED = 'capacity-1380/2026-11-29/summary';
const h = (s) => crypto.createHash('sha256').update(`${SEED}|${s}`).digest('hex');
const F = (...p) => path.join(OUT, ...p);
const J = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
const SUFFIX = '\n\nDo not open, read or write any file and do not use any tool: everything you need is above. Write the one JSON object between two marker lines, <<<BEGIN>>> and <<<END>>>. Output nothing outside the markers: no preamble, no plan, no summary, no offers, no questions.\n';
const readJsonl = (f) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);

async function db() { const c = new MongoClient(process.env.MONGODB_URI); await c.connect(); return c; }
async function bookPages(d, id) {
  return d.collection('pages').find({ book_id: id, 'translation.data': { $type: 'string' } }, { projection: { _id: 0, id: 1, page_number: 1, 'translation.data': 1 } }).sort({ page_number: 1 }).toArray();
}

// Rule (set before the draw): visible, readable, unheld books whose translated pages are >= 90% of pages_count, with
// 20K-100K characters of English (one message, one model request on every engine), 10-150 pages; ranked by seeded
// hash; at most 3 per language; 15 books.
async function draw() {
  const c = await db(); const d = c.db('bookstore');
  const cand = await d.collection('books').find({ visible: true, pages_count: { $gte: 10, $lte: 150 }, 'pipeline_auto.hold': { $exists: false }, held: { $ne: true } }, { projection: { _id: 0, id: 1, title: 1, display_title: 1, author: 1, language: 1, pages_count: 1, pages_translated: 1 } }).toArray();
  const pool = cand.filter((b) => b.id && (b.pages_translated || 0) >= 0.9 * b.pages_count).sort((a, b) => h(a.id).localeCompare(h(b.id)));
  const set = [], perLang = {};
  for (const b of pool) {
    if (set.length >= 15) break;
    const lang = b.language || 'unknown';
    if ((perLang[lang] || 0) >= 3) continue;
    const pages = await bookPages(d, b.id);
    const chars = pages.reduce((t, p) => t + p.translation.data.length, 0);
    if (chars < 20000 || chars > 100000) continue;
    perLang[lang] = (perLang[lang] || 0) + 1;
    set.push({ ...b, text_chars: chars, translated_pages: pages.length, text_sha: crypto.createHash('sha256').update(pages.map((p) => p.translation.data).join('\n')).digest('hex').slice(0, 16) });
  }
  await c.close();
  fs.writeFileSync(F('set.json'), JSON.stringify(set, null, 1));
  console.log(`summary set: ${set.length} books`, perLang);
}

function promptFor(b, pages) {
  const lang = b.language || '';
  const summaryPrompt = W.buildSummaryPrompt({ bookTitle: b.title, englishTitle: b.display_title || undefined, bookAuthor: b.author || 'Unknown', languageContext: lang ? ` The original text is in ${lang}.` : '', hasChapters: false, material: W.AGY_SUMMARY_MATERIAL });
  return W.buildAgyEnrichPrompt({ want: ['summary'], pages, bookTitle: b.title, bookAuthor: b.author || 'Unknown', bookLanguage: lang, summaryPrompt, msgChars: STDIN_MESSAGE_MAX });
}

async function write() {
  const eng = arg('engine');
  if (!['agy', 'haiku', 'sonnet', 'opus'].includes(eng)) { console.error('--engine=agy|haiku|sonnet|opus'); process.exit(2); }
  const dir = F(eng); fs.mkdirSync(dir, { recursive: true });
  const c = await db(); const d = c.db('bookstore');
  for (const b of J(F('set.json'))) {
    const file = path.join(dir, `${b.id}.json`);
    if (fs.existsSync(file)) continue;
    const pages = await bookPages(d, b.id);
    const msgs = promptFor(b, pages);
    const sent = msgs.map((m, i) => (i === msgs.length - 1 ? m + SUFFIX : m));
    const t0 = Date.now();
    let r, answer, usage, cost = null, model = eng;
    if (eng === 'agy') {
      r = await gatedTextCall(sent, { model: 'gemini-3.8-flash-low', task: 'translate', attempts: 2, stdin: true, printTimeoutS: 900 });
      if (r.cls === 'quota') { console.log(`QUOTA stop: ${r.err || ''}`); break; }
      answer = r.answer; usage = agyUsage(r.usage); model = 'gemini-3.8-flash-low';
    } else {
      if (sent.length > 1) { console.log(`${b.id}: ${sent.length} messages, skipped`); continue; }
      const ws = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'sum1380-'));
      try { r = await opusCall(sent[0], ws, eng); } finally { fs.rmSync(ws, { recursive: true, force: true }); }
      if (r.cls === 'quota' || QUOTA.test(r.text || '')) { console.log(`QUOTA stop: ${String(r.text).slice(0, 200)}`); break; }
      answer = r.text; usage = r.usage; cost = r.cost; model = r.model;
    }
    let summary = null, err = null;
    try { summary = W.parseAgyEnrichResponse(answer, { want: ['summary'] }, null).summary; } catch (e) { err = e.message; }
    if (!summary?.brief) err ??= 'no summary brief';
    fs.writeFileSync(file, JSON.stringify({ book_id: b.id, engine: eng, model, cls: r.cls ?? null, err, summary, raw: summary ? undefined : String(answer || '').slice(0, 3000), usage, list_cost_usd: cost, prompt_chars: sent.join('').length, secs: Math.round((Date.now() - t0) / 1000), at: new Date().toISOString() }, null, 1));
    console.log(`${b.id} ${eng} ${err ? `FAIL ${err}` : 'ok'} ${Math.round((Date.now() - t0) / 1000)}s`);
  }
  await c.close();
}

const proseOf = (s) => [s?.brief, s?.abstract, s?.detailed].filter(Boolean).map(String).join('\n\n');
const BANNED = /\b(comprehensive|testament|intricate|seminal|profound|pivotal|meticulous|fascinating|remarkable|delves?|tapestry|sheds light|nuanced|multifaceted|showcases)\b/gi;
const READER = /\b(you|your|readers?)\b/gi;
export const styleBreaks = (t) => ({ em_dash: (t.match(/—/g) || []).length, banned: (t.match(BANNED) || []).map((w) => w.toLowerCase()), reader: (t.match(READER) || []).length });

function judgePrompt(b, prose) {
  return `You are checking a short reference description ("About this book") of a digitized historical book for a reading library. The book's English translation is in the file ./text.txt in your working directory: open it with Read (read all of it) before you answer. Catalogue: "${b.title}" by ${b.author || 'Unknown'}${b.language ? `, original language ${b.language}` : ''}.

The description:
<<<
${prose}
>>>

Judge whether this description could be shown to readers as it is. Check every factual statement against the text. A statement is fine if the text supports it, or if it is well-established fact about the author or work that a reference librarian would accept without a source. Report:
- invented: statements the text does not support and that are not well-established fact (an invented argument, person, date, structure, quotation or claim), each with a short verbatim quote from the description;
- wrong: statements the text contradicts, or that describe a different book;
- accept: true if a reader would not be misled by anything in it (no invented or wrong statement that matters; a vague or bland sentence is not a reason to reject), false otherwise;
- fidelity: 1-5, how well it says what the book actually is and contains (5 = accurate and specific).

Answer with one JSON object only: {"accept": bool, "fidelity": n, "invented": [{"quote": "...", "what": "..."}], "wrong": [{"quote": "...", "what": "..."}], "note": "one line"}`;
}
const parseV = (t) => { const m = String(t || '').match(/\{[\s\S]*\}/); if (!m) return null; try { const v = JSON.parse(m[0]); return typeof v.accept === 'boolean' && Array.isArray(v.invented ?? []) ? v : null; } catch { return null; } };

async function judge() {
  const set = J(F('set.json')); const byId = new Map(set.map((b) => [b.id, b]));
  const engines = ['agy', 'haiku', 'sonnet', 'opus'].filter((e) => fs.existsSync(F(e)));
  const items = [];
  for (const e of engines) for (const b of set) {
    const f = F(e, `${b.id}.json`); if (!fs.existsSync(f)) continue;
    const r = J(f); if (!r.summary?.brief) continue;
    items.push({ kind: 'item', engine: e, book: b.id, text_of: b.id, prose: proseOf(r.summary) });
  }
  // Controls: a summary shown with another book's text (expected accept=false); repeats: the same item judged twice.
  const order = (xs, salt) => [...xs].sort((a, b) => h(salt + a.engine + a.book).localeCompare(h(salt + b.engine + b.book)));
  const ctl = order(items, 'ctl').slice(0, 3).map((it, i) => ({ ...it, kind: 'wrong_book', text_of: set[(set.findIndex((b) => b.id === it.book) + 5 + i) % set.length].id }));
  const rep = order(items, 'rep').slice(0, 3).map((it) => ({ ...it, kind: 'repeat' }));
  const all = order([...items, ...ctl, ...rep], 'all');
  for (const it of all) it.id = h(`${it.kind}:${it.engine}:${it.book}:${it.text_of}`).slice(0, 10);
  fs.writeFileSync(F('judge-key.json'), JSON.stringify(all.map(({ prose, ...k }) => k), null, 1));
  const file = F('verdicts-opus.jsonl');
  const done = new Set(readJsonl(file).filter((r) => r.verdict).map((r) => r.id));
  const c = await db(); const d = c.db('bookstore');
  for (const it of all) {
    if (done.has(it.id)) continue;
    const ws = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'sumj1380-'));
    try {
      fs.writeFileSync(path.join(ws, 'text.txt'), W.pagesTextBlock(await bookPages(d, it.text_of)));
      const t0 = Date.now();
      const r = await opusCall(judgePrompt(byId.get(it.text_of), it.prose), ws, 'opus');
      if (r.cls === 'quota') { console.log('QUOTA stop'); break; }
      const v = parseV(r.text);
      fs.appendFileSync(file, JSON.stringify({ id: it.id, verdict: v, raw: v ? undefined : String(r.text).slice(0, 500), model: r.model, usage: r.usage, list_cost_usd: r.cost, secs: Math.round((Date.now() - t0) / 1000), at: new Date().toISOString() }) + '\n');
      console.log(`${it.id} ${v ? `accept=${v.accept} f=${v.fidelity}` : 'unparsed'}`);
    } finally { fs.rmSync(ws, { recursive: true, force: true }); }
  }
  await c.close();
}

function score() {
  const key = J(F('judge-key.json'));
  const v = new Map(readJsonl(F('verdicts-opus.jsonl')).filter((r) => r.verdict).map((r) => [r.id, r.verdict]));
  const set = J(F('set.json'));
  const out = { controls: [], repeats: [], engines: {} };
  for (const k of key.filter((k) => k.kind === 'wrong_book')) out.controls.push({ engine: k.engine, accept: v.get(k.id)?.accept ?? null });
  for (const k of key.filter((k) => k.kind === 'repeat')) {
    const first = key.find((x) => x.kind === 'item' && x.engine === k.engine && x.book === k.book);
    out.repeats.push({ engine: k.engine, a: v.get(first?.id)?.accept ?? null, b: v.get(k.id)?.accept ?? null });
  }
  for (const e of ['agy', 'haiku', 'sonnet', 'opus'].filter((e) => fs.existsSync(F(e)))) {
    const rows = set.map((b) => ({ b, f: F(e, `${b.id}.json`) })).filter((x) => fs.existsSync(x.f)).map((x) => ({ b: x.b, r: J(x.f) }));
    let usable = 0, judged = 0, failed = 0; const style = { em_dash: 0, banned: 0, reader: 0 }; let cost = 0, inTok = 0, outTok = 0, cacheR = 0, cacheW = 0;
    for (const { b, r } of rows) {
      cost += r.list_cost_usd || 0;
      const u = r.usage || {}; inTok += u.input_tokens ?? u.input ?? 0; outTok += u.output_tokens ?? u.output ?? 0; cacheR += u.cache_read_input_tokens ?? 0; cacheW += u.cache_creation_input_tokens ?? 0;
      if (!r.summary?.brief) { failed++; continue; }
      const k = key.find((x) => x.kind === 'item' && x.engine === e && x.book === b.id);
      const verdict = k && v.get(k.id);
      if (verdict) { judged++; if (verdict.accept) usable++; }
      const s = styleBreaks(proseOf(r.summary)); style.em_dash += s.em_dash ? 1 : 0; style.banned += s.banned.length ? 1 : 0; style.reader += s.reader ? 1 : 0;
    }
    out.engines[e] = { n: rows.length, failed, judged, usable, usable_of_n: `${usable}/${rows.length}`, style_breaks_books: style, list_cost_usd: +cost.toFixed(4), tokens: { input: inTok, output: outTok, cache_read: cacheR, cache_write: cacheW } };
  }
  fs.writeFileSync(F('score.json'), JSON.stringify(out, null, 1));
  console.log(JSON.stringify(out, null, 1));
}

if (cmd === 'draw') await draw();
else if (cmd === 'write') await write();
else if (cmd === 'judge') await judge();
else if (cmd === 'score') score();
else console.log('usage: draw | write --engine=… | judge | score  --out=OUT');
process.exit(0);
