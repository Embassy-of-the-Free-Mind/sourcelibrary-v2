#!/usr/bin/env node
// PRIOR ART: scripts/maintenance/adopt-enrich-batch.mjs and leak-strip-5026.mjs take a --books-file but build none;
// scripts/lib/book-completeness.mjs (completenessOf) is the "what is missing" test this script reuses; nothing in
// scripts/maintenance or scripts/audit writes an id file for a lane with asserts on holds and containment.
/**
 * catalogue-held-ids-1729 — the id file for catalogue-agy-lane.mjs `--books-file` on held scans-only books (#1729).
 *
 * The lane's --books-file path has NO hold check and, for tier 2, filters only {id in ids, has summary}, so this file
 * is the only gate. A book is written when it is:
 *   live (visible, pages_count > 0, not artwork), held under scans-only-publish-7270 or -7176 (hold issue 7270/7176),
 *   completenessOf().core_missing non-empty and a subset of {catalogue, subjects}, has an English summary, has no
 *   ai_metadata.enriched_at, and is not contained: no page with `translation_withheld`, no book_checks row with a
 *   `fix`/`do_not_show` verdict or a `wrong_page: true`, and not named on an issue labelled `contained` (v3 or v2).
 * Then every id is RE-READ and asserted against the same rules; one failure throws and nothing is written.
 *
 * With --snapshot it also writes one sweep_log row per book (sweep `catalogue-held-1729`, action `pre-fill-snapshot`)
 * with the fields the lane can overwrite and the audit_log row does not record (subject_keywords, field_provenance
 * entries), for revert-catalogue-fill.mjs.
 *
 *   node --env-file=.env.production.local scripts/maintenance/catalogue-held-ids-1729.mjs --out ids.txt
 *        [--contained-ids-file f] [--snapshot] [--sample 40 --sample-out trial.txt]
 */
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { MongoClient } from 'mongodb';
import { completenessOf, COMPLETENESS_PROJECTION } from '../lib/book-completeness.mjs';
import { HAS_SUMMARY_FILTER, bookSummaryText } from '../lib/catalogue-classify.mjs';
import { recordSweepActions } from '../lib/sweep-log.mjs';

export const HOLD_REASONS = Object.freeze({ 'scans-only-publish-7270': 7270, 'scans-only-publish-7176': 7176 });
export const ALLOWED_MISSING = Object.freeze(['catalogue', 'subjects']);
export const SNAPSHOT_SWEEP = 'catalogue-held-1729';
export const SNAPSHOT_ACTION = 'pre-fill-snapshot';
export const SNAPSHOT_FIELDS = Object.freeze(['categories', 'description', 'display_title', 'subject_keywords']);
const BAD_VERDICTS = new Set(['fix', 'do_not_show']);
const PROJECTION = {
  ...COMPLETENESS_PROJECTION, id: 1, visible: 1, pages_count: 1, content_type: 1, language: 1, read_count: 1,
  'ai_metadata.enriched_at': 1, 'reading_summary.overview': 1, summary: 1,
  categories: 1, description: 1, display_title: 1, subject_keywords: 1, field_provenance: 1,
};

/** Why a book may not be in the file, or null. Pure: `contained` is the set of contained book ids. */
export function rejectReason(book, { withheld = new Set(), badChecks = new Set(), contained = new Set() } = {}) {
  if (!book) return 'not found';
  if (book.visible !== true) return 'not visible';
  if (!(book.pages_count > 0)) return 'no pages';
  if (book.content_type === 'artwork') return 'artwork';
  const hold = book.pipeline_auto?.hold;
  if (!hold || !(hold.reason in HOLD_REASONS)) return `hold reason ${hold?.reason ?? 'none'}`;
  if (Number(hold.issue) !== HOLD_REASONS[hold.reason]) return `hold issue ${hold.issue}`;
  if (book.ai_metadata?.enriched_at) return 'already catalogued';
  if (!bookSummaryText(book)) return 'no summary';
  const missing = completenessOf(book).core_missing;
  if (!missing.length || !missing.every((p) => ALLOWED_MISSING.includes(p))) return `core_missing ${missing.join(',') || 'none'}`;
  if (withheld.has(book.id)) return 'contained: withheld pages';
  if (badChecks.has(book.id)) return 'contained: book_checks fix/wrong_page';
  if (contained.has(book.id)) return 'contained: named on a contained issue';
  return null;
}

/** Book ids named on any issue labelled `contained` (v3 and v2). Throws on none. Exported for catalogue-agy-lane. */
export function containedIdsFromIssues() {
  const ids = new Set();
  for (const repo of ['Embassy-of-the-Free-Mind/sourcelibrary-v3', 'Embassy-of-the-Free-Mind/sourcelibrary-v2']) {
    const nums = execFileSync('gh', ['api', `repos/${repo}/issues?labels=contained&state=all&per_page=100`, '--paginate', '--jq', '.[].number'], { encoding: 'utf8', maxBuffer: 1 << 28 })
      .split(/\s+/).filter(Boolean);
    for (const n of nums) {
      const text = execFileSync('gh', ['api', `repos/${repo}/issues/${n}`, '--jq', '.body // ""'], { encoding: 'utf8', maxBuffer: 1 << 28 })
        + execFileSync('gh', ['api', `repos/${repo}/issues/${n}/comments`, '--paginate', '--jq', '.[].body'], { encoding: 'utf8', maxBuffer: 1 << 28 });
      for (const m of text.matchAll(/\b[0-9a-f]{24}\b/g)) ids.add(m[0]);
    }
  }
  if (ids.size === 0) throw new Error('no ids found on contained issues: refusing to treat that as "nothing contained"');
  return ids;
}

/** Of `ids`: books with withheld pages, and books with a fix/do_not_show/wrong_page check. Exported for the lane. */
export async function containmentSets(db, ids) {
  const withheld = new Set(await db.collection('pages').distinct('book_id', { book_id: { $in: ids }, translation_withheld: { $exists: true } }));
  const badChecks = new Set();
  for (const r of await db.collection('book_checks').find({ book_id: { $in: ids } }).toArray()) {
    if (BAD_VERDICTS.has(r.verdict) || JSON.stringify(r).includes('"wrong_page":true')) badChecks.add(r.book_id);
  }
  return { withheld, badChecks };
}

/** Spread a sample across both holds and across languages and read counts: round-robin over (hold, language) strata. */
export function spreadSample(books, n) {
  const strata = new Map();
  for (const b of [...books].sort((a, c) => (c.read_count || 0) - (a.read_count || 0))) {
    const k = `${b.pipeline_auto.hold.reason}|${b.language || '?'}`;
    if (!strata.has(k)) strata.set(k, []);
    strata.get(k).push(b);
  }
  const out = [];
  for (const reason of Object.keys(HOLD_REASONS)) {
    const lists = [...strata.entries()].filter(([k]) => k.startsWith(`${reason}|`)).map(([, v]) => v);
    // within a stratum alternate high and low read counts
    const queues = lists.map((l) => { const q = []; let i = 0, j = l.length - 1; while (i <= j) { q.push(l[i++]); if (i <= j) q.push(l[j--]); } return q; });
    const want = Math.floor(n / 2);
    let got = 0;
    while (got < want && queues.some((q) => q.length)) for (const q of queues) if (q.length && got < want) { out.push(q.shift()); got++; }
  }
  return out;
}

async function main(args) {
  const arg = (name, d = null) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : (args.find((a) => a.startsWith(`--${name}=`))?.split('=')[1] ?? d); };
  const out = arg('out');
  if (!out) throw new Error('--out <file> is required');
  const cf = arg('contained-ids-file');
  const contained = cf ? new Set(fs.readFileSync(cf, 'utf8').split(/\s+/).filter(Boolean)) : containedIdsFromIssues();

  const client = new MongoClient(process.env.MONGODB_URI);
  await client.connect();
  const db = client.db('bookstore');
  try {
    const base = {
      visible: true, pages_count: { $gt: 0 }, content_type: { $ne: 'artwork' },
      'pipeline_auto.hold.reason': { $in: Object.keys(HOLD_REASONS) }, 'ai_metadata.enriched_at': { $exists: false },
    };
    const rows = await db.collection('books').find({ $and: [base, HAS_SUMMARY_FILTER] }, { projection: PROJECTION }).toArray();
    const sets = { ...(await containmentSets(db, rows.map((b) => b.id))), contained };
    const reasons = {};
    const keep = rows.filter((b) => { const r = rejectReason(b, sets); if (r) { const k = r.startsWith('core_missing') ? 'core_missing beyond catalogue/subjects' : r; reasons[k] = (reasons[k] || 0) + 1; } return !r; });
    console.log(`candidates ${rows.length}; kept ${keep.length}; left out: ${JSON.stringify(reasons)}`);

    // Assert: re-read every kept id fresh and apply the same rules; one failure throws.
    const ids = keep.map((b) => b.id);
    const fresh = new Map((await db.collection('books').find({ id: { $in: ids } }, { projection: PROJECTION }).toArray()).map((b) => [b.id, b]));
    const sets2 = { ...(await containmentSets(db, ids)), contained };
    const bad = ids.map((id) => [id, rejectReason(fresh.get(id), sets2)]).filter(([, r]) => r);
    if (bad.length) throw new Error(`assert failed for ${bad.length} books, e.g. ${bad.slice(0, 5).map(([i, r]) => `${i}: ${r}`).join('; ')}`);
    if (new Set(ids).size !== ids.length) throw new Error('duplicate ids');
    const byHold = keep.reduce((a, b) => ((a[b.pipeline_auto.hold.reason] = (a[b.pipeline_auto.hold.reason] || 0) + 1), a), {});
    console.log(`asserted ${ids.length} books: ${JSON.stringify(byHold)}`);

    fs.writeFileSync(out, ids.join('\n') + '\n');
    console.log(`wrote ${out}`);

    const n = Number(arg('sample', 0));
    if (n > 0) {
      const sample = spreadSample(keep, n);
      fs.writeFileSync(arg('sample-out', `${out}.sample`), sample.map((b) => b.id).join('\n') + '\n');
      console.log(`sample ${sample.length}: ${JSON.stringify(sample.reduce((a, b) => ((a[`${b.pipeline_auto.hold.reason.slice(-4)} ${b.language}`] = (a[`${b.pipeline_auto.hold.reason.slice(-4)} ${b.language}`] || 0) + 1), a), {}))}`);
    }

    if (args.includes('--snapshot')) {
      const already = new Set(await db.collection('sweep_log').distinct('book_id', { sweep: SNAPSHOT_SWEEP, action: SNAPSHOT_ACTION, book_id: { $in: ids } }));
      const entries = ids.filter((id) => !already.has(id)).map((id) => {
        const b = fresh.get(id);
        const fields = {}, provenance = {};
        for (const f of SNAPSHOT_FIELDS) { fields[f] = b[f] ?? null; provenance[f] = b.field_provenance?.[f] ?? null; }
        return { sweep: SNAPSHOT_SWEEP, book_id: id, action: SNAPSHOT_ACTION, detail: { fields, field_provenance: provenance, id_file: out } };
      });
      const w = entries.length ? await recordSweepActions(db, entries) : 0;
      console.log(`snapshot: ${w} rows written, ${already.size} already had one`);
    }
  } finally {
    await client.close();
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main(process.argv.slice(2)).catch((e) => { console.error(e.message); process.exit(1); });
}
