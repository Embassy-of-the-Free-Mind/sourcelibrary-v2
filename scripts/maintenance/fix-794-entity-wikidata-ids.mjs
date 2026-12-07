#!/usr/bin/env node
/**
 * fix-794-entity-wikidata-ids.mjs — CONTAIN wrong Wikidata ids on `entities` (issue #794 item 3).
 *
 * PRIOR ART: scripts/audit/entity-wikidata-validity.mjs (the detector this consumes);
 *   scripts/maintenance/ has no entity wikidata_id repair (checked: ls scripts/maintenance | grep -i wikidata).
 *
 * WHAT: reads the audit's JSONL, and for each row in a class whose precision was MEASURED by hand
 * at >= 90% (see the #794 comment; the class list is RULES below), moves the id out of the live
 * field `wikidata_id` into `wikidata_id_rejected` = { id, reasons, wd_label, wd_desc, at, script,
 * audit }. The live field is what src/lib/jsonld.ts renders as `sameAs`, so the entity stops telling
 * search engines it is the same thing as the wrong item. The value is NEVER deleted — restore with
 * --restore (moves it back, only for rows this script quarantined).
 *
 * WIKIPEDIA LINKS (--wikipedia): src/lib/jsonld.ts also renders `wikipedia_url` as `sameAs`, and
 * scripts/enrichment/wikidata-align.mjs re-derives a missing wikidata_id FROM wikipedia_url — so a
 * quarantined entity whose link names the same wrong thing would get the bad id back on the next
 * align run. The --wikipedia pass resolves each quarantined entity's wikipedia_url to its Wikidata
 * item (enwiki pageprops, 50 titles per call) and moves the link into wikidata_id_rejected.wikipedia_url
 * when it is a disambiguation page or resolves to the rejected id. Links that resolve to a DIFFERENT
 * item are kept (measured 2026-11-24: 217 disambiguation, 94 same-as-rejected, 4 other — the 4 read
 * right, e.g. "Ambition" → the Ambition article).
 *
 * WHAT IT DOES NOT TOUCH: wikidata_birth_date/death_date (3 rows), coordinates and portrait_url (0
 * rows) and `description` (our own text about the entity, read right on a 12-row sample).
 * The enrich-entities cron selects on `wikidata_id` existing, so a quarantined entity is no longer
 * re-enriched from the rejected id.
 *
 * Re-verifies each row against the live doc (same wikidata_id still there) before writing, so a
 * concurrent human edit wins. Idempotent. Each write bumps updated_at and is recorded as a row in
 * `sweep_log` (field-sprawl.md: a sweep records a ROW) — keyed by entity _id.
 *
 * Usage:
 *   node --env-file=.env.production.local scripts/maintenance/fix-794-entity-wikidata-ids.mjs \
 *     --rows /root/jobs/entity-wd/rows.jsonl            # dry run (default)
 *   ... --apply                                          # write
 *   ... --wikipedia [--apply]                            # second pass: wrong Wikipedia links
 *   ... --restore --apply                                # undo this sweep (ids and links)
 */
import { MongoClient, ObjectId } from 'mongodb';
import fs from 'node:fs';
import { recordSweepActions } from '../lib/sweep-log.mjs';

const SWEEP = 'fix-794-entity-wikidata-ids';
const args = process.argv.slice(2);
const arg = (n, d) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : d; };
const ROWS = arg('--rows', '');
const APPLY = args.includes('--apply');
const RESTORE = args.includes('--restore');
const WIKIPEDIA = args.includes('--wikipedia');
const AUDIT = arg('--audit-label', 'entity-wikidata-validity 2026-11-24');

// RULES: filled in from the measured precision (see #794). A row is quarantined if ANY rule matches.
// Measured by hand on 2026-11-24 (15 random rows each, item read against the entity; #794 comment):
//   - Wikidata item is a disambiguation page        15/15 wrong   (316 rows)
//   - concept whose id is a HUMAN and no name shares  15/15 wrong   (82 rows; e.g. Llull's concepts
//     "Dignities", "Rule D" all carrying Ramon Llull's own Q193660)
//   - item does not exist (deleted)                  4/4 wrong     (4 rows)
// NOT here, because measured below 90%: type mismatch alone (27%), name mismatch alone (73%),
// type+name together excluding the two rows above (73%). The entity's TYPE is often what is wrong
// there (Leibniz filed as a concept, Virgo as a place) while the id is right.
const RULES = [
  { name: 'wikidata-item-is-disambiguation-page', test: (r) => r.flags.some((f) => f.endsWith('_disambig')) },
  { name: 'concept-id-is-a-human-and-name-does-not-match', test: (r) => r.flags.includes('type_concept_is_human') && r.flags.includes('name') },
  { name: 'wikidata-item-missing', test: (r) => r.flags.includes('missing') },
];

function reasonsFor(row) {
  const out = [];
  for (const r of RULES) if (r.test(row)) out.push(r.name);
  return out;
}

const mc = new MongoClient(process.env.MONGODB_URI); await mc.connect();
const db = mc.db('bookstore');
const col = db.collection('entities');
const now = new Date();

if (RESTORE) {
  const docs = await col.find({ 'wikidata_id_rejected.script': SWEEP }, { projection: { name: 1, wikidata_id: 1, wikidata_id_rejected: 1 } }).toArray();
  console.log(`${docs.length} quarantined by ${SWEEP}`);
  let restored = 0;
  if (APPLY) {
    for (const d of docs) {
      if (d.wikidata_id) continue; // someone set a new id since; leave both
      const set = { wikidata_id: d.wikidata_id_rejected.id, updated_at: now };
      const filter = { _id: d._id, wikidata_id: { $exists: false } };
      if (d.wikidata_id_rejected.wikipedia_url) {
        set.wikipedia_url = d.wikidata_id_rejected.wikipedia_url;
        filter.wikipedia_url = { $exists: false }; // a link set since wins; leave both
      }
      const r = await col.updateOne(filter, { $set: set, $unset: { wikidata_id_rejected: '' } });
      restored += r.modifiedCount;
    }
    console.log(`restored ${restored}`);
  }
  await mc.close(); process.exit(0);
}

if (WIKIPEDIA) {
  const UA = 'SourceLibraryBot/1.0 (https://sourcelibrary.org; entity link audit)';
  const docs = await col.find({ 'wikidata_id_rejected.script': SWEEP, 'wikidata_id_rejected.wikipedia_url': { $exists: false },
    wikipedia_url: { $exists: true, $nin: [null, ''] } }, { projection: { name: 1, type: 1, wikipedia_url: 1, wikidata_id_rejected: 1 } }).toArray();
  const titleOf = (u) => { try { return decodeURIComponent(String(u).split('/wiki/')[1] || '').replace(/_/g, ' '); } catch { return ''; } };
  const resolved = new Map();
  const titles = [...new Set(docs.map((d) => titleOf(d.wikipedia_url)).filter(Boolean))];
  for (let i = 0; i < titles.length; i += 50) {
    const chunk = titles.slice(i, i + 50);
    const url = `https://en.wikipedia.org/w/api.php?action=query&format=json&redirects=1&prop=pageprops&ppprop=wikibase_item|disambiguation&titles=${encodeURIComponent(chunk.join('|'))}`;
    const res = await fetch(url, { headers: { 'User-Agent': UA } });
    if (!res.ok) { console.error(`enwiki ${res.status}; stopping before any write`); process.exit(1); }
    const j = await res.json();
    const norm = new Map((j.query?.normalized || []).map((n) => [n.from, n.to]));
    const red = new Map((j.query?.redirects || []).map((r) => [r.from, r.to]));
    const byTitle = new Map(Object.values(j.query?.pages || {}).map((p) => [p.title, p]));
    for (const t of chunk) {
      const p = byTitle.get(red.get(norm.get(t) || t) || norm.get(t) || t);
      resolved.set(t, { qid: p?.pageprops?.wikibase_item || null, disambig: !!p?.pageprops && 'disambiguation' in p.pageprops });
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  const tally = {}; let modified = 0; const log = [];
  for (const d of docs) {
    const r = resolved.get(titleOf(d.wikipedia_url)) || {};
    // An unresolvable link (no page, no item) is LEFT: absence of an answer is not evidence it is wrong.
    const cls = !r.qid ? 'url-unresolved' : r.disambig ? 'url-is-disambig' : r.qid === d.wikidata_id_rejected.id ? 'url-same-as-rejected' : 'url-other-item';
    tally[cls] = (tally[cls] || 0) + 1;
    if (!APPLY || (cls !== 'url-is-disambig' && cls !== 'url-same-as-rejected')) continue;
    const res = await col.updateOne({ _id: d._id, wikipedia_url: d.wikipedia_url, wikidata_id: { $exists: false } }, {
      $set: { 'wikidata_id_rejected.wikipedia_url': d.wikipedia_url, 'wikidata_id_rejected.wikipedia_reason': cls, 'wikidata_id_rejected.wikipedia_qid': r.qid, updated_at: now },
      $unset: { wikipedia_url: '' },
    });
    if (res.modifiedCount === 1) { modified++; log.push({ sweep: SWEEP, book_id: String(d._id), action: 'wikipedia-url-quarantined', detail: { entity: d.name, url: d.wikipedia_url, qid: r.qid, reason: cls } }); }
  }
  console.log(`quarantined entities with a live wikipedia_url: ${docs.length}; by class ${JSON.stringify(tally)}`);
  if (APPLY) {
    const n = await recordSweepActions(db, log);
    const back = await col.countDocuments({ 'wikidata_id_rejected.script': SWEEP, 'wikidata_id_rejected.wikipedia_url': { $exists: true }, wikipedia_url: { $exists: true } });
    console.log(`moved ${modified} links, sweep_log rows ${n}; read back: ${back} still carry a live wikipedia_url beside a quarantined one (expect 0)`);
  } else console.log('DRY RUN — nothing written.');
  await mc.close(); process.exit(0);
}

if (!ROWS) { console.error('--rows <audit jsonl> required'); process.exit(1); }
if (!RULES.length) { console.error('no rules configured'); process.exit(1); }
const rows = fs.readFileSync(ROWS, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
const picked = rows.map((r) => ({ r, why: reasonsFor(r) })).filter((x) => x.why.length);
const tally = {};
for (const { why } of picked) for (const w of why) tally[w] = (tally[w] || 0) + 1;
console.log(`audit rows ${rows.length}; matched ${picked.length}; by rule ${JSON.stringify(tally)}`);

let modified = 0, skipped = 0;
const log = [];
for (const { r, why } of picked) {
  const _id = ObjectId.isValid(r._id) ? new ObjectId(r._id) : r._id;
  if (!APPLY) continue;
  const res = await col.updateOne({ _id, wikidata_id: r.qid, wikidata_id_rejected: { $exists: false } }, {
    $set: {
      wikidata_id_rejected: { id: r.qid, reasons: why, wd_label: r.wd_label ?? null, wd_desc: r.wd_desc ?? null, at: now, script: SWEEP, audit: AUDIT },
      updated_at: now,
    },
    $unset: { wikidata_id: '' },
  });
  if (res.modifiedCount === 1) { modified++; log.push({ sweep: SWEEP, book_id: String(r._id), action: 'wikidata-id-quarantined', detail: { entity: r.name, qid: r.qid, reasons: why } }); }
  else skipped++;
}
if (APPLY) {
  const n = await recordSweepActions(db, log);
  console.log(`modified ${modified}, skipped ${skipped} (doc changed or already quarantined), sweep_log rows ${n}`);
  const live = await col.countDocuments({ 'wikidata_id_rejected.script': SWEEP });
  const stillRendered = await col.countDocuments({ 'wikidata_id_rejected.script': SWEEP, wikidata_id: { $exists: true } });
  console.log(`read back: ${live} quarantined docs; ${stillRendered} still carry a live wikidata_id (expect 0)`);
} else {
  console.log('DRY RUN — nothing written. Sample:');
  for (const { r, why } of picked.slice(0, 10)) console.log(`  ${r.type} "${r.name}" ${r.qid} (${r.wd_label}) <- ${why.join(',')}`);
}
await mc.close();
