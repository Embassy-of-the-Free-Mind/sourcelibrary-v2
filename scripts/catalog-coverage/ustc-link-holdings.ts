/**
 * Step 5 of the USTC scan-link pilot (#1779): do we already hold the object or
 * the edition an open USTC link points at? Read-only.
 *
 * PRIOR ART: scripts/import/check-holdings.ts — the same check for ONE input on
 * the command line; this runs src/lib/holdings-check.ts `checkHoldings()` over the
 * links file written by ustc-link-sort.mjs, with the USTC record's title, author
 * and year beside each link. No second matcher.
 *
 * Usage:
 *   npx tsx --env-file=.env.production.local scripts/catalog-coverage/ustc-link-holdings.ts --out=DIR
 * Reads DIR/links.jsonl and DIR/editions.jsonl; writes `holdings` on each open link row.
 */
import fs from 'node:fs';
import path from 'node:path';
import { MongoClient } from 'mongodb';
import { checkHoldings } from '../../src/lib/holdings-check';

const OUT = process.argv.find(a => a.startsWith('--out='))?.slice(6);
if (!OUT) { console.error('--out=DIR is required'); process.exit(2); }

type Row = Record<string, any>;
const readJsonl = (f: string): Row[] => fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l));

async function main() {
  const linksFile = path.join(OUT!, 'links.jsonl');
  const links = readJsonl(linksFile);
  const eds = new Map(readJsonl(path.join(OUT!, 'editions.jsonl')).map(e => [String(e.sn), e]));
  const client = new MongoClient(process.env.MONGODB_URI!);
  await client.connect();
  const db = client.db('bookstore');
  // --only=importable: check just the links an importer can take (the daily import pass, #1868).
  const onlyArg = process.argv.find(a => a.startsWith('--only='))?.slice(7);
  const only = onlyArg ? onlyArg.split(',') : ['importable', 'blocked', 'adapter'];
  // --recheck-new: ask again for links whose last answer was `new` (the daily pass, #1868): a work another
  // importer took since (e.g. the #1873 adapters, in another library's scan) must not be imported twice.
  const recheckNew = process.argv.includes('--recheck-new');
  let n = 0;
  for (const l of links) {
    if (!only.includes(l.class) || (l.holdings && !(recheckNew && l.holdings.verdict === 'new'))) continue;
    const e = eds.get(String(l.sn)) || {};
    const year = parseInt(String(e.year ?? ''), 10) || null;
    try {
      const r = await checkHoldings(db, { url: l.manifest_url || l.final_url || l.url, title: e.title || null, author: e.author || null, year });
      const top = r.candidates[0];
      l.holdings = {
        verdict: r.verdict,
        ...(top ? { book_id: top.book_id, reason: top.reason, title: String(top.title ?? "").slice(0, 160), author: top.author, year: top.year, hidden: top.hidden, provider: top.provider } : {}),
      };
    } catch (err) {
      l.holdings = { verdict: 'error', error: String((err as Error)?.message || err).slice(0, 160) };
    }
    if (++n % 25 === 0) { fs.writeFileSync(linksFile, links.map(x => JSON.stringify(x)).join('\n') + '\n'); console.log(`${new Date().toISOString()} ${n}`); }
  }
  fs.writeFileSync(linksFile, links.map(x => JSON.stringify(x)).join('\n') + '\n');
  await client.close();
  const t: Record<string, number> = {};
  for (const l of links) if (l.holdings) { const k = `${l.class}\t${l.holdings.verdict}`; t[k] = (t[k] || 0) + 1; }
  for (const [k, v] of Object.entries(t).sort()) console.log(`${v}\t${k}`);
}

main().catch(e => { console.error(e); process.exit(1); });
