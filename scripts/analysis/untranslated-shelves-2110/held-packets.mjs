// Second holdings pass for the #2110 queue. checkHoldings() (holdings.ts) answered `new` for 12 of 40 sampled queue
// works that we hold, mostly because a long WorldCat title (with its "das ist ..." subtitle) found nothing; the short
// title finds them. This writes judge packets: for each queue work, our books that match its author surname OR two of
// its title words (hidden included), plus the checkHoldings candidates from the full-title and short-title runs. A
// reader then decides whether we hold the work, and whether it is in scope. Read-only.
// PRIOR ART: src/lib/holdings-check.ts (the candidates fed in here); scripts/import/check-holdings.ts (one item).
// Usage: npx tsx --env-file=<main>/.env.production.local held-packets.mjs <JOB_SCRATCH> <outdir> [per_packet]
import fs from 'node:fs';
import { MongoClient } from 'mongodb';

const [D, OUT, PER] = process.argv.slice(2);
const per = Number(PER || 100);
const csvRows = (s) => { // minimal CSV parser (quoted fields)
  const rows = []; let row = [], f = '', q = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) { if (c === '"' && s[i + 1] === '"') { f += '"'; i++; } else if (c === '"') q = false; else f += c; }
    else if (c === '"') q = true; else if (c === ',') { row.push(f); f = ''; } else if (c === '\n') { row.push(f); rows.push(row); row = []; f = ''; } else f += c;
  }
  if (f || row.length) { row.push(f); rows.push(row); }
  const [h, ...rest] = rows; return rest.filter((r) => r.length === h.length).map((r) => Object.fromEntries(h.map((k, i) => [k, r[i]])));
};
const queue = csvRows(fs.readFileSync(`${D}/import-queue.csv`, 'utf8'));
const jl = (f) => fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
const free = new Map(jl(`${D}/queue-free.jsonl`).map((w) => [`${w.title.slice(0, 300)}|${w.creator}`, w]));
const h1 = new Map(jl(`${D}/queue-holdings.jsonl`).map((h) => [h.key, h]));
const h2 = new Map(jl(`${D}/v2/holdings-short.jsonl`).map((h) => [h.key, h]));
const short = new Map(jl(`${D}/v2/queue-short.jsonl`).map((h) => [h.key, h.title]));
const fold = (x) => String(x || '').normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/ſ/g, 's');
const c = new MongoClient(process.env.MONGODB_URI); await c.connect();
const db = c.db(process.env.MONGODB_DB || 'bookstore');
fs.mkdirSync(OUT, { recursive: true });
const blocks = [];
for (const r of queue) {
  const w = free.get(`${r.title}|${r.author}`);
  const toks = fold(r.author).split(/[\s,.()]+/).map((t) => t.replace(/[^A-Za-z]/g, '')).filter((t) => t.length > 3);
  const tw = fold(short.get(w.key) || r.title).split(/[^A-Za-z]+/).filter((t) => t.length > 5).slice(0, 2);
  const or = [];
  if (toks.length) or.push({ author: { $regex: toks[toks.length - 1].slice(0, 7), $options: 'i' } });
  if (tw.length === 2) or.push({ title: { $regex: tw.join('.{0,40}'), $options: 'i' } });
  const books = or.length ? await db.collection('books').find({ $or: or }, { projection: { id: 1, title: 1, author: 1, published: 1, language: 1 } }).limit(25).toArray() : [];
  const cands = new Map();
  for (const b of books) cands.set(b.id || String(b._id), `${String(b.title || '').slice(0, 110)} — ${b.author || '?'} (${b.published || '?'}, ${b.language || '?'})`);
  for (const h of [h1.get(w.key), h2.get(w.key)]) for (const x of h?.candidates || []) if (!cands.has(x.book_id)) cands.set(x.book_id, `${String(x.title || '').slice(0, 110)} — ${x.author || '?'} (${x.year || '?'}) [${x.reason}]`);
  const lines = [...cands.entries()].slice(0, 30).map(([id, t]) => `- ${id}: ${t}`);
  blocks.push(`### R${r.rank}\nWORK: ${r.title.slice(0, 260)}\nAUTHOR: ${r.author} | PRINTED: ${r.date} | LANGUAGE: ${r.language} | SUBJECT (WorldCat heading): ${r.subject}\n` +
    `HOLDINGS CHECK: full title → ${h1.get(w.key)?.verdict}; short title → ${h2.get(w.key)?.verdict}\nOUR BOOKS (author or title match):\n${lines.join('\n') || '- none'}\n`);
}
await c.close();
for (let i = 0; i * per < blocks.length; i++) fs.writeFileSync(`${OUT}/h${String(i).padStart(2, '0')}.txt`, blocks.slice(i * per, (i + 1) * per).join('\n'));
console.log(blocks.length, 'works in', Math.ceil(blocks.length / per), 'packets');
