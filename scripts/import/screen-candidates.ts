/**
 * Screen a harvest file against our holdings before a bulk import (#1348).
 *
 * PRIOR ART: src/lib/harvest-screen.ts does the work (rules there, not here);
 * scripts/import/check-holdings.ts is the one-item door to the same matcher.
 *
 * Every bulk list for scripts/import/iiif-direct-import.mjs goes through this first; the
 * importer refuses an entry without an `import` stamp. Read-only: writes three files and
 * nothing to the database.
 *
 *   <in>.import.json   stamped `import`: not held, or another edition of a held work
 *   <in>.review.json   stamped `review`: probably held, by metadata only; each names the match URL.
 *                      Import after a look with: iiif-direct-import.mjs --data=<in>.review.json --accept-review
 *   <in>.skip.json     stamped `skip`: held (same edition or same scan), or a repeat inside the file
 *
 * Usage (repo root):
 *   npx tsx --env-file=.env.production.local scripts/import/screen-candidates.ts --data=<harvest.json>
 *
 * Exit: 0 written, 1 bad input, 3 error.
 */
import fs from 'fs';
import { MongoClient } from 'mongodb';
import { screenEntries, type HarvestEntry } from '../../src/lib/harvest-screen';

function arg(name: string): string | null {
  const a = process.argv.slice(2).find((x) => x.startsWith(`--${name}=`));
  return a ? a.slice(name.length + 3) : null;
}

async function main() {
  const data = arg('data');
  if (!data || !fs.existsSync(data)) { console.error(`--data=<harvest.json> required and must exist (got: ${data})`); process.exit(1); }
  const entries = JSON.parse(fs.readFileSync(data, 'utf8')) as HarvestEntry[];
  if (!Array.isArray(entries)) { console.error('expected a JSON array of entries'); process.exit(1); }
  if (!process.env.MONGODB_URI) { console.error('MONGODB_URI is not set: run with --env-file=.env.production.local'); process.exit(3); }

  const client = new MongoClient(process.env.MONGODB_URI);
  await client.connect();
  try {
    const db = client.db(process.env.MONGODB_DB || 'bookstore');
    const res = await screenEntries(db, entries, {
      onProgress: (done, total) => { if (done % 50 === 0) console.error(`  screened ${done}/${total}`); },
    });
    const base = data.replace(/\.json$/, '');
    for (const k of ['import', 'review', 'skip'] as const) {
      fs.writeFileSync(`${base}.${k}.json`, JSON.stringify(res[k], null, 1));
    }
    console.log(`screened ${entries.length}: import ${res.import.length} | review ${res.review.length} | skip ${res.skip.length}`);
    for (const [k, n] of Object.entries(res.counts).sort()) console.log(`  ${k.padEnd(40)} ${n}`);
    console.log(`wrote ${base}.import.json, ${base}.review.json, ${base}.skip.json`);
  } finally {
    await client.close();
  }
}

main().catch((e) => { console.error(e); process.exit(3); });
