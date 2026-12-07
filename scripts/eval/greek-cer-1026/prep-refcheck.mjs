#!/usr/bin/env node
// PRIOR ART: scripts/eval/reference-check-1126/prep-tcp.mjs (the page file the #1126 check plans from: words as
// [fold, raw], the reference span, each scored arm) — same shape, for the #1026 Greek spans; the Greek fold is
// build-greek-corpus.mjs foldGreekWord (restated in lib.mjs's sense: base letters, lower case, final sigma).
/**
 * prep-refcheck.mjs — the #1126 page file for the Greek CER source (greek-cer-1026).
 *
 *   node --env-file=.env.production.local scripts/eval/greek-cer-1026/prep-refcheck.mjs --arms=A[,B] --spans=S[,T]
 *        --scores=scores.json --out=DIR/pages-greek-cer-1026.json [--per-cell=15]
 *
 * Pages: scored pages with >= 2 arms, drawn per score cell by seed (sha256 "1126:greek-cer-1026:" + page id), up to
 * --per-cell a cell (the check's budget: one Opus call a page). Each route that has a CER row on the page is an arm.
 */
import fs from 'fs';
import { createHash } from 'crypto';
import { MongoClient } from 'mongodb';
import { getPageSource } from '../../lib/page-image-url.mjs';
import { stripTags } from './lib.mjs';

const arg = (n, d) => { const a = process.argv.find((x) => x.startsWith(`--${n}=`)); return a ? a.slice(n.length + 3) : d; };
const load = (fs_) => fs_.split(',').flatMap((f) => fs.readFileSync(f, 'utf8').trim().split('\n').map(JSON.parse));
const fold = (w) => w.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/ς/g, 'σ').replace(/[^\p{Script=Greek}]/gu, '');
const toks = (t) => (String(t).normalize('NFC').replace(/(\p{L})-\s*\n\s*/gu, '$1').match(/[\p{L}\p{M}]+/gu) || []).map((w) => [fold(w), w]).filter((x) => x[0]);
const arms = new Map(load(arg('arms')).map((r) => [r.page_id, r])), spans = new Map(load(arg('spans')).map((r) => [r.page_id, r]));
const rows = JSON.parse(fs.readFileSync(arg('scores'), 'utf8')), PER = Number(arg('per-cell', 15));
const by = new Map(); for (const r of rows) { if (!by.has(r.page_id)) by.set(r.page_id, []); by.get(r.page_id).push(r); }
const h = (s) => createHash('sha256').update(s).digest('hex');
const cells = {};
for (const [pid, rs] of by) if (rs.length >= 2) (cells[rs[0].cell] ??= []).push(pid);
const want = Object.entries(cells).flatMap(([cell, ids]) => ids.sort((a, b) => h(`1126:greek-cer-1026:${a}`).localeCompare(h(`1126:greek-cer-1026:${b}`))).slice(0, PER).map((id) => [cell, id]));
const c = new MongoClient(process.env.MONGODB_URI); await c.connect();
const P = c.db('bookstore').collection('pages');
const out = [];
for (const [cell, pid] of want) {
  const s = spans.get(pid), a = arms.get(pid);
  const p = await P.findOne({ id: pid }, { projection: { cropped_photo: 1, split_from_spread: 1, enhanced_photo: 1, archived_photo: 1, photo: 1, photo_original: 1 } });
  out.push({ source: 'greek-cer-1026', page_id: pid, book_id: s.book_id, score_cell: cell, frame: s.frame, image_url: p ? getPageSource(p) : null, leaf: null, script: 'greek', lang: 'Greek',
    ref: toks(s.span), ref_id: `${s.work} (${s.source ?? ''}) ${s.url ?? ''}`.trim(),
    arms: Object.fromEntries(by.get(pid).map((r) => [r.route, toks(stripTags(a.arms[r.route]))])) });
}
await c.close();
fs.writeFileSync(arg('out'), JSON.stringify(out));
console.log(`${out.length} pages`, Object.fromEntries(Object.entries(cells).map(([k, v]) => [k, Math.min(v.length, PER)])));
