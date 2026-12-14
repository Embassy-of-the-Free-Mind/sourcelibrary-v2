/**
 * Do we hold these works? Batch wrapper over checkHoldings() (src/lib/holdings-check.ts) for #2110, hidden books
 * and the warehouse included. Read-only.
 * PRIOR ART: scripts/import/check-holdings.ts — the same check, one item per process; this keeps one Mongo
 * connection for a few thousand rows.
 * Usage: npx tsx --env-file=<main>/.env.production.local holdings.ts <in.jsonl {key,title,creator,date,url?}> <out.jsonl>
 */
import fs from 'node:fs';
import { MongoClient } from 'mongodb';
import { checkHoldings } from '../../../src/lib/holdings-check';

async function main() {
  const [inF, outF] = process.argv.slice(2);
  const rows = fs.readFileSync(inF, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const done = new Set(fs.existsSync(outF) ? fs.readFileSync(outF, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l).key) : []);
  const client = new MongoClient(process.env.MONGODB_URI!); await client.connect();
  const db = client.db(process.env.MONGODB_DB || 'bookstore');
  let n = 0;
  try {
    for (const r of rows) {
      if (done.has(r.key)) continue;
      const year = parseInt(String(r.date || '').match(/1[4-8]\d\d/)?.[0] || '', 10) || null;
      const out: Record<string, unknown> = { key: r.key };
      try {
        const res = await checkHoldings(db, { title: r.title, author: r.creator || null, year, url: r.url || null });
        out.verdict = res.verdict;
        out.candidates = res.candidates.slice(0, 3).map((c) => ({ book_id: c.book_id, reason: c.reason, title: c.title?.slice(0, 120), author: c.author, year: c.year, hidden: c.hidden }));
      } catch (e) { out.verdict = 'error'; out.error = String(e).slice(0, 200); }
      fs.appendFileSync(outF, JSON.stringify(out) + '\n');
      if (++n % 50 === 0) console.log(n);
    }
  } finally { await client.close(); }
  console.log('done', n);
}
main();
