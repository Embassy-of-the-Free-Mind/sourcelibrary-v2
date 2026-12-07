#!/usr/bin/env node
// PRIOR ART: scripts/eval/route-judge-6740/jcb-1600-8049/run.mjs (`draw`, `packet`: one unread page a book for a cell
// test) and scripts/eval/lane-judge-sampler.mjs (draws what a lane wrote, flagged pages always; its LANES do not
// include the euro-6871 and JCB lanes). Neither draws by the stamped change share. This writes a packet in judge.mjs's
// own format so `judge.mjs judge --out=DIR` runs it unchanged. Reads Mongo and the lane ledgers; writes files in DIR.
/** node --env-file=<env> euro-draw.mjs <DIR>      (PREREG-euro-edit-size.md) */
import { createRequire } from 'module';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { getPageSource } from '../../lib/page-image-url.mjs';
const require = createRequire(`${process.env.SL_ROOT || process.cwd()}/package.json`);
const { MongoClient } = require('mongodb');
const DIR = process.argv[2]; fs.mkdirSync(DIR, { recursive: true });
const SEED = 68711, BAR = 0.27, N = 30;
const LANES = [['euro-es19-6871', 'es-fr'], ['euro-fr19-6871', 'es-fr'], ['jcb-campaign-8049', 'jcb']];
const LANG = { es: 'Spanish', fr: 'French', la: 'Latin' };
const h = (s) => crypto.createHash('sha256').update(s).digest('hex');
const led = [];
for (const [lane, grp] of LANES) for (const l of fs.readFileSync(`/root/jobs/${lane}/armc-ledger.jsonl`, 'utf8').split('\n')) { if (!l) continue; const r = JSON.parse(l); if (r.outcome === 'written') led.push({ ...r, lane, grp }); }
const c = await MongoClient.connect(process.env.MONGODB_URI); const db = c.db('bookstore');
const P = new Map(); const ids = [...new Set(led.map((r) => r.page_id))];
for (let i = 0; i < ids.length; i += 1000) for await (const p of db.collection('pages').find({ id: { $in: ids.slice(i, i + 1000) } }, { projection: { id: 1, 'ocr.pipeline': 1, 'ocr.engine.input.draft.change_share': 1, 'ocr.edited_by': 1 } }).batchSize(1000)) P.set(p.id, p);
const elig = led.map((r) => ({ ...r, share: P.get(r.page_id)?.ocr?.engine?.input?.draft?.change_share ?? null, pipeline: P.get(r.page_id)?.ocr?.pipeline ?? null }))
  .filter((r) => r.share != null && /gpu-agy|pero-agy|jcb|first-read/.test(r.pipeline || '') && !P.get(r.page_id)?.ocr?.edited_by);
const frame = {};
for (const g of ['es-fr', 'jcb']) { const s = elig.filter((r) => r.grp === g); frame[g] = { written_with_share: s.length, books: new Set(s.map((r) => r.book_id)).size, flagged: s.filter((r) => r.share >= BAR).length, flag_rate: +(s.filter((r) => r.share >= BAR).length / s.length).toFixed(4), flagged_books: new Set(s.filter((r) => r.share >= BAR).map((r) => r.book_id)).size }; }
// one page a book: books in hash order (seeded), the book's page = the lowest hash among its eligible pages
const pick = (rows, n) => { const by = new Map(); for (const r of rows) (by.get(r.book_id) || by.set(r.book_id, []).get(r.book_id)).push(r);
  return [...by.keys()].sort((a, b) => h(`${SEED}:book:${a}`).localeCompare(h(`${SEED}:book:${b}`))).slice(0, n).map((b) => by.get(b).sort((x, y) => h(`${SEED}:page:${x.page_id}`).localeCompare(h(`${SEED}:page:${y.page_id}`)))[0]); };
const groups = { EF: pick(elig.filter((r) => r.grp === 'es-fr' && r.share >= BAR), N), JF: pick(elig.filter((r) => r.grp === 'jcb' && r.share >= BAR), N) };
const jfBooks = new Set(groups.JF.map((r) => r.book_id));
groups.JU = pick(elig.filter((r) => r.grp === 'jcb' && r.share < BAR && !jfBooks.has(r.book_id)), N);
if (groups.JU.length < N) groups.JU = groups.JU.concat(pick(elig.filter((r) => r.grp === 'jcb' && r.share < BAR && jfBooks.has(r.book_id)), N - groups.JU.length));
const drawn = Object.entries(groups).flatMap(([g, rs]) => rs.map((r) => ({ ...r, group: g })));
const docs = new Map((await db.collection('pages').find({ id: { $in: drawn.map((r) => r.page_id) } }).toArray()).map((p) => [p.id, p]));
const items = [], key = [], texts = {};
const add = (r, kind, text, extra = {}) => {
  const p = docs.get(r.page_id); const id = `j${h(`${SEED}:${kind}:${r.page_id}:${text}`).slice(0, 10)}`;
  items.push({ id, task: 'ocr', lang: LANG[r.lang] || 'French', image_url: getPageSource(p), text });
  key.push({ judged_as: id, kind, group: r.group, cell: r.group, route: 'gpu-draft>agy-flash-low', lane: r.lane, lang: r.lang, page_id: r.page_id, book_id: r.book_id, page_number: r.page_number, change_share: r.share, ...extra });
  texts[id] = text;
};
for (const r of drawn) { const t = docs.get(r.page_id)?.ocr?.data; if (t && t.trim()) add(r, 'item', t); }
// wrong-page controls: this page's image, the text of a page from another book (2 from JU, 2 from EF)
for (const g of ['JU', 'EF']) for (let i = 0; i < 2; i++) { const a = groups[g][i], b = groups[g][groups[g].length - 1 - i]; if (a && b && a.book_id !== b.book_id) add(a, 'wrong_page', docs.get(b.page_id).ocr.data, { other: b.page_id }); }
const order = items.map((it, i) => [h(`order:${it.id}`), i]).sort((a, b) => a[0].localeCompare(b[0])).map(([, i]) => i);
fs.writeFileSync(path.join(DIR, 'packet.json'), JSON.stringify({ items: order.map((i) => items[i]) }, null, 1));
fs.writeFileSync(path.join(DIR, 'key.json'), JSON.stringify(key, null, 1));
fs.writeFileSync(path.join(DIR, 'frame.json'), JSON.stringify({ seed: SEED, bar: BAR, drawn_at: new Date().toISOString(), frame, drawn: Object.fromEntries(Object.entries(groups).map(([g, v]) => [g, v.length])) }, null, 1));
console.log(JSON.stringify({ frame, items: items.length, groups: Object.fromEntries(Object.entries(groups).map(([g, v]) => [g, v.length])), pipelines: [...new Set(elig.map((r) => r.pipeline))], langs: Object.fromEntries(['EF', 'JF', 'JU'].map((g) => [g, groups[g].reduce((m, r) => { m[r.lang] = (m[r.lang] || 0) + 1; return m; }, {})])) }, null, 1));
await c.close();
