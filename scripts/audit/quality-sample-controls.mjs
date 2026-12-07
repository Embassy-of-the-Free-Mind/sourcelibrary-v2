#!/usr/bin/env node
// PRIOR ART: scripts/eval/callshape-8478/run.mjs planted the controls the paired-fifths check was validated on
// (carry-over 10/10, wrong-leaf 10/10; its caught() scores them and is imported here), and
// scripts/eval/paired-fifths-8405/run.mjs plantCarry() makes the carry-over. Both are one-off studies over a frozen
// frame; neither runs inside a round. scripts/audit/book-run-plant-catch.mjs scores volunteers' plants, not the Opus
// check. Nothing re-ran the controls beside the standing rounds, so judge drift could not show (v3#550).
/**
 * quality-sample-controls: planted controls for one paired-fifths round (v3#550). After a round's uniform books are
 * judged, take --n of them (seeded by the round), and for each judge ONE pair again with a defect planted:
 *
 *   carry_over  the last sentence of page A's English put at the top of page B's English (plantCarry, #8405);
 *   wrong_leaf  page B's transcription and English replaced by a page of another book of the round, same language
 *               when there is one; the scans stay the real A and B.
 *
 * The call is the check's own: batchPrompt (prompt p5-8478, byte-identical), the same Opus call, parseBatch, behind
 * the lane-judge pace guard. A control is scored with the #8478 caught() rule. Its result goes to the round's record
 * (quality_sample_rounds.controls) and to <run>/controls.json, NEVER to book_checks: a planted page is not the book.
 *
 *   node --env-file=/root/sourcelibrary/.env.production.local scripts/audit/quality-sample-controls.mjs --run DIR \
 *        [--n 10] [--apply]
 *
 * Resumes from controls.json. Without --apply it judges and prints, and writes no record.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { mulberry32, seedOf } from '../lib/paired-fifths.mjs';
import { controlTally } from '../lib/quality-sample.mjs';
import { ROUNDS_COLLECTION } from './spare-paired-fifths.mjs';

const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i >= 0 ? process.argv[i + 1] : d; };
const APPLY = process.argv.includes('--apply');
const KINDS = ['carry_over', 'wrong_leaf'];

/**
 * Which books and pairs to plant in, pure: books = [{ book_id, lang, pairs }] (the round's judged uniform books, from
 * its evidence file). Balances the kinds; a carry-over needs English on both pages (hasEnglish(book_id, pair)).
 */
export function planControls(books, n, seedKey, hasEnglish = () => true) {
  const rnd = mulberry32(seedOf(`controls:${seedKey}`));
  const order = [...books].sort((a, b) => (a.book_id < b.book_id ? -1 : 1));
  for (let i = order.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [order[i], order[j]] = [order[j], order[i]]; }
  const out = [];
  for (const b of order) {
    if (out.length >= n || order.length < 2) break;
    const pair = b.pairs[Math.floor(rnd() * b.pairs.length)];
    if (!pair || pair.second == null) continue;
    // The kind with fewest planted so far that this pair can take (a carry-over needs English on both pages).
    const count = (k) => out.filter((x) => x.kind === k).length;
    const kind = [...KINDS].sort((x, y) => count(x) - count(y)).find((k) => k !== 'carry_over' || hasEnglish(b.book_id, pair));
    const plan = { id: `${kind}:${b.book_id}`, kind, book_id: b.book_id, lang: b.lang, first: pair.first, second: pair.second };
    if (kind === 'wrong_leaf') {
      const others = order.filter((d) => d.book_id !== b.book_id);
      const donor = others.find((d) => d.lang === b.lang) ?? others[Math.floor(rnd() * others.length)];
      const dp = donor.pairs[Math.floor(rnd() * donor.pairs.length)];
      Object.assign(plan, { donor_book: donor.book_id, donor_page: dp.first });
    }
    out.push(plan);
  }
  return out;
}

async function main() {
  const run = path.resolve(arg('run', ''));
  const n = Number(arg('n', 10));
  if (!arg('run') || !fs.existsSync(path.join(run, 'draw.json'))) { console.error('usage: quality-sample-controls.mjs --run DIR [--n 10] [--apply]'); process.exit(2); }
  const d = JSON.parse(fs.readFileSync(path.join(run, 'draw.json'), 'utf8'));
  const evFile = path.join(run, 'evidence', `${d.run_ids.uniform}.json`);
  if (!fs.existsSync(evFile)) { console.log(`controls ${d.name}: no uniform evidence yet; nothing to plant in`); return; }
  const ev = JSON.parse(fs.readFileSync(evFile, 'utf8'));
  const judged = Object.entries(ev.books ?? {}).filter(([, b]) => b.pairs?.length && b.pairs.every((p) => b.calls?.[`${p.first}/${p.second}`]))
    .map(([book_id, b]) => ({ book_id, lang: b.lang, pairs: b.pairs }));
  const outFile = path.join(run, 'controls.json');
  const state = fs.existsSync(outFile) ? JSON.parse(fs.readFileSync(outFile, 'utf8')) : { round: d.name, items: {} };
  const save = () => fs.writeFileSync(outFile, JSON.stringify(state, null, 1) + '\n');

  const { withMongo } = await import('../lib/mongo.mjs');
  const { imageUrl, paceCheck, sha } = await import('../eval/confidence-7866/lib.mjs');
  const { opusCall } = await import('../eval/route-judge-6740/judge.mjs');
  const { imageFor, clean, plantCarry, PAGE_PROJECTION } = await import('../eval/paired-fifths-8405/run.mjs');
  const { batchPrompt, parseBatch, PROMPT_VERSION, METHOD, usesRubric } = await import('../eval/paired-fifths-check.mjs');
  const { caught } = await import('../eval/callshape-8478/run.mjs');
  const limits = await import('../lib/model-limits.mjs');
  const pace = {};
  let stop = null;

  await withMongo(async (db) => {
    const page = (book_id, page_number) => db.collection('pages').findOne({ book_id, page_number }, { projection: PAGE_PROJECTION });
    const english = new Map();
    for (const b of judged) for (const p of b.pairs) {
      if (p.second == null) continue;
      const [a, c] = await Promise.all([page(b.book_id, p.first), page(b.book_id, p.second)]);
      english.set(`${b.book_id}:${p.first}`, Boolean(clean(a?.translation?.data) && clean(c?.translation?.data)));
    }
    const plans = planControls(judged, n, d.name, (id, p) => english.get(`${id}:${p.first}`));
    for (const pl of plans) {
      if (state.items[pl.id]?.caught != null) continue;
      const why = await paceCheck(limits, pace);
      if (why) { stop = `pace: ${why}`; break; }
      const [a, b] = await Promise.all([page(pl.book_id, pl.first), page(pl.book_id, pl.second)]);
      if (!a || !b) { state.items[pl.id] = { ...pl, caught: null, error: 'page gone' }; save(); continue; }
      const A = { page_number: a.page_number, ocr: clean(a.ocr?.data), tr: clean(a.translation?.data) };
      const B = { page_number: b.page_number, ocr: clean(b.ocr?.data), tr: clean(b.translation?.data) };
      const plant = { kind: pl.kind, page: 'p02', break: 'p01/p02' };
      if (pl.kind === 'carry_over') { const c = plantCarry(a.translation?.data, b.translation?.data); B.tr = c.planted; plant.quote = c.quote; }
      if (pl.kind === 'wrong_leaf') {
        const dn = await page(pl.donor_book, pl.donor_page);
        if (!dn) { state.items[pl.id] = { ...pl, caught: null, error: 'donor page gone' }; save(); continue; }
        B.ocr = clean(dn.ocr?.data); B.tr = clean(dn.translation?.data);
      }
      const ws = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'qsc-'));
      try {
        fs.writeFileSync(path.join(ws, 'p01.jpg'), await imageFor(a.id, imageUrl(a)));
        fs.writeFileSync(path.join(ws, 'p02.jpg'), await imageFor(b.id, imageUrl(b)));
        const prompt = batchPrompt(pl.lang ?? 'unknown', [A, B]);
        const r = await opusCall(prompt, ws, 'opus');
        if (r.cls === 'quota') { stop = 'quota'; break; }
        const v = parseBatch(r.text, 2);
        if (!v) { state.items[pl.id] = { ...pl, caught: null, error: `no verdict (${r.cls ?? 'unparseable'})` }; save(); continue; }
        const byTag = Object.fromEntries(v.pages.map((p, i) => [p.page ?? `p0${i + 1}`, p]));
        // v3 (#656): the plant counts as caught only as the check would count it, a sure critical.
        const hit = caught(plant, byTag, [{ break: 'p01/p02', verdict: v.breaks[0] }], { rubric: usesRubric(METHOD.version) });
        state.items[pl.id] = { ...pl, caught: hit, model: r.model, prompt_version: PROMPT_VERSION, prompt_sha: sha(prompt).slice(0, 16), judged_at: new Date().toISOString() };
        console.log(JSON.stringify({ control: pl.id, caught: hit }));
      } catch (e) { state.items[pl.id] = { ...pl, caught: null, error: e.message }; } finally { fs.rmSync(ws, { recursive: true, force: true }); }
      save();
    }
    save();
    const items = Object.values(state.items);
    const tally = controlTally(items);
    console.log(`controls ${d.name}: ${JSON.stringify(tally)}${stop ? `; stopped: ${stop}` : ''}`);
    if (APPLY && items.length) {
      await db.collection(ROUNDS_COLLECTION).updateOne({ _id: d.name }, {
        $set: { controls: { tally, items: items.map(({ id, kind, book_id, first, second, donor_book, donor_page, caught: c, error, model, prompt_version }) => ({ id, kind, book_id, first, second, donor_book, donor_page, caught: c, error, model, prompt_version })), updated_at: new Date() } },
        $setOnInsert: { method: d.method, created_at: new Date(d.created_at), run_ids: d.run_ids },
      }, { upsert: true });
      console.log(`round record ${d.name}: controls written`);
    }
  }, { noTimeout: true });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main().catch((e) => { console.error(e); process.exit(1); });
