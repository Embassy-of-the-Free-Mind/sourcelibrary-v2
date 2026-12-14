/**
 * Known-item lookup against the Household Book test set (#2382).
 *
 * PRIOR ART: scripts/import/check-holdings.ts — asks "do we hold this edition or scan?"
 * before an import and has no test set; this scores `findKnownItem()` (src/lib/known-item.ts),
 * "which held book IS this work?", on hand-labelled works. scripts/articles/find-our-page.mjs
 * scores a quotation's page, not the work. Nothing in scripts/eval/INDEX.md scores a lookup by work.
 *
 * Read-only: runs the lookup in-process against Mongo and prints a table. The labels are in
 * testset.json beside this file (one reader, 2026-12-13); a top book that reader has not judged
 * is reported as UNJUDGED and never counted as a hit.
 *
 * Usage (repo root):
 *   npx tsx --env-file=.env.production.local scripts/eval/known-item-2382/run.ts            # all 78
 *   … run.ts --no-aka        # without the hand-written alternate titles
 *   … run.ts --only seneca   # rows whose key contains the string, with the full answer
 *   … run.ts --json out.json
 *
 * Exit 1 when the held set lands under 80% or a not-held row is answered with a book.
 */
import { MongoClient } from 'mongodb';
import fs from 'fs';
import path from 'path';
import { findKnownItem } from '../../../src/lib/known-item';

interface Row {
  key: string; set: 'held_with_text' | 'not_held'; author: string | null; work: string; also_known_as: string[];
  locator: string | null; quote: string | null; same_work?: string[]; not_the_work?: string[]; expect_verdict?: string; note?: string;
}

async function main() {
  const argv = process.argv.slice(2);
  const flag = (n: string) => argv.includes(n);
  const val = (n: string) => (argv.includes(n) ? argv[argv.indexOf(n) + 1] : null);
  const only = val('--only');
  const rows: Row[] = JSON.parse(fs.readFileSync(path.join(__dirname, 'testset.json'), 'utf8')).rows;
  const uri = process.env.MONGODB_URI;
  if (!uri) { console.error('MONGODB_URI is not set: run with --env-file=.env.production.local'); process.exit(3); }
  const client = new MongoClient(uri);
  await client.connect();
  const db = client.db(process.env.MONGODB_DB || 'bookstore');
  const out: unknown[] = [];
  const tally = { held: 0, hit: 0, miss: 0, unjudged: 0, neg: 0, negAsExpected: 0, negOfferedBook: 0, quotes: 0, quoteFound: 0 };
  try {
    for (const r of rows) {
      if (only && !r.key.includes(only)) continue;
      const res = await findKnownItem(db, {
        author: r.author ?? undefined, work: r.work, also_known_as: flag('--no-aka') ? [] : r.also_known_as,
        locator: r.locator ?? undefined, quote: r.quote ?? undefined,
      });
      const top = res.editions[0] ?? null;
      let mark: string;
      if (r.set === 'held_with_text') {
        tally.held++;
        if (top && r.same_work?.includes(top.book_id)) { tally.hit++; mark = 'SAME WORK'; }
        else if (!top || r.not_the_work?.includes(top.book_id)) { tally.miss++; mark = top ? 'WRONG BOOK' : 'NOTHING'; }
        else { tally.unjudged++; mark = 'UNJUDGED'; }
        if (r.quote && top) { tally.quotes++; if (res.passage?.verdict === 'found') tally.quoteFound++; }
      } else {
        tally.neg++;
        const asExpected = res.verdict === r.expect_verdict;
        if (asExpected) tally.negAsExpected++;
        // The failure the control exists for: a book handed over as a work the reader labelled not held.
        const offered = res.editions.length > 0 && r.expect_verdict !== 'held_with_text';
        if (offered) tally.negOfferedBook++;
        mark = offered ? 'OFFERED A BOOK' : asExpected ? 'as labelled' : `expected ${r.expect_verdict}`;
      }
      console.log(`${r.set.padEnd(14)} ${mark.padEnd(15)} ${res.verdict.padEnd(17)} ${(r.author ? r.author + ', ' : '') + r.work} → ${top ? `${top.title.slice(0, 60)} [${top.book_id}]` : '—'}`);
      if (only) console.log(JSON.stringify(res, null, 2));
      out.push({ key: r.key, set: r.set, mark, verdict: res.verdict, top: top ? { book_id: top.book_id, title: top.title, text: top.text, starts_at: top.starts_at ?? null } : null, passage: res.passage, total_editions: res.total_editions });
    }
  } finally {
    await client.close();
  }
  const pct = (a: number, b: number) => (b ? `${((100 * a) / b).toFixed(1)}%` : 'n/a');
  console.log(`\nHeld with text: top book is the same work ${tally.hit}/${tally.held} (${pct(tally.hit, tally.held)}); wrong or nothing ${tally.miss}; unjudged ${tally.unjudged}.`);
  console.log(`Quoted line found on a page of the matched books (match >= 0.75): ${tally.quoteFound}/${tally.quotes}.`);
  console.log(`Not held (control): verdict as labelled ${tally.negAsExpected}/${tally.neg}; a book offered for a work not held: ${tally.negOfferedBook}.`);
  const json = val('--json');
  if (json) fs.writeFileSync(json, JSON.stringify({ tally, rows: out }, null, 1));
  if (!only && (tally.hit / Math.max(tally.held, 1) < 0.8 || tally.negOfferedBook > 0)) process.exitCode = 1;
}

main().catch((err) => { console.error(err); process.exit(3); });
