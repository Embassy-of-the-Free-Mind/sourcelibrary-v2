#!/usr/bin/env node
// v3#1353 steps 2-5 on the draw (draw.mjs): queries, records B and C, the quote check, the blind judge, the search.
// Every model call is Opus through `claude -p` on this box's subscription (route-judge-6740/judge.mjs opusCall: Read is
// the only tool, the images sit in a sealed folder). The agy pools were under their reserve on 2026-11-29, so the
// writer is Opus too and shares a model with the judge. Nothing is written to Mongo, Supabase or R2.
//
// PRIOR ART: scripts/eval/route-judge-6740/judge.mjs (the instrument this borrows opusCall from; its verdict shape is
//   accept/fidelity/defects for a transcription, not "is this meaning supported by this quote"), the paired-arm-judge
//   skill's rules (one picture per book, blind arms, wrong-context controls, repeats for a noise floor, planted
//   positives), and scripts/eval/image-search-6871/score.py (recall@10 over a gallery pool, on image vectors).
//
//   node --env-file=/root/sourcelibrary/.env.production.local scripts/eval/picture-meaning-1353/run.mjs <stage> --out=DIR
//   stages: queries | write-b | write-c | write-c-agy | write-c-claude --model=haiku|sonnet | check | judge | judge-agy |
//           judge-arm --arm=c-haiku|c-sonnet|c-agy | judge-multi --arms=c-x1,c-x2,... | search | score     [--limit=N] [--par=3]
// (write-c-claude and judge-arm: v3#1380, the capacity run, which writes arm C with every engine on one fresh draw.)
//
// write-c-agy (inbox note 4, 2026-11-29): arm C again, same prompt and context, written by the production engine,
// agy gemini-3.8-flash-low on the milo account (AGY_HOME=/root/.agy-milo, through agy-guard), the crop attached with
// @./crop.jpg in a gated workspace (read_file only). Capped at AGY_CAP calls; stops when milo's Gemini weekly bucket is
// under 5%. judge-agy judges those records with the same Opus judge and judgePrompt (records only and the wrong-context
// controls; the planted positives and repeats measured the judge, which is unchanged).
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { opusCall } from '../route-judge-6740/judge.mjs';
import { parseJson } from '../translate-cli-lane-7075/sample.mjs';
import { makeRng } from '../lib/paired-stats.mjs';
import { wilson } from '../lib/agreement-stats.mjs';
import { quoteCheck } from '../../lib/picture-context.mjs';
import { pageWordsForSnippet } from '../../lib/strip-editorial-wrappers.mjs';
import { claudeBlocked } from '../../lib/model-limits.mjs';
import { agyCall, agyQuota, installToolGate, installNarrowAgent, gateCalls, imageNeverOpened, CLI_SAFE_ARGS } from '../../lib/agy-cli.mjs';

const arg = (k, d = null) => process.argv.find((a) => a.startsWith(`--${k}=`))?.split('=').slice(1).join('=') ?? d;
const STAGE = process.argv[2];
const OUT = arg('out');
const LIMIT = Number(arg('limit', Infinity));
const PAR = Number(arg('par', 3));
const WEEKLY_MAX = 70;
const readJsonl = (f) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
const F = (n) => path.join(OUT, n);
const SAMPLE = readJsonl(F('sample.jsonl'));
const byId = new Map(SAMPLE.map((r) => [r.row.id, r]));
const blindId = (s) => crypto.createHash('sha1').update(`1353:${s}`).digest('hex').slice(0, 10);

export const SEED = 1353, CONTROLS = 10, PLANTED = 8, REPEATS = 6;

// ---- prompts ----

const RECORD_SHAPE = `{
  "kind": "picture" | "decoration" | "binding_or_stamp",
  "title_original": string or null,   // the caption or heading the book gives the picture, exactly as printed
  "title_english": string or null,
  "text_in_picture": [string],        // mottoes, inscriptions, labels inside the picture, as printed
  "meaning": string or null,          // one or two sentences in English: what the BOOK says the picture shows or stands for
  "relation": "caption" | "heading" | "describes" | "key" | "label_ref" | "in_picture" | "none",
  "evidence": [ { "page": number, "quote": string, "english": string, "relation": "caption" | "heading" | "describes" | "key" | "label_ref" | "in_picture", "supports": string } ],
  "named": [ { "name": string, "type": "person" | "place" | "plant" | "animal" | "object" | "substance" | "idea" | "other" } ],
  "figure_label": string or null      // "Fig. 20", "Tab. 3", "Emblema XXII" as the book labels it
}`;

const RULES = `Rules:
- kind: "decoration" for an ornament, headpiece, tailpiece, border or decorated initial; "binding_or_stamp" for a binding, a library stamp, a shelf mark or a bookplate; otherwise "picture".
- No quote, no meaning. Every statement in "meaning" must rest on an evidence quote. Each quote is copied EXACTLY, letter for letter, in the original language, from the page it names (keep the book's spelling; you may cut with "…"). Never quote from a translation as if it were the original, and never quote your own description.
- If no words of the book explain the picture, or the text near it is about something else, set "meaning" to null, "relation" to "none" and "evidence" to [] (a title, text in the picture and named things may still be given). Saying "none" when it is none is the right answer.
- "named": only people, places, plants, animals, objects, substances and ideas the book's words name for THIS picture (or that are written in it). No generic tags, no single key letters.
- Answer with the JSON object only.`;

function queryPrompt(r) {
  return `You are a curious reader of a digital library of old books. Open the two images in this folder with the Read tool: crop.jpg is a picture from a book, and page.jpg is the page it is printed on. The book: ${r.row.book_title}${r.row.book_year ? ` (${r.row.book_year})` : ''}.

Look at the picture as a reader who has just met it and wants to know what it is or what it means. You may read the page around it, as such a reader would. Then write the ONE search, in plain English, that this reader would type into the library's picture search to find this picture again or to find pictures like it. Three to ten words, in the reader's own words. Do not put the book's title or author in it.

Answer with JSON only: {"query": "..."}`;
}

function writeBPrompt(r) {
  return `Open crop.jpg in this folder with the Read tool. It is a picture cut from page ${r.row.page_number} of an old book. You see the picture alone, nothing around it.

Write the picture's record in this shape:
${RECORD_SHAPE}

${RULES}
- Here the only words you have are those visible inside the crop: evidence quotes may only be such words, with "page": ${r.row.page_number} and "relation": "in_picture".`;
}

function contextForWriter(ctx) {
  const { description, gallery_id, page_id, type, ...rest } = ctx; // today's description stays out: C is written from the crop and the book's words
  return rest;
}

function writeCPrompt(r, ctx) {
  return `Open crop.jpg in this folder with the Read tool. It is a picture from page ${ctx.page_number} of an old book: ${r.row.book_title}${r.row.book_year ? ` (${r.row.book_year})` : ''}.

Below is the book's own text around it, as transcribed (JSON). "page_before" and "page_after" are the words of page ${ctx.page_number} before and after the picture (or "page_text" is the whole page when the picture's place is not known). "prev" and "next" are the neighbouring pages, "label_pages" the other pages that name the picture's figure label, "page_english" a machine translation of the page where one exists. "text_in_picture" is what the transcriber read inside the picture. "[another picture]" marks a different picture on the same page.

${JSON.stringify(contextForWriter(ctx), null, 1)}

Write the picture's record in this shape:
${RECORD_SHAPE}

${RULES}
- Quotes come from page_before / page_after / page_text (page ${ctx.page_number}), prev (page ${ctx.prev?.page_number ?? 'none'}), next (page ${ctx.next?.page_number ?? 'none'}) or label_pages, with that page's number. page_english is only there to help you read: never quote it.`;
}

// The agy writer gets the same prompt; only the way the picture is opened differs (attached, read_file).
const writeCAgyPrompt = (r, ctx) => `${writeCPrompt(r, ctx).replace('Open crop.jpg in this folder with the Read tool.', 'Open crop.jpg (attached below) with read_file.')}\n\nThe picture is attached: @./crop.jpg`;

function judgePrompt(rec, pagesText) {
  return `You are checking a record that says what a picture in an old book means, according to the book. Open with the Read tool: crop.jpg (the picture) and page.jpg (the page it is printed on)${pagesText.some((p) => p.image) ? ', and the other page images listed below' : ''}.

The record:
${JSON.stringify(rec, null, 1)}

The transcribed text of each page the record cites (the book's words, as stored):
${pagesText.map((p) => `--- page ${p.page}${p.image ? ` (image: ${p.image})` : ''}${p.note ? ` ${p.note}` : ''} ---\n${p.text || '(no page of this number in the book)'}`).join('\n\n')}

Judge with the images open:
1. supported: is every statement in "meaning" supported by the evidence quotes as they read on those pages? "yes", "partly" (some statement goes beyond them), "no", or "na" if meaning is null.
2. about_this_picture: is the quoted text about THIS picture (the one in crop.jpg), and not about another picture, another subject on the page, or another book? "yes", "no", "unclear", or "na" if there is no evidence.
3. invented: anything the record states (meaning, title, named things) that is neither in the cited text nor visible in the picture. A short list of the words, or [].
4. kind_ok: is "kind" right (picture / decoration / binding_or_stamp)? true or false.
5. null_ok: only when meaning is null: is that right, i.e. do the page and its neighbours really not explain the picture? true or false; null when meaning is given.
6. note: one line on what a reader would be told that is wrong or missing.

Answer with JSON only: {"supported": "...", "about_this_picture": "...", "invented": [], "kind_ok": true, "null_ok": null, "note": "..."}`;
}

// ---- the call ----

async function call(prompt, files, model = 'opus') {
  const ws = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'pm1353-'));
  try {
    for (const [name, rel] of Object.entries(files)) if (rel) fs.copyFileSync(path.join(OUT, rel), path.join(ws, name));
    const t0 = Date.now();
    const r = await opusCall(prompt, ws, model);
    return { ...r, ms: Date.now() - t0 };
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
}

// v3#1476: PM1353_AGY_HOME / PM1353_AGY_MODEL let the Gemini 4 rerun write arm C on another model and pool; unset, it is
// the #1353/#1380 writer unchanged.
const AGY_HOME = process.env.PM1353_AGY_HOME || '/root/.agy-milo', AGY_MODEL = process.env.PM1353_AGY_MODEL || 'gemini-3.8-flash-low', AGY_CAP = 400, AGY_WEEKLY_FLOOR = 0.05;
let agyCalls = 0;
async function agyWrite(prompt, files) {
  const ws = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'pm1353-agy-'));
  try {
    for (const [name, rel] of Object.entries(files)) if (rel) fs.copyFileSync(path.join(OUT, rel), path.join(ws, name));
    const log = installToolGate(ws, { task: 'ocr' });
    const agent = installNarrowAgent(ws, 'ocr');
    agyCalls++;
    const r = await agyCall(['-p', prompt, '--model', AGY_MODEL, ...agent, ...CLI_SAFE_ARGS], ws, { agyHome: AGY_HOME, purpose: 'eval-1353' });
    const tool_calls = gateCalls(log);
    const blind = imageNeverOpened({ cli: 'agy', tool_calls });
    return { text: blind ? '' : r.text, cls: blind ? 'image_never_opened' : r.cls, model: AGY_MODEL, ms: Math.round(r.secs * 1000), usage: r.usage, tool_calls };
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
}

async function runAll(items, file, make, validate, { writer = call, gate = () => claudeBlocked({ weeklyMax: WEEKLY_MAX }), attempts = 1 } = {}) {
  const done = new Set(readJsonl(file).filter((r) => r.out).map((r) => r.id));
  const todo = items.filter((it) => !done.has(it.id)).slice(0, LIMIT);
  console.log(`${path.basename(file)}: ${done.size} done, ${todo.length} to call`);
  let stop = null, i = 0;
  const worker = async () => {
    while (!stop && i < todo.length) {
      const it = todo[i++];
      const { prompt, files } = make(it);
      let r, out = null, tries = 0;
      while (!out && tries < attempts && !stop) {
        const b = gate();
        if (b) { stop = b; break; }
        r = await writer(prompt, files); tries++;
        if (r.cls === 'quota') { stop = { reason: 'quota reply' }; }
        out = r.text ? parseJson(r.text, validate) : null;
      }
      if (!r) break;
      fs.appendFileSync(file, JSON.stringify({ id: it.id, out, raw: out ? undefined : String(r.text).slice(0, 2000), cls: r.cls, model: r.model, ms: r.ms, usage: r.usage, ...(r.cost != null && { list_cost_usd: r.cost }), tries, ...(r.tool_calls && { tool_calls: r.tool_calls }), at: new Date().toISOString() }) + '\n');
      console.log(`${it.id} ${out ? 'ok' : `FAIL ${r.cls}`} ${Math.round(r.ms / 1000)}s`);
    }
  };
  await Promise.all(Array.from({ length: PAR }, worker));
  if (stop) { console.log(`STOP: ${JSON.stringify(stop)}`); process.exitCode = 3; }
}

const isRecord = (v) => v && typeof v === 'object' && 'meaning' in v && Array.isArray(v.evidence ?? []) && typeof v.kind === 'string';

// The wrong-context controls: a picture given another sample picture's context (another book, another stratum).
function controls() {
  const rng = makeRng(SEED + 1);
  const ocrRows = SAMPLE.filter((r) => r.stratum !== 'emblem-book');
  const pick = [...ocrRows].sort((a, b) => a.row.id.localeCompare(b.row.id)).map((r) => [rng(), r]).sort((a, b) => a[0] - b[0]).slice(0, CONTROLS).map((x) => x[1]);
  return pick.map((r, k) => {
    const donors = SAMPLE.filter((d) => d.row.book_id !== r.row.book_id && d.stratum !== r.stratum);
    const d = donors[Math.floor(makeRng(SEED + 10 + k)() * donors.length)];
    return { id: `ctl:${r.row.id}`, picture: r.row.id, donor: d.row.id };
  });
}

async function judgePackets(order, pages) {
  const packets = [];
  for (const it of order) {
    const r = byId.get(it.picture);
    const cited = [...new Set((it.rec.evidence ?? []).map((e) => Number(e.page)).filter(Number.isFinite))];
    const pagesText = [];
    for (const n of cited) {
      const p = await pages.findOne({ book_id: it.book, page_number: n }, { projection: { 'ocr.data': 1 } });
      const own = it.book === r.row.book_id;
      const image = own && n === r.row.page_number ? 'page.jpg' : own && n === r.context.prev?.page_number && r.files.prev ? 'prev.jpg' : own && n === r.context.next?.page_number && r.files.next ? 'next.jpg' : null;
      pagesText.push({ page: n, image, text: p ? pageWordsForSnippet(String(p.ocr?.data ?? '')).slice(0, 6000) : null, note: own ? '' : '' });
    }
    const files = { 'crop.jpg': r.files.crop, 'page.jpg': r.files.page };
    if (pagesText.some((p) => p.image === 'prev.jpg')) files['prev.jpg'] = r.files.prev;
    if (pagesText.some((p) => p.image === 'next.jpg')) files['next.jpg'] = r.files.next;
    packets.push({ id: it.id, prompt: judgePrompt(it.rec, pagesText), files });
  }
  return packets;
}

// ---- stages ----

const stages = {
  async queries() {
    if (fs.existsSync(F('records-c.jsonl')) || fs.existsSync(F('records-b.jsonl'))) { console.error('queries come before any record: records-b/c exist'); process.exit(2); }
    await runAll(SAMPLE.map((r) => ({ id: r.row.id, r })), F('queries.jsonl'), ({ r }) => ({ prompt: queryPrompt(r), files: { 'crop.jpg': r.files.crop, 'page.jpg': r.files.page } }), (v) => typeof v.query === 'string' && v.query.length > 2);
  },
  async 'write-b'() {
    await runAll(SAMPLE.map((r) => ({ id: r.row.id, r })), F('records-b.jsonl'), ({ r }) => ({ prompt: writeBPrompt(r), files: { 'crop.jpg': r.files.crop } }), isRecord);
  },
  async 'write-c'() {
    const items = [...SAMPLE.map((r) => ({ id: r.row.id, r, ctx: r.context })), ...controls().map((c) => ({ id: c.id, r: byId.get(c.picture), ctx: byId.get(c.donor).context }))];
    fs.writeFileSync(F('controls.json'), JSON.stringify(controls(), null, 1));
    await runAll(items, F('records-c.jsonl'), ({ r, ctx }) => ({ prompt: writeCPrompt(r, ctx), files: { 'crop.jpg': r.files.crop } }), isRecord);
  },
  async 'write-c-agy'() {
    // The meter's lock is per account (model-limits.mjs agyAccount reads AGY_HOME from the env): set it, or the default
    // account's lock is read and the milo calls never start.
    process.env.AGY_HOME = AGY_HOME;
    const items = [...SAMPLE.map((r) => ({ id: r.row.id, r, ctx: r.context })), ...controls().map((c) => ({ id: c.id, r: byId.get(c.picture), ctx: byId.get(c.donor).context }))];
    let lastQ = 0, q = null;
    const gate = () => {
      if (agyCalls >= AGY_CAP) return { reason: `cap ${AGY_CAP} agy calls` };
      if (Date.now() - lastQ > 5 * 60_000) { q = agyQuota(AGY_HOME); lastQ = Date.now(); }
      if (!q) return { reason: 'milo quota unreadable' };
      if (q.gemini.weekly < AGY_WEEKLY_FLOOR) return { reason: `milo Gemini weekly ${(q.gemini.weekly * 100).toFixed(1)}% < 5%` };
      return null;
    };
    await runAll(items, F('records-c-agy.jsonl'), ({ r, ctx }) => ({ prompt: writeCAgyPrompt(r, ctx), files: { 'crop.jpg': r.files.crop } }), isRecord, { writer: agyWrite, gate, attempts: 2 });
    console.log(`agy calls this run: ${agyCalls}`);
  },
  // v3#1380: arm C written by another Claude model (--model=haiku|sonnet), same prompt, context and crop as write-c.
  async 'write-c-claude'() {
    const model = arg('model');
    if (!['haiku', 'sonnet', 'opus'].includes(model)) { console.error('--model=haiku|sonnet|opus'); process.exit(2); }
    const items = [...SAMPLE.map((r) => ({ id: r.row.id, r, ctx: r.context })), ...controls().map((c) => ({ id: c.id, r: byId.get(c.picture), ctx: byId.get(c.donor).context }))];
    fs.writeFileSync(F('controls.json'), JSON.stringify(controls(), null, 1));
    await runAll(items, F(`records-c-${model}.jsonl`), ({ r, ctx }) => ({ prompt: writeCPrompt(r, ctx), files: { 'crop.jpg': r.files.crop } }), isRecord, { writer: (p, f) => call(p, f, model) });
  },
  async check() {
    // Every quote against the WHOLE stored page it names (the book's words, pageWordsForSnippet), fetched from Mongo.
    const { MongoClient } = await import('mongodb');
    const c = new MongoClient(process.env.MONGODB_URI); await c.connect();
    const pages = c.db('bookstore').collection('pages');
    const cache = new Map();
    const pageWords = async (bookId, n) => {
      const k = `${bookId}:${n}`;
      if (!cache.has(k)) { const p = await pages.findOne({ book_id: bookId, page_number: Number(n) }, { projection: { 'ocr.data': 1, id: 1 } }); cache.set(k, p ? { id: p.id, words: pageWordsForSnippet(String(p.ocr?.data ?? '')), raw: String(p.ocr?.data ?? '') } : null); }
      return cache.get(k);
    };
    const ctl = new Map(controls().map((x) => [x.id, x]));
    const out = [];
    // v3#1476: every records-c-*.jsonl in the folder (the blind arm codes of judge-multi), not only the #1380 names.
    const ARMS = ['b', 'c', ...fs.readdirSync(OUT).filter((f) => /^records-c-[a-z0-9-]+\.jsonl$/.test(f)).map((f) => f.slice('records-'.length, -'.jsonl'.length)).sort()];
    for (const arm of ARMS) {
      for (const rec of readJsonl(F(`records-${arm}.jsonl`)).filter((x) => x.out)) {
        const isCtl = ctl.has(rec.id);
        const picture = byId.get(isCtl ? ctl.get(rec.id).picture : rec.id);
        // A control's quotes are checked on the donor's book: that is the text the writer was given.
        const bookId = isCtl ? byId.get(ctl.get(rec.id).donor).row.book_id : picture.row.book_id;
        const ev = [];
        for (const e of rec.out.evidence ?? []) {
          const p = await pageWords(bookId, e.page);
          let res = p ? quoteCheck(e.quote, p.words) : { found: false, short: false, no_page: true };
          // Text in the picture may live only inside the read's own <image-desc> description: say so, apart.
          let where = res.found ? 'page' : null;
          if (!res.found && p && e.relation === 'in_picture') { const d = quoteCheck(e.quote, p.raw); if (d.found) { res = d; where = 'description_only'; } }
          ev.push({ page: e.page, quote: e.quote, relation: e.relation, found: res.found, short: res.short, where, no_page: !p });
        }
        const failed = ev.filter((e) => e.found === false).length, unjudged = ev.filter((e) => e.found === null).length;
        out.push({ arm, id: rec.id, control: isCtl, meaning: rec.out.meaning ?? null, relation: rec.out.relation ?? null, kind: rec.out.kind,
          quotes: ev.length, failed, unjudged, evidence: ev,
          // A meaning whose quotes fail, or that has no quote, is blanked.
          meaning_kept: rec.out.meaning && ev.length > 0 && failed === 0 && unjudged === 0 ? rec.out.meaning : null });
      }
    }
    fs.writeFileSync(F('check.jsonl'), out.map((x) => JSON.stringify(x)).join('\n') + '\n');
    for (const arm of ARMS) {
      const rs = out.filter((x) => x.arm === arm && !x.control);
      const q = rs.reduce((s, x) => s + x.quotes, 0), f = rs.reduce((s, x) => s + x.failed, 0), u = rs.reduce((s, x) => s + x.unjudged, 0);
      console.log(`${arm}: ${rs.length} records, ${rs.filter((x) => x.meaning).length} with a meaning, ${rs.filter((x) => x.meaning_kept).length} kept; quotes ${q}, failed ${f}, unjudged ${u}, description-only ${rs.reduce((s, x) => s + x.evidence.filter((e) => e.where === 'description_only').length, 0)}`);
    }
    for (const arm of ARMS.slice(1)) { const cs = out.filter((x) => x.control && x.arm === arm);
    console.log(`controls ${arm}: ${cs.length}, came back none: ${cs.filter((x) => !x.meaning || x.relation === 'none').length}`); }
    await c.close();
  },
  async judge() {
    const { MongoClient } = await import('mongodb');
    const c = new MongoClient(process.env.MONGODB_URI); await c.connect();
    const pages = c.db('bookstore').collection('pages');
    const recs = { b: new Map(readJsonl(F('records-b.jsonl')).filter((x) => x.out).map((x) => [x.id, x.out])), c: new Map(readJsonl(F('records-c.jsonl')).filter((x) => x.out).map((x) => [x.id, x.out])) };
    const ctl = new Map(controls().map((x) => [x.id, x]));
    const items = [];
    // B: only where a meaning is given (a null-meaning B record from the crop alone has nothing to judge but its kind).
    for (const [id, o] of recs.b) if (o.meaning) items.push({ kind: 'item', arm: 'b', picture: id, rec: o, book: byId.get(id).row.book_id });
    for (const [id, o] of recs.c) {
      if (ctl.has(id)) items.push({ kind: 'wrong_context', arm: 'c', picture: ctl.get(id).picture, rec: o, book: byId.get(ctl.get(id).donor).row.book_id });
      else items.push({ kind: 'item', arm: 'c', picture: id, rec: o, book: byId.get(id).row.book_id });
    }
    // Planted: a C record of another book's picture (with a meaning), set against this picture. The judge must say no.
    const rng = makeRng(SEED + 2);
    const withMeaning = [...recs.c].filter(([id, o]) => !ctl.has(id) && o.meaning && o.evidence?.length).sort((a, b) => a[0].localeCompare(b[0]));
    const hosts = [...withMeaning].map((x) => [rng(), x]).sort((a, b) => a[0] - b[0]).slice(0, PLANTED).map((x) => x[1]);
    hosts.forEach(([id], k) => {
      const donors = withMeaning.filter(([d]) => byId.get(d).row.book_id !== byId.get(id).row.book_id && byId.get(d).stratum !== byId.get(id).stratum);
      const [did, dout] = donors[(k * 7 + 3) % donors.length];
      items.push({ kind: 'planted', arm: 'c', picture: id, donor: did, rec: dout, book: byId.get(did).row.book_id });
    });
    // Repeats: the same C item judged a second time.
    const reps = withMeaning.filter(([id]) => !hosts.some(([h]) => h === id)).map((x) => [rng(), x]).sort((a, b) => a[0] - b[0]).slice(0, REPEATS);
    for (const [, [id, o]] of reps) items.push({ kind: 'repeat', arm: 'c', picture: id, rec: o, book: byId.get(id).row.book_id });
    for (const it of items) it.id = blindId(`${it.kind}:${it.arm}:${it.picture}:${it.donor ?? ''}`);
    fs.writeFileSync(F('judge-key.json'), JSON.stringify(items.map(({ rec, ...k }) => k), null, 1));
    // The judged record never carries the arm; B and C are judged in the same shuffled stream.
    const order = items.map((it) => [makeRng(SEED + 3 + items.indexOf(it))(), it]).sort((a, b) => a[0] - b[0]).map((x) => x[1]);
    const packets = await judgePackets(order, pages);
    await c.close();
    const valid = (v) => ['yes', 'partly', 'no', 'na'].includes(v.supported) && typeof v.about_this_picture === 'string' && Array.isArray(v.invented ?? []);
    await runAll(packets, F('verdicts-opus.jsonl'), (p) => ({ prompt: p.prompt, files: p.files }), valid);
  },
  async 'judge-agy'() { return stages['judge-arm']('c-agy'); },
  // v3#1380: judge-agy for any extra C arm (--arm=c-agy|c-haiku|c-sonnet), same judge and prompt.
  async 'judge-arm'(armArg) {
    const ARM = armArg || arg('arm');
    if (!/^c-(agy|haiku|sonnet|opus)$/.test(ARM ?? '')) { console.error('--arm=c-agy|c-haiku|c-sonnet|c-opus'); process.exit(2); }
    const { MongoClient } = await import('mongodb');
    const c = new MongoClient(process.env.MONGODB_URI); await c.connect();
    const pages = c.db('bookstore').collection('pages');
    const ctl = new Map(controls().map((x) => [x.id, x]));
    const items = [];
    for (const { id, out: o } of readJsonl(F(`records-${ARM}.jsonl`)).filter((x) => x.out)) {
      if (ctl.has(id)) items.push({ kind: 'wrong_context', arm: ARM, picture: ctl.get(id).picture, rec: o, book: byId.get(ctl.get(id).donor).row.book_id });
      else items.push({ kind: 'item', arm: ARM, picture: id, rec: o, book: byId.get(id).row.book_id });
    }
    for (const it of items) it.id = blindId(`${it.kind}:${it.arm}:${it.picture}:`);
    fs.writeFileSync(F(`judge-key-${ARM}.json`), JSON.stringify(items.map(({ rec, ...k }) => k), null, 1));
    const order = items.map((it) => [makeRng(SEED + ({ 'c-agy': 5, 'c-haiku': 6, 'c-sonnet': 7, 'c-opus': 8 })[ARM] + items.indexOf(it))(), it]).sort((a, b) => a[0] - b[0]).map((x) => x[1]);
    const packets = await judgePackets(order, pages);
    await c.close();
    const valid = (v) => ['yes', 'partly', 'no', 'na'].includes(v.supported) && typeof v.about_this_picture === 'string' && Array.isArray(v.invented ?? []);
    await runAll(packets, F(`verdicts-opus-${ARM}.jsonl`), (p) => ({ prompt: p.prompt, files: p.files }), valid);
  },
  // v3#1476: several C arms judged in ONE blind shuffled stream, so judge drift between batches cannot make a difference
  // between arms. --arms=c-x1,c-x2,... names records-<arm>.jsonl files in OUT; arm codes are neutral (the folder's
  // arms.json, written by the caller, maps them to models; the judge never sees either). Same judgePrompt and packets
  // as judge-arm; wrong-context controls of every arm and REPEATS repeats of random items are in the same stream.
  async 'judge-multi'() {
    const ARMS = String(arg('arms') || '').split(',').filter(Boolean);
    if (!ARMS.length || !ARMS.every((a) => /^c-[a-z0-9-]+$/.test(a) && fs.existsSync(F(`records-${a}.jsonl`)))) { console.error('--arms=c-x1,c-x2 (records-<arm>.jsonl in --out)'); process.exit(2); }
    const { MongoClient } = await import('mongodb');
    const c = new MongoClient(process.env.MONGODB_URI); await c.connect();
    const pages = c.db('bookstore').collection('pages');
    const ctl = new Map(controls().map((x) => [x.id, x]));
    const items = [];
    for (const ARM of ARMS) for (const { id, out: o } of readJsonl(F(`records-${ARM}.jsonl`)).filter((x) => x.out)) {
      if (ctl.has(id)) items.push({ kind: 'wrong_context', arm: ARM, picture: ctl.get(id).picture, rec: o, book: byId.get(ctl.get(id).donor).row.book_id });
      else items.push({ kind: 'item', arm: ARM, picture: id, rec: o, book: byId.get(id).row.book_id });
    }
    const rng = makeRng(SEED + 1476);
    const reps = items.filter((it) => it.kind === 'item' && it.rec.meaning).map((it) => [rng(), it]).sort((a, b) => a[0] - b[0]).slice(0, REPEATS).map((x) => ({ ...x[1], kind: 'repeat' }));
    items.push(...reps);
    for (const it of items) it.id = blindId(`multi:${it.kind}:${it.arm}:${it.picture}:`);
    fs.writeFileSync(F('judge-key-multi.json'), JSON.stringify(items.map(({ rec, ...k }) => k), null, 1));
    const order = items.map((it) => [rng(), it]).sort((a, b) => a[0] - b[0]).map((x) => x[1]);
    const packets = await judgePackets(order, pages);
    await c.close();
    const valid = (v) => ['yes', 'partly', 'no', 'na'].includes(v.supported) && typeof v.about_this_picture === 'string' && Array.isArray(v.invented ?? []);
    await runAll(packets, F('verdicts-opus-multi.jsonl'), (p) => ({ prompt: p.prompt, files: p.files }), valid);
  },
  async search() {
    // BM25 over the pool, no model. A: today's description. C: today's description plus the C record's English fields
    // (title_english, meaning as kept by the check, text in the picture, named things), as a stored record would add.
    const pool = readJsonl(F('pool.jsonl'));
    const queries = new Map(readJsonl(F('queries.jsonl')).filter((x) => x.out).map((x) => [x.id, x.out.query]));
    const check = new Map(readJsonl(F('check.jsonl')).filter((x) => x.arm === 'c' && !x.control).map((x) => [x.id, x]));
    const recC = new Map(readJsonl(F('records-c.jsonl')).filter((x) => x.out).map((x) => [x.id, x.out]));
    const recB = new Map(readJsonl(F('records-b.jsonl')).filter((x) => x.out).map((x) => [x.id, x.out]));
    const checkB = new Map(readJsonl(F('check.jsonl')).filter((x) => x.arm === 'b').map((x) => [x.id, x]));
    const extra = (o, ck) => (o ? [o.title_english, ck?.meaning_kept, ...(o.text_in_picture ?? []), ...(o.named ?? []).map((n) => n.name)].filter(Boolean).join(' ') : '');
    const tok = (s) => (String(s ?? '').normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().match(/[\p{L}\p{N}]+/gu) || []).filter((w) => w.length > 1 && !STOP.has(w)).map(stem);
    const conds = {
      A: (r) => r.description,
      B: (r) => (byId.has(r.id) ? `${r.description} ${extra(recB.get(r.id), checkB.get(r.id))}` : r.description),
      C: (r) => (byId.has(r.id) ? `${r.description} ${extra(recC.get(r.id), check.get(r.id))}` : r.description),
    };
    const res = {};
    // Two pools: the 2,000 rows (the targets alone carry B/C text: an upper bound), and the 80 sampled pictures alone,
    // where every row carries its own A, B and C text, so no condition has longer documents than its distractors.
    const pools = { full: pool, sampled: pool.filter((r) => byId.has(r.id)) };
    for (const [poolName, rowsOf] of Object.entries(pools)) for (const [cond, text] of Object.entries(conds)) {
      const name = `${poolName}:${cond}`;
      const docs = rowsOf.map((r) => ({ id: r.id, t: tok(text(r)) }));
      const N = docs.length, avg = docs.reduce((s, d) => s + d.t.length, 0) / N, df = new Map();
      for (const d of docs) for (const w of new Set(d.t)) df.set(w, (df.get(w) ?? 0) + 1);
      const ranks = [];
      for (const [id, q] of queries) {
        const qt = [...new Set(tok(q))];
        const score = (d) => { let s = 0; const tf = new Map(); for (const w of d.t) tf.set(w, (tf.get(w) ?? 0) + 1); for (const w of qt) { const f = tf.get(w) ?? 0; if (!f) continue; const idf = Math.log(1 + (N - df.get(w) + 0.5) / (df.get(w) + 0.5)); s += idf * (f * 2.2) / (f + 1.2 * (0.25 + 0.75 * d.t.length / avg)); } return s; };
        const scored = docs.map((d) => [d.id, score(d)]).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
        const target = scored.find((x) => x[0] === id);
        // Ties with the target are counted against it (pessimistic rank).
        const rank = target[1] > 0 ? scored.filter((x) => x[1] >= target[1]).length : null;
        ranks.push({ id, stratum: byId.get(id).stratum, query: q, rank });
      }
      res[name] = ranks;
    }
    fs.writeFileSync(F('search.json'), JSON.stringify(res, null, 1));
    for (const [name, ranks] of Object.entries(res)) {
      const k = ranks.filter((r) => r.rank && r.rank <= 10).length;
      console.log(`${name}: top-10 ${k}/${ranks.length}, top-1 ${ranks.filter((r) => r.rank === 1).length}, unmatched ${ranks.filter((r) => !r.rank).length}`);
    }
    for (const [poolName, k] of [['full', 10], ['sampled', 1], ['sampled', 3]]) {
      const top = (cond) => new Map(res[`${poolName}:${cond}`].map((r) => [r.id, Boolean(r.rank && r.rank <= k)]));
      const a = top('A'), cc = top('C');
      console.log(`${poolName} top-${k}: C and not A ${[...cc].filter(([id, v]) => v && !a.get(id)).length}; A and not C ${[...a].filter(([id, v]) => v && !cc.get(id)).length}`);
    }
    for (const [name, ranks] of Object.entries(res)) console.log(`${name}: MRR ${(ranks.reduce((s, r) => s + (r.rank ? 1 / r.rank : 0), 0) / ranks.length).toFixed(3)}, top-3 ${ranks.filter((r) => r.rank && r.rank <= 3).length}`);
  },
};

const STOP = new Set('the a an of and or in on to with for by from is are at as this that its it his her their be which what who how why where do does picture pictures image images old book books show shows showing page'.split(' '));
const stem = (w) => w.replace(/(?:ies)$/, 'y').replace(/(?:es|s)$/, '').replace(/(?:ing|ed)$/, '');

if (!OUT || !stages[STAGE]) { console.error(`stages: ${Object.keys(stages).join(' | ')} --out=DIR`); process.exit(2); }
await stages[STAGE]();
export { wilson };
