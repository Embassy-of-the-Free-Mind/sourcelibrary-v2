#!/usr/bin/env node
// PRIOR ART: scripts/eval/paddle-correct-6561/ coverage.json (the dice distribution of the OLD Paddle lane, 200 books).
// This is the same count for the zh-shi-ji-8053 lane: a seeded random sample of the pages it applied. Read-only.
/** node --env-file=<env> siku-dice-dist.mjs <lane dir> <out.json> [n=4000] */
import { createRequire } from 'module';
import fs from 'fs';
const require = createRequire(`${process.env.SL_ROOT || process.cwd()}/package.json`);
const { MongoClient } = require('mongodb');
const [, , LANE, OUT, N = '4000'] = process.argv;
const all = fs.readFileSync(`${LANE}/applied.jsonl`, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
let s = 8053; const rnd = () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
for (let i = all.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [all[i], all[j]] = [all[j], all[i]]; }
const pick = all.slice(0, +N);
const c = await MongoClient.connect(process.env.MONGODB_URI);
const docs = await c.db('bookstore').collection('pages').find({ id: { $in: pick.map((p) => p.pid) } }, { projection: { id: 1, 'ocr.qa_screen.status': 1, 'ocr.qa_screen.dice': 1, 'ocr.source': 1 } }).toArray();
const st = {}; const dice = [];
for (const d of docs) { const q = d.ocr?.qa_screen; const k = d.ocr?.source !== 'paddle' ? 'not paddle now' : q?.status ?? 'no screen'; st[k] = (st[k] || 0) + 1; if (k === 'screened' && q.dice != null) dice.push(q.dice); }
const n = docs.length; const share = (f) => Math.round(1000 * dice.filter(f).length / n) / 1000;
const out = { lane: LANE, applied_pages: all.length, sampled: n, han_ge_40: pick.filter((p) => p.han >= 40).length, status: st,
  share_of_all_sampled: { 'dice < 0.60 (screen says another leaf or failed read)': share((d) => d < 0.6), 'dice 0.60-0.80': share((d) => d >= 0.6 && d < 0.8), 'dice 0.80-0.90': share((d) => d >= 0.8 && d < 0.9), 'dice 0.90-0.95': share((d) => d >= 0.9 && d < 0.95), 'dice >= 0.95': share((d) => d >= 0.95) } };
fs.writeFileSync(OUT, JSON.stringify(out, null, 1)); console.log(JSON.stringify(out, null, 1));
await c.close();
