#!/usr/bin/env node
/**
 * Standing audit: every Wikidata QID carried as `books.work_id` must name a WORK (#8325).
 *
 * PRIOR ART: scripts/audit/author-anchor-validity.mjs — the same check for author
 * anchors (scripts/lib/author-anchor-classes.mjs is a person-side denylist; it
 * cannot tell a work from an edition). The one-off scan this repeats is
 * scripts/eval/work-recall/qid-nonwork-scan-8293.jsonl (96 ids on 454 books).
 *
 * An edition, translation or manuscript item as a work_id makes a cluster that can
 * never join the work's other editions, and a person / disambiguation page as one is
 * a plain mis-link (Q200655 "Mercurio" carried 33 Mahabharata books). Read-only.
 *
 *   node --env-file=.env.production.local scripts/audit/work-id-qid-class.mjs [--out f.jsonl] [--strict]
 *
 * Kinds: `edition` (an edition/translation/manuscript class and no work class),
 * `not_a_work` (no work class at all, after one P279 hop), `no_p31`, `redirected`
 * — these FAIL with --strict. `mixed` (typed both work and edition) is reported, not
 * failed: on Wikidata it is usually the only item for a one-edition work.
 * Fix a failing id with scripts/maintenance/apply-reviewed-work-splits.mjs --issue 8325
 * (a dissolve onto the P629 work, the old id kept as an alias).
 *
 * --exposed (#1689): a work page publishes its QID as `sameAs` unless the id is listed in
 * src/lib/work-qid-withheld.json. With this flag the run exits 1 when a FAILING id is not on
 * that list, i.e. a work page is telling search engines it is the same thing as an edition item.
 * Rows on the list that are no longer needed (the id was re-keyed, or the item now passes) are
 * printed as `withheld_stale`; they hide a link but claim nothing false, so they do not fail.
 *
 * Exit: 0 ran, clean · 1 ran and found (--strict: any failing id; --exposed: a failing id not
 * withheld) · 2 could not run (no MONGODB_URI, Wikidata unreachable, an id with no answer).
 */
import { MongoClient } from 'mongodb';
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';

const WITHHELD_FILE = new URL('../../src/lib/work-qid-withheld.json', import.meta.url);
// kinds this audit can re-measure; a `wrong_item` row was put there by a reader and stays until re-keyed
const AUDIT_KINDS = new Set(['edition', 'not_a_work', 'no_p31', 'redirected', 'missing']);

/**
 * Which failing ids a work page still publishes, and which withheld rows are no longer needed.
 * rows: this run's flagged ids ({ qid, kind }); withheld: the list's rows; carried: every QID in use.
 */
export function exposure(rows, withheld, carried) {
  const listed = new Set(withheld.map((w) => w.qid));
  const failing = new Map(rows.filter((r) => r.kind !== 'mixed').map((r) => [r.qid, r]));
  const inUse = new Set(carried);
  return {
    exposed: [...failing.values()].filter((r) => !listed.has(r.qid)),
    stale: withheld.filter((w) => !inUse.has(w.qid) || (AUDIT_KINDS.has(w.kind) && !failing.has(w.qid)))
      .map((w) => ({ qid: w.qid, label: w.label, why: inUse.has(w.qid) ? 'now passes the audit' : 'no book carries it' })),
  };
}

/** The kind of one carried QID, or null when it names a work. `e` is its wbgetentities answer. */
export function kindOf(e, isWork, isEdition) {
  const p31 = (e?.claims?.P31 || []).map((c) => c.mainsnak?.datavalue?.value?.id).filter(Boolean);
  if (e?.redirects) return 'redirected';
  if (e?.missing !== undefined) return 'missing';
  if (!p31.length) return 'no_p31';
  const work = p31.some(isWork), ed = p31.some(isEdition);
  return ed && !work ? 'edition' : ed ? 'mixed' : !work ? 'not_a_work' : null;
}

const UA = 'SourceLibrary-work-id-audit/1.0 (https://sourcelibrary.org; team@sourcelibrary.org)';
const argv = process.argv.slice(2);
const OUT = argv.includes('--out') ? argv[argv.indexOf('--out') + 1] : null;

// a physical or published manifestation, not the work
const EDITION = new Set(['Q3331189', 'Q1789489', 'Q57933693', 'Q216665', 'Q7553', 'Q21112633', 'Q1346592', 'Q87167', 'Q48498',
  'Q125309905', 'Q1238720', 'Q213924']);
// work classes; anything else gets one P279 hop before it is called not-a-work
const WORK = new Set(['Q7725634', 'Q47461344', 'Q13136', 'Q384515', 'Q17518870', 'Q7725310', 'Q386724', 'Q17537576', 'Q732577',
  'Q234460', 'Q49848', 'Q5185279', 'Q25379', 'Q1279564', 'Q12765855', 'Q2668072', 'Q1371849', 'Q179461', 'Q37484', 'Q7099402',
  'Q3026037', 'Q1416320', 'Q10870555', 'Q1675302', 'Q27560760', 'Q1244841', 'Q913554', 'Q2271441', 'Q1631107',
  // "book" and its kin: how Wikidata most often types a one-edition early modern work
  'Q571', 'Q7433672']);

const claimIds = (e, p) => (e?.claims?.[p] || []).map((c) => c.mainsnak?.datavalue?.value?.id).filter(Boolean);
async function entities(ids, props = 'labels|claims') {
  const out = {};
  for (let i = 0; i < ids.length; i += 50) {
    const r = await fetch('https://www.wikidata.org/w/api.php?' + new URLSearchParams({ action: 'wbgetentities', ids: ids.slice(i, i + 50).join('|'), props, languages: 'en', format: 'json' }),
      { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(60000) });
    if (!r.ok) throw new Error(`wbgetentities ${r.status}`);
    Object.assign(out, (await r.json()).entities);
    await new Promise((s) => setTimeout(s, 300));
  }
  return out;
}

async function main() {
if (!process.env.MONGODB_URI) throw new Error('MONGODB_URI not set');
const client = new MongoClient(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 20000 });
await client.connect();
const books = client.db(process.env.MONGODB_DB || 'bookstore').collection('books');
const carried = await books.aggregate([{ $match: { work_id: { $regex: /^Q\d+$/ } } },
  { $group: { _id: '$work_id', books: { $sum: 1 }, visible: { $sum: { $cond: [{ $eq: ['$visible', true] }, 1, 0] } } } }]).toArray();
await client.close();

if (!carried.length) throw new Error('no QID work_ids found: the query, not the corpus, is wrong');
const ents = await entities(carried.map((c) => c._id));
// an id Wikidata did not answer for would read as "no P31", a finding; it is a failed read
const unanswered = carried.filter((c) => !ents[c._id]);
if (unanswered.length) throw new Error(`Wikidata returned nothing for ${unanswered.length} ids (${unanswered.slice(0, 3).map((c) => c._id).join(', ')})`);
const classes = [...new Set(Object.values(ents).flatMap((e) => claimIds(e, 'P31')))];
const cls = await entities(classes); // labels for the report, P279 for the one hop
// an edition class is never a work, though it is a SUBCLASS of one (Q3331189 -> creative work)
const isWork = (q) => !EDITION.has(q) && (WORK.has(q) || claimIds(cls[q], 'P279').some((p) => WORK.has(p) && !EDITION.has(p)));
const label = (q) => cls[q]?.labels?.en?.value || q;

const rows = [];
for (const c of carried) {
  const e = ents[c._id];
  const p31 = claimIds(e, 'P31');
  const kind = kindOf(e, isWork, (q) => EDITION.has(q));
  if (kind) rows.push({ qid: c._id, kind, label: e.labels?.en?.value ?? null, p31: p31.map((q) => `${q} ${label(q)}`), edition_of: claimIds(e, 'P629'),
    redirect: e.redirects?.to ?? null, books: c.books, visible: c.visible });
}
rows.sort((a, b) => b.books - a.books);
const failing = rows.filter((r) => r.kind !== 'mixed');
const byKind = rows.reduce((m, r) => ({ ...m, [r.kind]: (m[r.kind] || 0) + 1 }), {});
const withheld = JSON.parse(fs.readFileSync(WITHHELD_FILE, 'utf8')).ids;
const { exposed, stale } = exposure(rows, withheld, carried.map((c) => c._id));
console.log(JSON.stringify({ qids_carried: carried.length, books_on_qids: carried.reduce((n, c) => n + c.books, 0), flagged: byKind,
  failing_ids: failing.length, failing_books: failing.reduce((n, r) => n + r.books, 0),
  withheld: withheld.length, exposed: exposed.length, exposed_visible_books: exposed.reduce((n, r) => n + r.visible, 0), withheld_stale: stale.length }, null, 1));
for (const r of exposed) console.log(`  EXPOSED    ${r.qid.padEnd(11)} ${String(r.visible).padStart(3)} visible books  ${r.label} (${r.kind}): add to src/lib/work-qid-withheld.json or re-key`);
for (const w of stale) console.log(`  stale row  ${w.qid.padEnd(11)} ${w.label}: ${w.why}; remove it from src/lib/work-qid-withheld.json`);
for (const r of failing.slice(0, 40)) console.log(`  ${r.kind.padEnd(10)} ${r.qid.padEnd(11)} ${String(r.books).padStart(3)} books  ${r.label} [${r.p31.join('; ')}]`);
if (OUT) { fs.writeFileSync(OUT, rows.map((r) => JSON.stringify(r)).join('\n') + '\n'); console.log(`-> ${OUT}`); }
if ((argv.includes('--strict') && failing.length) || (argv.includes('--exposed') && exposed.length)) process.exitCode = 1;
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  main().catch((e) => { console.error(`COULD NOT RUN: ${e.message}`); process.exit(2); });
}
