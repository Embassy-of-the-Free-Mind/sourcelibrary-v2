#!/usr/bin/env node
// PRIOR ART: scripts/eval/paired-fifths-check.mjs (the adopted book check, #8518: batchPrompt p5-656, parseBatch,
// pairVerdicts, and its #1381 production-pairs swap, which puts ONE page's challenger text in place of the served one
// and names no arm) — imported, not restated; its judgePair is not exported and swaps one page, so the call is rebuilt
// here from the same parts with a swap per page. scripts/audit/quality-sample-controls.mjs planControls (the planted
// carry-over and wrong-leaf controls) and callshape-8478 caught() score the controls. The #1381 pairs stratum judges
// one challenger page a book; this judges every drawn pair of a book in three arms, in one shuffled blind stream.
/**
 * judge (v3 #1514 Part A): the paired-fifths judge on flash-low's served text and on Gemini 4 Hydrogen Low's re-reads
 * of the same leaves, blind.
 *
 *   plan    node --env-file=… scripts/eval/hydrogen-pf-1514/judge.mjs plan --dir=DIR [--controls=16] [--repeats=10]
 *           DIR holds draw.json (draw.mjs) and the Hydrogen reads (ocr/<page>.txt from cli-ocr.mjs read, tr/<page>.txt
 *           from claude-translate.mjs read). Items, one Opus call each, a pair of facing pages:
 *             live     the served text of both pages (flash-low's, the book check as it runs every day);
 *             ocr      Hydrogen's transcription in place of the served one on each page whose served OCR is flash-low's;
 *                      the English pane stays the served one;
 *             tr       Hydrogen's English (translated from the same stored transcription) in place of the served one on
 *                      each page whose served English is flash-low's; the transcription pane stays the served one;
 *             control  a live pair with a carry-over or a wrong leaf planted (quality-sample-controls planControls);
 *             repeat   a live pair judged a second time (test-retest).
 *           Item ids are hashes; the prompt never names an arm; the order is shuffled with a fixed seed.
 *   judge   … judge.mjs judge --dir=DIR [--concurrency=4] [--max-calls=N]   Opus via claude -p, behind the lane-judge
 *           pace guard (ROUTE_JUDGE_WEEKLY_MAX, set to 60 for this run). Resumes from DIR/verdicts.jsonl.
 *   record  … judge.mjs record --dir=DIR [--apply]   live verdicts → book_checks rows (paired-fifths-check v3,
 *           recordPageVerdicts, frame.stratum engine-ab-1514); every judged page of both arms → lane_judge_verdicts test
 *           rows (test.evidence production-pairs, arm live / challenger, as #1381 writes them). Dry run without --apply.
 *
 * Writes no page text. The Hydrogen reads are kept by their readers in candidate-reads (keep-every-paid-read).
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { withMongo } from '../../lib/mongo.mjs';
import { mulberry32, seedOf, PAIRED_FIFTHS_VERSION } from '../../lib/paired-fifths.mjs';
import { contentHash } from '../../lib/write-provenance.mjs';
import { recordPageVerdicts } from '../../lib/book-checks.mjs';
import { armVerdict, pairRowInput, PAIRS_EVIDENCE } from '../../lib/production-pairs.mjs';
import { batchPrompt, parseBatch, pairVerdicts, readerOf, evidencePath, METHOD, PROMPT_VERSION, usesRubric } from '../paired-fifths-check.mjs';
import { imageFor, clean, plantCarry, PAGE_PROJECTION } from '../paired-fifths-8405/run.mjs';
import { imageUrl, paceCheck, sha } from '../confidence-7866/lib.mjs';
import { opusCall } from '../route-judge-6740/judge.mjs';
import { planControls } from '../../audit/quality-sample-controls.mjs';
import { caught } from '../callshape-8478/run.mjs';
import { testRow, COLLECTION as VERDICTS } from '../lib/judge-rows.mjs';
import { words } from '../route-judge-6740/defect-rate.mjs';

const arg = (n, d) => process.argv.find((a) => a.startsWith(`--${n}=`))?.split('=').slice(1).join('=') ?? d;
const DIR = path.resolve(arg('dir', '.'));
const J = (f) => JSON.parse(fs.readFileSync(path.join(DIR, f), 'utf8'));
const jsonl = (f) => (fs.existsSync(path.join(DIR, f)) ? fs.readFileSync(path.join(DIR, f), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
export const EXPERIMENT = 'hydrogen-1514';
export const STRATUM = 'engine-ab-1514';
export const RUN_ID = 'hydrogen-pf-1514-live';
const LIVE_ROUTE = 'agy-flash-low', CHALLENGER_ROUTE = 'agy-hydrogen-low';
const ARMS = ['live', 'ocr', 'tr'];

/** A Hydrogen read on disk, or null: the reader's .txt when its meta says the call worked. */
function hydrogenRead(sub, pageId) {
  const f = path.join(DIR, sub, `${pageId}.txt`), m = path.join(DIR, sub, `${pageId}.meta.json`);
  if (!fs.existsSync(f) || !fs.existsSync(m)) return null;
  const meta = JSON.parse(fs.readFileSync(m, 'utf8'));
  if ((meta.exit != null && meta.exit !== 0) || meta.error_class || meta.wrapper) return null;
  const t = fs.readFileSync(f, 'utf8');
  return t.trim() ? t : null;
}

/** Has the reader finished with this page (a meta file, worked or not)? */
const readDone = (sub, pageId) => fs.existsSync(path.join(DIR, sub, `${pageId}.meta.json`));

/**
 * Items are planned a book at a time, once both readers have finished all of its flash-low pages, and appended to
 * items.jsonl (a book's three arms are shuffled together into the stream, so no arm is judged later than its live
 * pair). --final adds the controls and repeats once every book is in.
 */
async function plan() {
  const d = J('draw.json');
  const prior = jsonl('items.jsonl');
  const have = new Set(prior.map((x) => x.book_id));
  const FINAL = process.argv.includes('--final');
  if (FINAL && prior.some((x) => x.arm === 'control')) { console.log('controls already planned'); return; }
  const items = [];
  const id = (s) => crypto.createHash('sha256').update(s).digest('hex').slice(0, 12);
  for (const b of d.books) {
    if (have.has(b.book_id)) continue;
    const ready = b.page_ids.every((pid) => (!b.flash[pid].ocr || readDone('ocr', pid)) && (!b.flash[pid].translation || readDone('tr', pid)));
    if (!ready) continue;
    for (const p of b.pairs) {
    const ids = { [p.first]: b.page_ids[b.pairs.indexOf(p) * 2], [p.second]: b.page_ids[b.pairs.indexOf(p) * 2 + 1] };
    const base = { book_id: b.book_id, cell: b.cell, lang: b.language ?? 'unknown', first: p.first, second: p.second, page_ids: [ids[p.first], ids[p.second]] };
    items.push({ ...base, arm: 'live', id: id(`live:${b.book_id}:${p.first}`), swaps: {} });
    for (const [arm, sub, field, flag] of [['ocr', 'ocr', 'ocr', 'ocr'], ['tr', 'tr', 'tr', 'translation']]) {
      const swaps = {};
      for (const n of [p.first, p.second]) {
        const pid = ids[n];
        if (!b.flash[pid]?.[flag]) continue;
        const t = hydrogenRead(sub, pid);
        if (t) swaps[n] = { [field]: t, page_id: pid };
      }
      if (Object.keys(swaps).length) items.push({ ...base, arm, id: id(`${arm}:${b.book_id}:${p.first}`), swaps });
    }
    }
  }
  if (FINAL) {
    // Planted controls on live pairs, and repeats of live pairs, over every book in the stream.
    const inStream = new Set([...prior, ...items].map((x) => x.book_id));
    const books = d.books.filter((b) => inStream.has(b.book_id)).map((b) => ({ book_id: b.book_id, lang: b.language, pairs: b.pairs }));
    const ctl = planControls(books, Number(arg('controls', 16)), EXPERIMENT, () => true);
    for (const c of ctl) items.push({ book_id: c.book_id, cell: d.books.find((b) => b.book_id === c.book_id).cell, lang: c.lang ?? 'unknown', first: c.first, second: c.second, arm: 'control', id: id(`control:${c.id}`), plant: c, swaps: {} });
    const live = [...prior, ...items].filter((x) => x.arm === 'live');
    const rr = mulberry32(seedOf(`repeat:${EXPERIMENT}`));
    for (let i = live.length - 1; i > 0; i--) { const j = Math.floor(rr() * (i + 1)); [live[i], live[j]] = [live[j], live[i]]; }
    for (const x of live.slice(0, Number(arg('repeats', 10)))) items.push({ ...x, arm: 'repeat', repeat_of: x.id, id: id(`repeat:${x.id}`) });
  }
  // One blind stream: this batch shuffled with a seed of its own, appended.
  const r = mulberry32(seedOf(`order:${EXPERIMENT}:${prior.length}`));
  for (let i = items.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [items[i], items[j]] = [items[j], items[i]]; }
  if (items.length) fs.appendFileSync(path.join(DIR, 'items.jsonl'), items.map((x) => JSON.stringify(x)).join('\n') + '\n');
  const n = (a) => items.filter((x) => x.arm === a).length;
  console.log(`books in the stream: ${new Set([...prior, ...items].map((x) => x.book_id)).size} of ${d.books.length}; this batch:`);
  console.log(`${items.length} items: live ${n('live')}, ocr ${n('ocr')} (${items.filter((x) => x.arm === 'ocr').reduce((a, x) => a + Object.keys(x.swaps).length, 0)} pages swapped), tr ${n('tr')} (${items.filter((x) => x.arm === 'tr').reduce((a, x) => a + Object.keys(x.swaps).length, 0)} pages swapped), control ${n('control')}, repeat ${n('repeat')}`);
}

/** The two pages as the judge sees them: served text, with the item's swaps or plant applied. */
async function pairTexts(db, it) {
  const page = (n) => db.collection('pages').findOne({ book_id: it.book_id, page_number: n }, { projection: PAGE_PROJECTION });
  const [a, b] = await Promise.all([page(it.first), page(it.second)]);
  if (!a || !b) return null;
  const t = [a, b].map((p) => {
    const s = it.swaps[p.page_number];
    return { page_number: p.page_number, ocr: clean(s?.ocr ?? p.ocr?.data), tr: clean(s?.tr ?? p.translation?.data) };
  });
  if (it.plant?.kind === 'carry_over') t[1].tr = plantCarry(a.translation?.data, b.translation?.data).planted;
  if (it.plant?.kind === 'wrong_leaf') {
    const dn = await db.collection('pages').findOne({ book_id: it.plant.donor_book, page_number: it.plant.donor_page }, { projection: PAGE_PROJECTION });
    if (!dn) return null;
    t[1].ocr = clean(dn.ocr?.data); t[1].tr = clean(dn.translation?.data);
  }
  return { a, b, t, hashes: [a, b].map((p) => `${contentHash(p.ocr?.data ?? '')}:${contentHash(p.translation?.data ?? '')}`) };
}

async function judge() {
  const items = jsonl('items.jsonl');
  const vf = path.join(DIR, 'verdicts.jsonl');
  const done = new Set(jsonl('verdicts.jsonl').filter((r) => r.verdict).map((r) => r.id));
  const todo = items.filter((x) => !done.has(x.id));
  const limits = await import('../../lib/model-limits.mjs');
  const state = {}, conc = Number(arg('concurrency', 4)), max = Number(arg('max-calls', Infinity));
  let calls = 0, stop = null;
  console.log(`${todo.length} of ${items.length} items to judge`);
  await withMongo(async (db) => {
    await Promise.all(Array.from({ length: conc }, async () => {
      while (!stop && todo.length) {
        if (calls >= max) { stop = `call cap ${max}`; break; }
        const why = await paceCheck(limits, state);
        if (why) { stop = `pace: ${why}`; break; }
        const it = todo.shift(); if (!it) break;
        calls++;
        const ws = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'h1514-'));
        try {
          const x = await pairTexts(db, it);
          if (!x) { fs.appendFileSync(vf, JSON.stringify({ id: it.id, verdict: null, error: 'page gone' }) + '\n'); continue; }
          fs.writeFileSync(path.join(ws, 'p01.jpg'), await imageFor(x.a.id, imageUrl(x.a)));
          fs.writeFileSync(path.join(ws, 'p02.jpg'), await imageFor(x.b.id, imageUrl(x.b)));
          const prompt = batchPrompt(it.lang, x.t);
          const t0 = Date.now(), r = await opusCall(prompt, ws, 'opus');
          if (r.cls === 'quota') { stop = 'quota'; todo.unshift(it); break; }
          const v = parseBatch(r.text, 2);
          fs.appendFileSync(vf, JSON.stringify({ id: it.id, verdict: v, cls: r.cls, model: r.model, usage: r.usage, prompt_sha: sha(prompt).slice(0, 16), hashes: x.hashes,
            words: x.t.map((p) => ({ ocr: words(p.ocr), tr: words(p.tr) })), secs: Math.round((Date.now() - t0) / 1000), at: new Date().toISOString(), ...(v ? {} : { raw: String(r.text).slice(0, 300) }) }) + '\n');
          process.stdout.write(v ? '.' : 'x');
        } catch (e) { fs.appendFileSync(vf, JSON.stringify({ id: it.id, verdict: null, error: e.message }) + '\n'); }
        finally { fs.rmSync(ws, { recursive: true, force: true }); }
      }
    }));
  }, { noTimeout: true });
  console.log(`\n${calls} calls${stop ? `; stopped: ${stop}` : ''}`);
  if (stop && stop !== `call cap ${max}`) process.exitCode = 3;
}

/** The newest verdict per item id. */
export function latestVerdicts(rows) { const m = new Map(); for (const r of rows) if (r.verdict) m.set(r.id, r); return m; }

async function record() {
  const APPLY = process.argv.includes('--apply');
  const items = jsonl('items.jsonl'), V = latestVerdicts(jsonl('verdicts.jsonl'));
  const d = J('draw.json');
  const evFile = path.join(DIR, 'verdicts.jsonl');
  const rep = { books: 0, rows: 0, already: 0, failed: [], tests: 0 };
  await withMongo(async (db) => {
    for (const b of d.books) {
      const live = items.filter((x) => x.book_id === b.book_id && x.arm === 'live');
      if (!live.length || live.some((x) => !V.get(x.id))) continue;
      const all = await db.collection('pages').find({ book_id: b.book_id }, { projection: PAGE_PROJECTION }).toArray();
      const byNum = new Map(all.map((p) => [p.page_number, p]));
      const textHash = (p) => `${contentHash(p.ocr?.data ?? '')}:${contentHash(p.translation?.data ?? '')}`;
      // book_checks: the served (flash-low) text, as the daily check writes it; a page rewritten since is left out.
      const verdicts = [];
      for (const it of live) {
        const c = V.get(it.id), a = byNum.get(it.first), bb = byNum.get(it.second);
        const [va, vb] = pairVerdicts(a, bb, c.verdict);
        if (c.hashes[0] === textHash(a)) verdicts.push(va);
        if (c.hashes[1] === textHash(bb)) verdicts.push(vb);
      }
      const out = await recordPageVerdicts(db, {
        method_id: METHOD.id, method_version: METHOD.version, run_id: RUN_ID, checked_at: new Date(),
        selection: 'random', stages: ['ocr', 'translation'],
        reader: readerOf(live.map((x) => V.get(x.id)), { attempts: live.length }),
        evidence_path: evidencePath(evFile), reader_warning: true,
        frame: { draw: PAIRED_FIFTHS_VERSION, pairs: live.length, call_shape: 'P5', prompt_version: PROMPT_VERSION, stratum: STRATUM, cell: b.cell, round: EXPERIMENT },
        note: `${verdicts.length} pages (two facing pages from each fifth of the book) and their ${live.length} page breaks, one reading per pair, transcription and English read against the page images. v3 #1514: judged in one blind stream beside Gemini 4 Hydrogen Low's re-reads of the same pages.`,
        verdicts,
      }, { apply: APPLY });
      rep.books++; rep.rows += out.inserted; rep.already += out.already; rep.failed.push(...out.failed);
      for (const c of out.containment?.contained ?? []) console.log(`  ${APPLY ? 'CONTAINED' : 'would contain'} ${c.book_id} pp.${c.pages.join(',')}`);
      // lane_judge_verdicts test rows: each swapped page, both arms, on the arm's own layer (#1381's shape).
      const rows = [];
      for (const arm of ['ocr', 'tr']) for (const it of items.filter((x) => x.book_id === b.book_id && x.arm === arm)) {
        const c = V.get(it.id), lv = V.get(live.find((x) => x.first === it.first)?.id);
        if (!c || !lv) continue;
        for (const [n, s] of Object.entries(it.swaps)) {
          const tag = Number(n) === it.first ? 'p01' : 'p02', fn = arm === 'ocr' ? 'ocr' : 'translation', page = byNum.get(Number(n));
          const entry = (v) => Object.fromEntries(v.pages.map((p) => [p.page, p]))[tag] ?? v.pages[tag === 'p01' ? 0 : 1];
          const L = armVerdict(entry(lv.verdict), fn), C = armVerdict(entry(c.verdict), fn);
          if (!L || !C || !page) continue;
          const stamp = { id: EXPERIMENT, cell: b.cell, live: LIVE_ROUTE, challenger: CHALLENGER_ROUTE, page_id: page.id };
          const judgeOf = (call) => ({ instrument: `paired-fifths-check@${METHOD.version}:${PROMPT_VERSION}`, model: call.model ?? null, prompt_sha: call.prompt_sha ?? null });
          const base = { book: { id: b.book_id, language: b.language }, page, fn, stamp, runId: 'hydrogen-pf-1514', record: `scripts/eval/experiments (v3 #1514)` };
          const liveText = fn === 'ocr' ? page.ocr?.data : page.translation?.data, chText = fn === 'ocr' ? s.ocr : s.tr;
          for (const [armName, verdict, text, call, model] of [['live', L, liveText, lv, 'gemini-3.8-flash-low'], ['challenger', C, chText, c, 'gemini-4-hydrogen-low']]) {
            const r = testRow(pairRowInput({ ...base, arm: armName, verdict, textHash: contentHash(text ?? ''), judge: judgeOf(call), judgedAt: new Date(call.at), model }));
            r.test.issue = 1514;
            rows.push({ ...r, experiment: { ...stamp, arm: armName }, words: words(text) });
          }
        }
      }
      rep.tests += rows.length;
      if (rows.length && APPLY) {
        try { await db.collection(VERDICTS).insertMany(rows, { ordered: false }); }
        catch (e) { if (!(e?.writeErrors ?? []).every((w) => w.code === 11000)) throw e; }
      }
    }
  }, { noTimeout: true });
  console.log(`${APPLY ? 'APPLY' : 'dry run'}: ${rep.books} books; book_checks ${rep.rows} written, ${rep.already} already; ${rep.tests} lane_judge_verdicts test rows (evidence ${PAIRS_EVIDENCE}); failed ${rep.failed.length}`);
  for (const f of rep.failed) console.log(`  FAILED ${JSON.stringify(f)}`);
}

// Run only as a script: pairwise.mjs imports latestVerdicts with its own subcommand in argv.
const cmd = process.argv[1] && path.resolve(process.argv[1]) === new URL(import.meta.url).pathname ? process.argv[2] : null;
if (cmd === 'plan') await plan();
else if (cmd === 'judge') await judge();
else if (cmd === 'record') await record();
else if (cmd) { console.error('usage: judge.mjs plan|judge|record --dir=DIR'); process.exit(2); }
export { caught, usesRubric };
