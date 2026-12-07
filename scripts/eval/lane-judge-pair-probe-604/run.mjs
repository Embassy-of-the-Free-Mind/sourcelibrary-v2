#!/usr/bin/env node
// PRIOR ART: scripts/eval/paired-fifths-check.mjs — the pair call (batchPrompt, parseBatch, pairVerdicts), imported
// unchanged; its judgePair is not exported and draws its own pages, where this needs a NAMED page and its neighbour.
// scripts/eval/callshape-8478/run.mjs (#8478) validated the pair shape against planted errors; it never compared a
// pair verdict with the single-page route-judge verdict of the same text. scripts/eval/lane-judge-sampler.mjs holds
// those single verdicts (lane_judge_verdicts) and is read, not run. scripts/eval/INDEX.md and EXPERIMENTS.md: no
// single-vs-pair comparison on lane-judge pages.
/**
 * lane-judge pair probe (v3#604): does judging a written page WITH its facing neighbour keep the verdict the router
 * uses? The nightly lane judge reads one page a call (a retired shape); the proposal is the paired-fifths pair call.
 * The router table uses one accept / reject per page. This takes pages the lane judge already judged alone (random
 * stratum, text unchanged since), judges each again in ONE pair call with its neighbour, and compares the accept.
 *
 * Fixed before the first call:
 *   - n = 15 pages, one a book: 8 the single judge rejected, 7 it accepted, in the order of sha256('604|' + page_id).
 *   - the neighbour is the next page of the book (the previous one when there is no next with text and an image).
 *   - 15 Opus calls, `claude -p` on this box's subscription, behind the lane-judge pace guard. No writes to Mongo.
 *   - What it can show: gross disagreement only. The single judge's own repeat noise is not measured here, so a flip
 *     mixes the neighbour's effect with judge noise. Agreement on 13+ of 15 = no sign that pairing changes the
 *     verdict; 10 or fewer = the two are different instruments and a switch needs a real paired test first.
 *   - Also counted, with no bar: page-break defects the pair call names on these pages (the single call cannot).
 *
 *   node --env-file=/root/sourcelibrary/.env.production.local scripts/eval/lane-judge-pair-probe-604/run.mjs select
 *   node --env-file=… scripts/eval/lane-judge-pair-probe-604/run.mjs judge     (resumable; at most 15 calls in all)
 *   node scripts/eval/lane-judge-pair-probe-604/run.mjs report
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { withMongo } from '../../lib/mongo.mjs';
import { batchPrompt, parseBatch } from '../paired-fifths-check.mjs';
import { opusCall } from '../route-judge-6740/judge.mjs';
import { clean, PAGE_PROJECTION } from '../paired-fifths-8405/run.mjs';
import { imageUrl, paceCheck } from '../confidence-7866/lib.mjs';
import { verdictQuery } from '../lib/judge-rows.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SEL = path.join(HERE, 'selection.json'), RES = path.join(HERE, 'results.json');
const sha = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
export const N_REJECT = 8, N_ACCEPT = 7, MAX_CALLS = 15;

/** The pair's verdict on the page the lane judge had judged alone: its accept, and the material break defects on it. */
export function pairSide(v, side) {
  const byTag = Object.fromEntries((v.pages ?? []).map((p) => [p.page, p]));
  const page = (byTag.p01 && byTag.p02 ? [byTag.p01, byTag.p02] : v.pages)[side === 'A' ? 0 : 1];
  const breaks = (v.breaks?.[0]?.defects ?? []).filter((d) => d.material === true && d.page === side);
  return { accept: page.accept, fidelity: Number(page.fidelity), defects: (page.defects ?? []).filter((d) => d.layer !== 'english').length, break_defects: breaks.map((d) => d.kind) };
}

/** Agreement of the two accepts over the judged pages, and the flips by direction. */
export function summarize(rows) {
  const done = rows.filter((r) => r.pair);
  const agree = done.filter((r) => r.single.accept === r.pair.accept).length;
  return {
    n: done.length, agree,
    single_accept_pair_reject: done.filter((r) => r.single.accept && !r.pair.accept).length,
    single_reject_pair_accept: done.filter((r) => !r.single.accept && r.pair.accept).length,
    pages_with_break_defect: done.filter((r) => r.pair.break_defects.length).length,
    // A router that also counts a material break defect on the page as a reject:
    agree_if_break_rejects: done.filter((r) => r.single.accept === (r.pair.accept && !r.pair.break_defects.length)).length,
  };
}

async function select() {
  await withMongo(async (db) => {
    const rows = await db.collection('lane_judge_verdicts').find(verdictQuery({ kind: 'item', 'draw.stratum': 'random', task: { $ne: 'translation' }, 'verdict.accept': { $in: [true, false] } }),
      { projection: { page_id: 1, book_id: 1, page_number: 1, cell: 1, route: 1, lang: 1, text_hash: 1, judged_at: 1, 'verdict.accept': 1, 'verdict.fidelity': 1 } }).toArray();
    rows.sort((a, b) => sha(`604|${a.page_id}`).localeCompare(sha(`604|${b.page_id}`)));
    const picked = [], books = new Set(), want = { true: N_ACCEPT, false: N_REJECT };
    for (const r of rows) {
      if (!want[r.verdict.accept] || books.has(r.book_id)) continue;
      const pages = await db.collection('pages').find({ book_id: r.book_id, page_number: { $in: [r.page_number - 1, r.page_number, r.page_number + 1] } }, { projection: PAGE_PROJECTION }).toArray();
      const by = new Map(pages.map((p) => [p.page_number, p]));
      const me = by.get(r.page_number);
      // Only a page that still holds the text the single judge read (its hash is of the trimmed stored OCR).
      if (!me?.ocr?.data || sha(me.ocr.data.trim()).slice(0, 16) !== r.text_hash || !imageUrl(me)) continue;
      const ok = (p) => p && typeof p.ocr?.data === 'string' && clean(p.ocr.data).length >= 200 && imageUrl(p);
      const side = ok(by.get(r.page_number + 1)) ? 'A' : ok(by.get(r.page_number - 1)) ? 'B' : null;
      if (!side) continue;
      const other = by.get(side === 'A' ? r.page_number + 1 : r.page_number - 1);
      picked.push({ page_id: r.page_id, book_id: r.book_id, page_number: r.page_number, cell: r.cell, route: r.route, lang: r.lang, side, neighbour_page: other.page_number, neighbour_id: other.id,
        single: { accept: r.verdict.accept, fidelity: r.verdict.fidelity, judged_at: r.judged_at } });
      books.add(r.book_id); want[r.verdict.accept]--;
      if (!want.true && !want.false) break;
    }
    fs.writeFileSync(SEL, JSON.stringify({ selected_at: new Date().toISOString(), frame: rows.length, picked }, null, 1) + '\n');
    console.log(`selected ${picked.length} of ${rows.length} random-stratum verdicts: ${picked.filter((p) => p.single.accept).length} accepted, ${picked.filter((p) => !p.single.accept).length} rejected -> ${SEL}`);
  });
}

async function judge() {
  const sel = JSON.parse(fs.readFileSync(SEL, 'utf8'));
  const res = fs.existsSync(RES) ? JSON.parse(fs.readFileSync(RES, 'utf8')) : { calls: 0, rows: {} };
  const save = () => fs.writeFileSync(RES, JSON.stringify(res, null, 1) + '\n');
  const limits = await import('../../lib/model-limits.mjs');
  const state = {};
  await withMongo(async (db) => {
    for (const s of sel.picked) {
      if (res.rows[s.page_id]?.pair) continue;
      if (res.calls >= MAX_CALLS) { console.log(`call cap ${MAX_CALLS} reached`); break; }
      const why = await paceCheck(limits, state);
      if (why) { console.log(`stopped: pace: ${why}`); break; }
      const pages = await db.collection('pages').find({ id: { $in: [s.page_id, s.neighbour_id] } }, { projection: PAGE_PROJECTION }).toArray();
      const me = pages.find((p) => p.id === s.page_id), other = pages.find((p) => p.id === s.neighbour_id);
      const [a, b] = s.side === 'A' ? [me, other] : [other, me];
      const ws = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'ljpair-'));
      try {
        for (const [f, p] of [['p01.jpg', a], ['p02.jpg', b]]) {
          const r = await fetch(imageUrl(p), { signal: AbortSignal.timeout(60e3) });
          if (!r.ok) throw new Error(`image HTTP ${r.status}`);
          fs.writeFileSync(path.join(ws, f), Buffer.from(await r.arrayBuffer()));
        }
        const prompt = batchPrompt(s.lang, [a, b].map((p) => ({ page_number: p.page_number, ocr: clean(p.ocr?.data), tr: clean(p.translation?.data) })));
        res.calls++; save();
        const t0 = Date.now(), r = await opusCall(prompt, ws, 'opus');
        if (r.cls === 'quota') { console.log('stopped: quota reply'); break; }
        const v = parseBatch(r.text, 2);
        res.rows[s.page_id] = { ...s, model: r.model, secs: Math.round((Date.now() - t0) / 1000), ...(v ? { pair: pairSide(v, s.side), verdict: v } : { error: `no verdict (${r.cls ?? 'unparseable'})` }) };
        save();
        console.log(`${s.page_id} p${s.page_number} (${s.cell}/${s.route}): single accept=${s.single.accept}; pair ${v ? `accept=${res.rows[s.page_id].pair.accept} breaks=${res.rows[s.page_id].pair.break_defects.join(',') || 'none'}` : 'no verdict'}`);
      } catch (e) { res.rows[s.page_id] = { ...s, error: e.message }; save(); console.log(`${s.page_id}: ${e.message}`); } finally { fs.rmSync(ws, { recursive: true, force: true }); }
    }
  }, { noTimeout: true });
  console.log(`calls made in all: ${res.calls}`);
}

function report() {
  const res = JSON.parse(fs.readFileSync(RES, 'utf8'));
  const rows = Object.values(res.rows);
  console.log(JSON.stringify({ calls: res.calls, ...summarize(rows), failed: rows.filter((r) => !r.pair).length }, null, 1));
  for (const r of rows.filter((x) => x.pair)) console.log(`${r.cell}/${r.route} ${r.book_id}:${r.page_number} single ${r.single.accept ? 'accept' : 'reject'} f${r.single.fidelity} | pair ${r.pair.accept ? 'accept' : 'reject'} f${r.pair.fidelity}${r.pair.break_defects.length ? ` break: ${r.pair.break_defects.join(',')}` : ''}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const cmd = process.argv[2];
  if (cmd === 'select') await select(); else if (cmd === 'judge') await judge(); else if (cmd === 'report') report();
  else { console.error('usage: run.mjs select | judge | report'); process.exit(2); }
}
