#!/usr/bin/env node
/**
 * set-book-wikidata-ids.mjs — store the Wikidata EDITION item on books that share a scan or USTC record
 * with it (issue #1653; matching from #794/#880).
 *
 * PRIOR ART: scripts/enrichment/wikidata-books.mjs and wikidata-align.mjs match by title/author search and
 *   write authors/entities, not an edition id on a book; scripts/audit/catalogue-vs-wikidata.mjs reads the
 *   same match file but only reports disagreements. scripts/maintenance/fix-794-entity-wikidata-ids.mjs is
 *   the template (sweep_log, re-verify, dry run first). `books.wikidata_id` is already a registered field
 *   (scripts/lib/books-known-fields.json), used until now only by artwork records.
 *
 * WHY: src/lib/jsonld.ts renders `wikidata_id` as `sameAs` on the book's JSON-LD, and the book page shows a
 * Wikidata link. Wikidata already links to us (P953) on 57 items; this is the link back.
 *
 * INPUT: the wd-match.mjs output ([{book:{id,ia,ustc}, via:[], items:[{q,...}]}], /root/jobs/wd-match/
 * wd-matches.json on the main box). A book is a candidate only when:
 *   - it matched exactly ONE item, and no other book in the file matched that same item (a shared item is a
 *     multi-volume set or a duplicate scan; one item cannot be `sameAs` two of our books);
 *   - re-fetched LIVE now (wbgetentities): the item exists (a redirect is followed to its target), is an
 *     edition (P31 in EDITION_TYPES), is not a multi-volume work, and still carries our book's IA id (P724)
 *     or USTC id (P11242) — the identity evidence, read today, not from the November file;
 *   - our book is live (visible, pages_count > 0), still has that IA/USTC id, and has no wikidata_id yet.
 * A work item ("literary work", "written work") is NOT an edition: `sameAs` it would claim our 1591 scan
 * is the work itself. Those are skipped and counted.
 *
 * WRITE: $set wikidata_id + field_provenance.wikidata_id (via provenanceUpdate) in one updateOne, filtered on
 * wikidata_id not existing, so a concurrent writer wins. One sweep_log row per write. Undo: --restore --apply
 * removes only ids this sweep set and whose value is unchanged.
 *
 * Usage (run where MONGODB_URI is set; Wikidata reads are ~6 requests):
 *   node --env-file=.env.production.local scripts/maintenance/set-book-wikidata-ids.mjs --matches wd-matches.json
 *   ... --apply
 *   ... --restore [--apply]
 */
import { MongoClient } from 'mongodb';
import fs from 'node:fs';
import { recordSweepActions } from '../lib/sweep-log.mjs';
import { provenanceUpdate } from '../lib/field-provenance.mjs';

const SWEEP = 'set-book-wikidata-ids';
const args = process.argv.slice(2);
const arg = (n, d) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : d; };
const MATCHES = arg('--matches', '');
const APPLY = args.includes('--apply');
const RESTORE = args.includes('--restore');
const UA = 'SourceLibraryBot/1.0 (https://sourcelibrary.org; book edition links)';

// P31 values that make an item an EDITION (a published version we can hold a copy of).
const EDITION_TYPES = new Set([
  'Q3331189', // version, edition or translation
  'Q57933693', // book edition
]);
const NOT_AN_EDITION = new Set(['Q1238720']); // multi-volume work: one of our volumes is not the set

const mc = new MongoClient(process.env.MONGODB_URI); await mc.connect();
const db = mc.db('bookstore');
const books = db.collection('books');
const now = new Date();

if (RESTORE) {
  const docs = await books.find({ 'field_provenance.wikidata_id.script': SWEEP, wikidata_id: { $exists: true } },
    { projection: { id: 1, wikidata_id: 1, field_provenance: 1 } }).toArray();
  const mine = docs.filter((d) => d.field_provenance?.wikidata_id?.value === d.wikidata_id);
  console.log(`${mine.length} books carry an id this sweep set (of ${docs.length} stamped)`);
  if (APPLY) {
    let n = 0; const log = [];
    for (const d of mine) {
      const r = await books.updateOne({ _id: d._id, wikidata_id: d.wikidata_id }, {
        $unset: { wikidata_id: '' },
        ...mergeProv(provenanceUpdate('wikidata_id', { source: 'restore', script: SWEEP, value: null, previous_value: d.wikidata_id, date: now })),
      });
      if (r.modifiedCount) { n++; log.push({ sweep: SWEEP, book_id: d.id || String(d._id), action: 'wikidata-id-removed', detail: { qid: d.wikidata_id } }); }
    }
    console.log(`removed ${n}; sweep_log rows ${await recordSweepActions(db, log)}`);
  } else console.log('DRY RUN — nothing written.');
  await mc.close(); process.exit(0);
}

function mergeProv(p) { return { $set: { ...p.$set, updated_at: now }, $push: p.$push }; }

if (!MATCHES) { console.error('--matches <wd-matches.json> required'); process.exit(1); }
const rows = JSON.parse(fs.readFileSync(MATCHES, 'utf8'));
const tally = {};
const skip = (why) => { tally[why] = (tally[why] || 0) + 1; };

const qCount = new Map();
for (const r of rows) for (const it of r.items) qCount.set(it.q, (qCount.get(it.q) || 0) + 1);
const pre = [];
for (const r of rows) {
  if (r.items.length !== 1) { skip('matched-several-items'); continue; }
  if (qCount.get(r.items[0].q) > 1) { skip('item-shared-by-several-books'); continue; }
  pre.push(r);
}

// Live Wikidata read, 50 ids a request.
const ent = new Map();
const qs = [...new Set(pre.map((r) => r.items[0].q))];
for (let i = 0; i < qs.length; i += 50) {
  const url = `https://www.wikidata.org/w/api.php?action=wbgetentities&format=json&props=claims&redirects=yes&maxlag=5&ids=${qs.slice(i, i + 50).join('|')}`;
  const res = await fetch(url, { headers: { 'User-Agent': UA } });
  if (!res.ok) { console.error(`wikidata ${res.status}; stopping before any write`); process.exit(1); }
  const j = await res.json();
  if (j.error) { console.error(`wikidata error ${j.error.code}; stopping before any write`); process.exit(1); }
  // With redirects=yes the entity comes back under its TARGET id; map the asked id to it.
  const redirectOf = new Map();
  for (const [k, e] of Object.entries(j.entities || {})) if (e.redirects) redirectOf.set(e.redirects.from, e.redirects.to);
  for (const asked of qs.slice(i, i + 50)) {
    const e = j.entities?.[redirectOf.get(asked) || asked];
    ent.set(asked, e && !('missing' in e) ? e : null);
  }
  await new Promise((r) => setTimeout(r, 1000));
}
const vals = (e, p) => (e?.claims?.[p] || []).map((c) => c.mainsnak?.datavalue?.value).filter((v) => v != null)
  .map((v) => (typeof v === 'object' && v.id ? v.id : String(v)));

const planned = [];
const p31Skipped = {};
for (const r of pre) {
  const asked = r.items[0].q;
  const e = ent.get(asked);
  if (!e) { skip('item-missing'); continue; }
  const p31 = vals(e, 'P31');
  if (p31.some((x) => NOT_AN_EDITION.has(x))) { skip('item-is-multi-volume-work'); continue; }
  if (!p31.some((x) => EDITION_TYPES.has(x))) { skip('item-is-not-an-edition'); for (const x of p31) p31Skipped[x] = (p31Skipped[x] || 0) + 1; continue; }
  const ia = vals(e, 'P724'), ustc = vals(e, 'P11242');
  const via = [];
  if (r.book.ia && ia.includes(r.book.ia)) via.push('P724');
  if (r.book.ustc && ustc.includes(String(r.book.ustc))) via.push('P11242');
  if (!via.length) { skip('item-no-longer-carries-our-id'); continue; }
  planned.push({ bookId: r.book.id, ia: r.book.ia, ustc: r.book.ustc, q: e.id, asked, via });
}

let written = 0; const log = []; const sample = [];
for (const p of planned) {
  // Books are looked up by `id` OR `_id` (16K books have a re-minted _id; book-deletion-and-identity.md).
  const b = await books.findOne({ $or: [{ id: p.bookId }, { _id: p.bookId }] },
    { projection: { id: 1, title: 1, visible: 1, pages_count: 1, wikidata_id: 1, ia_identifier: 1, ustc_id: 1 } });
  if (!b) { skip('book-not-found'); continue; }
  if (!(b.visible === true && b.pages_count > 0)) { skip('book-not-live'); continue; }
  if (b.wikidata_id) { skip(b.wikidata_id === p.q ? 'already-set' : 'book-has-another-wikidata-id'); continue; }
  const stillOurs = (p.via.includes('P724') && b.ia_identifier === p.ia) || (p.via.includes('P11242') && String(b.ustc_id) === String(p.ustc));
  if (!stillOurs) { skip('book-id-changed-since-match'); continue; }
  tally.write = (tally.write || 0) + 1;
  if (sample.length < 12) sample.push(`  ${b.id} "${String(b.title).slice(0, 60)}" -> ${p.q} via ${p.via.join('+')}${p.q !== p.asked ? ` (redirect from ${p.asked})` : ''}`);
  if (!APPLY) continue;
  const prov = provenanceUpdate('wikidata_id', {
    source: 'wikidata', method: 'shared-identifier', evidence: p.via.map((x) => (x === 'P724' ? `P724=${p.ia}` : `P11242=${p.ustc}`)),
    script: SWEEP, issue: 'v3#1653', value: p.q, previous_value: null, date: now,
  });
  const res = await books.updateOne({ _id: b._id, wikidata_id: { $exists: false } }, {
    $set: { wikidata_id: p.q, ...prov.$set, updated_at: now }, $push: prov.$push,
  });
  if (res.modifiedCount === 1) { written++; log.push({ sweep: SWEEP, book_id: b.id || String(b._id), action: 'wikidata-id-set', detail: { qid: p.q, via: p.via } }); }
}

console.log(`match rows ${rows.length}; outcome ${JSON.stringify(tally)}`);
console.log(`P31 of items skipped as not-an-edition: ${JSON.stringify(p31Skipped)}`);
console.log(sample.join('\n'));
if (APPLY) {
  const n = await recordSweepActions(db, log);
  const back = await books.countDocuments({ 'field_provenance.wikidata_id.script': SWEEP, wikidata_id: { $exists: true } });
  console.log(`wrote ${written}; sweep_log rows ${n}; read back: ${back} books carry an id from this sweep`);
} else console.log('DRY RUN — nothing written.');
await mc.close();
