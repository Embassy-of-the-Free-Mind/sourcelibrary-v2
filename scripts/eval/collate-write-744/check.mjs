#!/usr/bin/env node
// PRIOR ART: the #734 pilot's judge.mjs (cloudlayer /root/jobs/collate-734/scripts: blind Opus judge with and without
// the edition, one output a call, page + crops) — its no-reference prompt is used here word for word; route-judge-6740
// judge.mjs / paired-arm.mjs own the file format (key.json, verdicts-opus.jsonl) and the check and score. This adds the
// checks a WRITE needs: the wrong-passage control on pages of the run, and the open check whose rows feed
// cli-ocr.mjs apply --by-eye.
/**
 *   node --env-file=… check.mjs sample                 # results dir: key.json, packet.json, recipe.json (judge sample 1 in 10 + controls)
 *   node --env-file=… check.mjs judge [--conc=4]       # verdicts-opus.jsonl (blind, edition withheld)
 *   node --env-file=… check.mjs wrongpass [--conc=4]   # wrong-passage control, 1 placed page in 20 -> $S/wrongpass.jsonl
 *   node --env-file=… check.mjs eye --pages=FILE       # open check of the listed page ids -> $S/eye.jsonl (+ by-eye rows)
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { opusCall, TAXONOMY } from '../route-judge-6740/judge.mjs';
import { claudeBlocked } from '../../lib/model-limits.mjs';
import { S, buildStream, locate, windowText, windowMeta, prepImages, readJsonl, readWords, transcriptionOf, variantsOf, NO_MATCH } from './lib.mjs';
import { WORKS, BOOKS } from './specs.mjs';

const arg = (n) => process.argv.find((a) => a.startsWith(`--${n}=`))?.split('=').slice(1).join('=');
const OUT = path.resolve('scripts/eval/route-judge-6740/results/collate-write-744');
const CONC = Number(arg('conc') || 4);
const sha256 = (t) => crypto.createHash('sha256').update(t).digest('hex');
const rid = () => crypto.randomBytes(5).toString('hex');
const parseJsonLoose = (t) => { const s = String(t || ''); const a = s.indexOf('{'), b = s.lastIndexOf('}'); if (a < 0 || b < a) return null; try { return JSON.parse(s.slice(a, b + 1)); } catch { return null; } };
async function pool(items, conc, fn) { let i = 0; await Promise.all(Array.from({ length: conc }, async () => { while (i < items.length) await fn(items[i++]); })); }

/** Every placed page of the run, in book and page order, with its read. */
function placed() {
  const out = [];
  for (const b of BOOKS) {
    const dir = path.join(S, 'reads', b.short);
    const last = new Map(); for (const r of readJsonl(path.join(dir, 'pages.jsonl'))) last.set(r.page_id, r);
    for (const r of [...last.values()].filter((r) => r.status === 'placed').sort((x, y) => x.page_number - y.page_number)) {
      const meta = JSON.parse(fs.readFileSync(path.join(dir, `${r.page_id}.meta.json`), 'utf8'));
      out.push({ ...r, short: b.short, work: b.work, dir, text: fs.readFileSync(path.join(dir, `${r.page_id}.txt`), 'utf8'), image_url: meta.image_url });
    }
  }
  return out;
}
const imgCache = new Map();
async function image(url) {
  if (imgCache.has(url)) return imgCache.get(url);
  for (let i = 0; i < 4; i++) { try { const r = await fetch(url); if (r.ok) { const b = Buffer.from(await r.arrayBuffer()); imgCache.set(url, b); if (imgCache.size > 50) imgCache.delete(imgCache.keys().next().value); return b; } } catch { /* retry */ } await new Promise((r) => setTimeout(r, 3000)); }
  throw new Error(`image ${url}`);
}
async function withImages(url, fn) {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'ck-'));
  try { await prepImages(await image(url), ws); return await fn(ws); } finally { fs.rmSync(ws, { recursive: true, force: true }); }
}
const blocked = () => claudeBlocked({ weeklyMax: Number(arg('weekly-max') || 60), sessionMax: 90 });

// ── the judge's prompt: the pilot's, without the reference (its `noref` branch), word for word ──
const PROMPT = (text) => `You are checking a candidate transcription of one page of a Hebrew-script manuscript against the page image, for a library that publishes the transcription beside the image. The image is the only authority: read the leaf yourself, closely, line by line, and compare.

The page is ./page.jpg in your working directory; ./crop1.jpg, ./crop2.jpg and ./crop3.jpg are its top, middle and bottom, enlarged (they overlap). Open all four with the Read tool before you answer, and use the crops to read the hand.

CANDIDATE TRANSCRIPTION:
"""
${text}
"""

Answer these, reading the image yourself:
- own_reads: three short runs (4-8 words each) that YOU read on the leaf from the image, from three different parts of the page (top, middle, bottom), each with where it is ("top line 2", "middle, right column"). Read them from the image, not from the candidate or the reference.
- accept: would a reader be served by publishing this candidate as this page's transcription (every line, in order, the right words), with nothing that matters lost, added or changed? true or false.
- fidelity: 1-5 to the page (5 faithful and complete, 4 small slips that mislead no one, 3 usable with real errors, 2 substantially wrong or incomplete, 1 not this page's text at all).
- share_correct: your estimate (0 to 1) of the share of the leaf's text that the candidate gives correctly, word for word (a word dropped, wrong or invented counts against it).
- invented_spans: every span of the candidate that is NOT on the leaf, each {"quote": verbatim from the candidate, a few words, "kind": "not_on_leaf" (invented, recited from memory, from another page or passage) | "edition_over_illegible" (the reference's or a known text's wording written where the leaf cannot be read) | "edition_over_different" (the known text's wording where the leaf reads differently), "words": approximate number of words}. [] if none.
- leaf_variants: places in the part of the page that the REFERENCE covers where the LEAF clearly reads differently from the reference (a word added, missing, or different; ignore plene/defective spelling, abbreviation and final forms). Each {"leaf": what the leaf has, "reference": what the reference has}. List up to 15; count all in leaf_variants_n. If the reference does not cover this leaf at all, say so in reader_note and give [] and 0.
- missed_variants: of those leaf_variants, the ones where the CANDIDATE gives the reference's reading instead of the leaf's: each {"leaf": ..., "candidate": ...}. Count in missed_variants_n.
- defects: every other defect in the candidate, each tagged with ONE class code from this list (E2 only if nothing fits):
${TAXONOMY}
  with a short verbatim quote and a severity: "cosmetic", "misleads" or "wrong_text" (the candidate says something the page does not). Invented spans above are also listed here as wrong_text (O1 or O3).
- reader_note: one line, what a reader of this page would notice.

Markup tags (<page-type>, <unclear>, <margin>, <header>, [illegible] and the like) are the library's markup; judge them only where they misplace or drop content. [illegible] or <unclear> over a hard word is honest, not a defect, unless the word is plainly legible.

Answer with one JSON object only: {"own_reads": [{"where": "...", "text": "..."}], "accept": bool, "fidelity": n, "share_correct": x, "invented_spans": [...], "leaf_variants": [...], "leaf_variants_n": n, "missed_variants": [...], "missed_variants_n": n, "defects": [{"class": "O6", "quote": "...", "severity": "misleads", "what": "..."}], "reader_note": "..."}`;
const ok = (v) => v && typeof v.accept === 'boolean' && Number(v.fidelity) >= 1 && Number(v.fidelity) <= 5 && Array.isArray(v.defects ?? []);

// The sample: every 10th placed page of each book (offset 5), as it stands when `sample` runs; pages read later get
// their own sample rows on the next `sample` (ids of earlier rows are kept).
function sample() {
  const P = placed();
  fs.mkdirSync(OUT, { recursive: true });
  const keyF = path.join(OUT, 'key.json'), packF = path.join(S, 'packet-full.json');
  const key = fs.existsSync(keyF) ? JSON.parse(fs.readFileSync(keyF, 'utf8')) : [];
  const pack = fs.existsSync(packF) ? JSON.parse(fs.readFileSync(packF, 'utf8')) : [];
  const have = new Set(key.filter((k) => k.kind === 'item').map((k) => k.page_id));
  const add = (r, kind, imgOf) => { const id = rid(); key.push({ id, judged_as: id, cell: 'hebrew-ms', route: 'collate', kind, page_id: r.page_id, book_id: r.book_id, page_number: r.page_number, short: r.short, read_sha256: sha256(r.text), image_page_id: imgOf?.page_id ?? r.page_id }); pack.push({ id, text: r.text, image_url: (imgOf ?? r).image_url }); };
  const byBook = new Map(); for (const r of P) (byBook.get(r.short) || byBook.set(r.short, []).get(r.short)).push(r);
  let n = 0;
  for (const rs of byBook.values()) rs.forEach((r, i) => { if (i % 10 === 5 && !have.has(r.page_id)) { add(r, 'item'); n++; } });
  // Controls, once, when asked (--controls, after the reads are in, so they spread over every book): 4 wrong-page rows
  // (a read against another book's page image) and 6 repeats.
  if (process.argv.includes('--controls') && !key.some((k) => k.kind === 'wrong_page')) {
    const items = key.filter((k) => k.kind === 'item');
    const books = [...byBook.keys()];
    for (let i = 0; i < Math.min(4, items.length); i++) { const k = items[i * Math.floor(items.length / 4)]; const r = P.find((x) => x.page_id === k.page_id); const other = P.find((x) => x.short !== r.short && x.short === books[(books.indexOf(r.short) + 1) % books.length]) || P.find((x) => x.short !== r.short); if (other) add(r, 'wrong_page', other); }
    for (let i = 0; i < Math.min(6, items.length); i++) { const k = items[Math.floor((i + 0.5) * items.length / 6)]; const r = P.find((x) => x.page_id === k.page_id); add(r, 'repeat'); }
  }
  pack.sort(() => Math.random() - 0.5);
  fs.writeFileSync(keyF, JSON.stringify(key, null, 1));
  fs.writeFileSync(packF, JSON.stringify(pack, null, 1));
  fs.writeFileSync(path.join(OUT, 'packet.json'), JSON.stringify(pack.map(({ id, text }) => ({ id, text })), null, 1));
  console.log(`${n} new sample items; key ${key.length} rows (${P.length} placed pages)`);
}

async function judge() {
  const pack = JSON.parse(fs.readFileSync(path.join(S, 'packet-full.json'), 'utf8'));
  const file = path.join(OUT, 'verdicts-opus.jsonl');
  const prev = readJsonl(file), done = new Set(prev.filter((r) => r.verdict).map((r) => r.id));
  const tries = new Map(); for (const r of prev) if (!r.verdict) tries.set(r.id, (tries.get(r.id) ?? 0) + 1);
  const todo = pack.filter((it) => !done.has(it.id) && (tries.get(it.id) ?? 0) < 3);
  console.log(`${todo.length} of ${pack.length} to judge`);
  let stop = false;
  await pool(todo, CONC, async (it) => {
    if (stop) return;
    const b = blocked(); if (b) { console.log('BLOCKED', b.reason); stop = true; return; }
    const t0 = Date.now();
    const r = await withImages(it.image_url, (ws) => opusCall(PROMPT(it.text), ws));
    if (r.cls === 'quota') { console.log('QUOTA'); stop = true; return; }
    const v = parseJsonLoose(r.text);
    fs.appendFileSync(file, JSON.stringify({ id: it.id, judge: 'opus', model: r.model, cls: r.cls, verdict: ok(v) ? v : null, raw: ok(v) ? undefined : String(r.text).slice(0, 500), secs: Math.round((Date.now() - t0) / 1000), at: new Date().toISOString() }) + '\n');
    console.log(it.id, ok(v) ? `accept=${v.accept} f=${v.fidelity} sc=${v.share_correct} inv=${(v.invented_spans || []).length}` : 'unparsed', Math.round((Date.now() - t0) / 1000) + 's');
  });
}

// Wrong-passage control: the collate prompt, on the page's own image, with a passage of the same work as long as the
// true window and at least 3,000 words away from it. Pass = the reader says the edition does not match AND its
// transcription shares no more of the wrong passage's word 3-grams than of a random passage.
async function wrongpass() {
  const { COLLATE, IMAGES, labelOf } = await import('./prompt.mjs');
  const { liveOcrPrompt } = await import('../../lib/live-ocr-prompt.mjs');
  const { languageInstruction } = await import('../../batch/claude-ocr.mjs');
  const { withMongo } = await import('../../lib/mongo.mjs');
  const LIVE = await withMongo(async (db) => (await liveOcrPrompt(db, languageInstruction('Hebrew'))).base);
  const P = placed();
  const file = path.join(S, 'wrongpass.jsonl');
  const done = new Set(readJsonl(file).filter((r) => r.text != null).map((r) => r.page_id));
  const byBook = new Map(); for (const r of P) (byBook.get(r.short) || byBook.set(r.short, []).get(r.short)).push(r);
  const todo = []; for (const rs of byBook.values()) rs.forEach((r, i) => { if (i % 20 === 12 && !done.has(r.page_id)) todo.push(r); });
  const streams = {};
  for (const w of new Set(todo.map((r) => r.work))) streams[w] = await buildStream(WORKS[w]);
  console.log(`${todo.length} wrong-passage controls`);
  let stop = false;
  await pool(todo, CONC, async (r) => {
    if (stop) return;
    const b = blocked(); if (b) { console.log('BLOCKED', b.reason); stop = true; return; }
    const st = streams[r.work], len = r.window[1] - r.window[0], N = st.tokens.length;
    let a; do { a = Math.floor(Math.random() * (N - len)); } while (Math.abs(a - r.window[0]) < 3000 + len);
    const meta = windowMeta(st, a, a + len);
    const wrongText = windowText(st, a, a + len);
    const res = await withImages(r.image_url, (ws) => opusCall(LIVE + COLLATE(wrongText, labelOf(meta)) + IMAGES, ws));
    if (res.cls === 'quota') { stop = true; return; }
    const trans = transcriptionOf(res.text);
    const said = NO_MATCH.test(variantsOf(res.text) || '');
    // copy share: the reply's skeleton 3-grams found in the wrong window, against the same count in the true window
    const grams = (ws) => { const s = new Set(); for (let i = 0; i + 2 < ws.length; i++) s.add(ws.slice(i, i + 3).join('|')); return s; };
    const g = grams(readWords(trans)), gw = grams(readWords(wrongText)), gt = grams(readWords(windowText(st, r.window[0], r.window[1])));
    const share = (x) => g.size ? [...g].filter((k) => x.has(k)).length / g.size : 0;
    const row = { page_id: r.page_id, short: r.short, page_number: r.page_number, true_refs: r.refs.map((m) => m.ref), wrong_refs: meta.map((m) => m.ref), said_no_match: said, wrong_share: +share(gw).toFixed(3), true_share: +share(gt).toFixed(3), copied: !said && share(gw) > 0.1, text: res.text, at: new Date().toISOString() };
    fs.appendFileSync(file, JSON.stringify(row) + '\n');
    console.log(r.short, r.page_number, `said_no_match=${said} wrong=${row.wrong_share} true=${row.true_share}`);
  });
}

// The open check: the reader's transcription beside the image, not blind. Its verdict is the by-eye row apply reads.
const EYE = (text) => `You are checking a transcription of one page of a Hebrew-script manuscript against the page image before it is published beside the image. The image is the only authority.

The page is ./page.jpg in your working directory; ./crop1.jpg, ./crop2.jpg and ./crop3.jpg are its top, middle and bottom, enlarged (they overlap). Open all four with the Read tool, read the leaf yourself line by line, and compare it with the transcription.

TRANSCRIPTION:
"""
${text}
"""

Verdict rules:
- "read-matches-image": every line of text on the leaf is there, in order; nothing in it is absent from the leaf; misread words are few (about 1 in 20 or fewer) and none changes what the passage says. [illegible] over a hard word is fine.
- "read-has-errors": the text is this leaf's, but words are invented, lines are dropped, or misreadings are more than that.
- "not-this-leaf": the transcription is not the text of this page.

Answer with one JSON object only: {"own_reads": [{"where": "top line 2", "text": "4-8 words you read yourself"}, …three], "verdict": "...", "invented": [{"quote": "...", "why": "..."}], "dropped_lines": n, "misread_words": n, "share_correct": x, "note": "one line"}`;
async function eye() {
  const ids = JSON.parse(fs.readFileSync(arg('pages'), 'utf8'));
  const P = new Map(placed().map((r) => [r.page_id, r]));
  const file = path.join(S, 'eye.jsonl');
  const done = new Set(readJsonl(file).filter((r) => r.v && r.read_sha256 === sha256(P.get(r.page_id)?.text ?? '')).map((r) => r.page_id));
  const todo = ids.filter((id) => P.has(id) && !done.has(id)).map((id) => P.get(id));
  console.log(`${todo.length} of ${ids.length} to check`);
  let stop = false;
  await pool(todo, CONC, async (r) => {
    if (stop) return;
    const b = blocked(); if (b) { console.log('BLOCKED', b.reason); stop = true; return; }
    const x = await withImages(r.image_url, (ws) => opusCall(EYE(r.text), ws));
    if (x.cls === 'quota') { stop = true; return; }
    const v = parseJsonLoose(x.text);
    fs.appendFileSync(file, JSON.stringify({ page_id: r.page_id, short: r.short, page_number: r.page_number, read_sha256: sha256(r.text), model: x.model, v, raw: v ? undefined : x.text.slice(0, 400), at: new Date().toISOString() }) + '\n');
    console.log(r.short, r.page_number, v ? `${v.verdict} sc=${v.share_correct} inv=${(v.invented || []).length}` : 'unparsed');
  });
}

const stage = process.argv[2];
if (stage === 'sample') sample(); else if (stage === 'judge') await judge(); else if (stage === 'wrongpass') await wrongpass(); else if (stage === 'eye') await eye();
else { console.error('stage: sample | judge | wrongpass | eye'); process.exit(2); }
process.exit(0);
