#!/usr/bin/env node
/**
 * 7-ledgers-people.mjs — the "If we started from scratch" measurements of v3 #704 (Derek's notes of 2026-11-21):
 * change ledgers, how much of the last 30 days' page text went through one, whether a person's edit can be told
 * from a pipeline write, and which collections hold data about or written by people.
 *
 * PRIOR ART: scripts/audit/field-sprawl.mjs — counts fields per collection, says nothing about ledgers or people.
 *   .claude/docs/data-provenance.md — documents page_revisions' `source` labels by hand; this measures them.
 *   scripts/audit/db/1-contents-mongo.mjs — sizes every collection; this reads only key NAMES of samples.
 *
 * Reads, on our set's hidden member only (sl-db-1), every query with maxTimeMS:
 *   - for each ledger-like collection: count, and in a $sample of 400, the share of rows carrying an author key,
 *     a reason key and the prior state (the revert path). Key presence only; no values leave the box except the
 *     category of `edited_by` (empty / looks like an address / looks like an id / a label) and the top labels
 *     that are not addresses.
 *   - pages whose ocr / translation text was written in the last 30 days (indexes on ocr.updated_at and
 *     translation.updated_at), and for a sample of them whether page_revisions holds a row for that page and field
 *     in the same window (index page_id, field, created_at).
 *   - people data: count of each collection that is about or written by people, and whether the corpus
 *     collections (books, pages, page_revisions, page_annotations, entities) carry person keys.
 * No row, name, address or e-mail is printed or written.
 *
 *   node --env-file=/root/sourcelibrary/.env.production.local scripts/audit/db/7-ledgers-people.mjs [--out DIR] [--days 30] [--sample 3000]
 * Writes DIR/7-ledgers-people.json.
 */
import { memberClient, closeAll, writeJson, table, MAX_MS, arg } from './lib/targets.mjs';

const DAYS = Number(arg('days', 30));
const SAMPLE = Number(arg('sample', 3000));
const since = new Date(Date.now() - DAYS * 86400e3);
const c = await memberClient('sl-db-1');
const db = c.db('bookstore');
const out = { measured_at: new Date().toISOString(), source: 'sl-db-1 (hidden member)', days: DAYS };
const opts = { maxTimeMS: MAX_MS, allowDiskUse: true };

const LEDGERS = [
  'page_revisions', 'book_revisions', 'page_annotations', 'sweep_log', 'audit_log', 'book_events',
  'system_config_revisions', 'book_metadata_changelog', 'correction_events', 'page_corrections', 'page_snapshots',
  'field_provenance', 'publication_events', 'processing_control_log', 'work_translation_history', 'deleted_books',
  'deleted_gallery_images', 'prose_rewrite_backups', 'work_id_merges', 'work_id_splits', 'dedup_apply_runs',
  'split_adjustments', 'librarian_citation_fixes', 'paddle_table_corrections_6561', 'translation_backup_683a_2026_05_31',
];
const AUTHOR = /^(edited_by|by|user|user_id|userId|actor|writer|author_id|admin|changed_by|created_by|reviewer|editor)$/;
const REASON = /^(reason|note|issue|sweep|why|message|comment|cause)$/;
const PRIOR = /^(prior_state|prior|previous|prev|before|old|old_value|text|data|content|snapshot|book|doc|original|backup|from)$/;

const topKeys = (d) => Object.keys(d || {});
const existing = new Set((await db.listCollections({}, { nameOnly: true }).toArray()).map((x) => x.name));

out.ledgers = [];
for (const name of LEDGERS.filter((n) => existing.has(n))) {
  const n = await db.collection(name).estimatedDocumentCount();
  const s = await db.collection(name).aggregate([{ $sample: { size: 400 } }, { $project: { _k: { $map: { input: { $objectToArray: '$$ROOT' }, in: '$$this.k' } } } }], opts).toArray();
  const share = (re) => (s.length ? Math.round((100 * s.filter((d) => d._k.some((k) => re.test(k))).length) / s.length) : null);
  out.ledgers.push({ name, docs: n, author_pct: share(AUTHOR), reason_pct: share(REASON), prior_pct: share(PRIOR) });
}

// ---- text writes in the window, and how many went through page_revisions ------------------------------------
out.text_writes = {};
const pr = db.collection('page_revisions');
for (const field of ['ocr', 'translation']) {
  const q = { [`${field}.updated_at`]: { $gte: since } };
  const pages = await db.collection('pages').countDocuments(q, { maxTimeMS: MAX_MS });
  const sample = await db.collection('pages').aggregate([{ $match: q }, { $sample: { size: SAMPLE } }, { $project: { id: 1, [`${field}.updated_at`]: 1, [`${field}.source`]: 1, [`${field}.edited_by`]: 1 } }], opts).toArray();
  let withRev = 0; let withAuthorReason = 0; const bySource = {};
  for (const p of sample) {
    const r = await pr.findOne({ page_id: p.id, field, created_at: { $gte: since } }, { projection: { edited_by: 1, by: 1, reason: 1, source: 1 }, maxTimeMS: 30_000 });
    const src = String(p[field]?.source ?? 'none');
    bySource[src] = bySource[src] || { n: 0, rev: 0 };
    bySource[src].n++;
    if (r) { withRev++; bySource[src].rev++; if ((r.edited_by || r.by) && r.reason) withAuthorReason++; }
  }
  out.text_writes[field] = {
    pages_written: pages, sampled: sample.length,
    with_revision_pct: Math.round((1000 * withRev) / Math.max(1, sample.length)) / 10,
    with_author_and_reason_pct: Math.round((1000 * withAuthorReason) / Math.max(1, sample.length)) / 10,
    by_page_source: Object.entries(bySource).sort((a, b) => b[1].n - a[1].n).slice(0, 12).map(([source, v]) => ({ source, sampled: v.n, with_revision_pct: Math.round((100 * v.rev) / v.n) })),
  };
}

// ---- page_revisions in the window: who wrote them --------------------------------------------------------------
const cls = { $switch: { branches: [
  { case: { $in: [{ $type: '$edited_by' }, ['missing', 'null']] }, then: 'none' },
  { case: { $regexMatch: { input: { $toString: '$edited_by' }, regex: '@' } }, then: 'address (a person)' },
  { case: { $regexMatch: { input: { $toString: '$edited_by' }, regex: '^[0-9a-f]{24}$|^[0-9a-f-]{36}$' } }, then: 'account id (a person)' },
], default: 'label (agent, script or pipeline)' } };
const revWin = { created_at: { $gte: since } };
out.revisions_window = await pr.aggregate([{ $match: revWin }, { $group: { _id: { field: '$field', who: cls, reason: { $cond: [{ $ifNull: ['$reason', false] }, 'yes', 'no'] } }, n: { $sum: 1 } } }, { $sort: { n: -1 } }], opts).toArray();
out.revision_labels = await pr.aggregate([{ $match: { ...revWin, edited_by: { $type: 'string', $not: /@/ } } }, { $group: { _id: '$edited_by', n: { $sum: 1 } } }, { $sort: { n: -1 } }, { $limit: 40 }], opts).toArray();
out.revision_labels = out.revision_labels.filter((x) => !/^[0-9a-f]{24}$|^[0-9a-f-]{36}$/.test(x._id) && x._id.length < 60);
// the author key moved: old rows carry `edited_by`, rows since ~2026-10 carry `by` + `writer` (a script, lane or
// model label). Classify all three, split by window, so "can a person be credited" is answered over every row.
const kind = (f) => ({ $switch: { branches: [
  { case: { $in: [{ $type: f }, ['missing', 'null']] }, then: 'none' },
  { case: { $regexMatch: { input: { $toString: f }, regex: '@' } }, then: 'address' },
  { case: { $regexMatch: { input: { $toString: f }, regex: '^[0-9a-f]{24}$|^[0-9a-f-]{36}$' } }, then: 'account id' },
], default: 'label' } });
out.revision_author_keys = (await pr.aggregate([{ $group: { _id: { edited_by: kind('$edited_by'), by: kind('$by'), writer: kind('$writer'), in_window: { $gte: ['$created_at', since] } }, n: { $sum: 1 } } }, { $sort: { n: -1 } }], opts).toArray()).map((r) => ({ ...r._id, n: r.n }));
out.revision_by_labels = (await pr.aggregate([{ $match: { ...revWin, by: { $type: 'string', $not: /@/ } } }, { $group: { _id: '$by', n: { $sum: 1 } } }, { $sort: { n: -1 } }, { $limit: 15 }], opts).toArray()).filter((x) => !/^[0-9a-f]{24}$/.test(x._id));
out.revisions_by_source = await pr.aggregate([{ $match: revWin }, { $group: { _id: '$source', n: { $sum: 1 } } }, { $sort: { n: -1 } }, { $limit: 25 }], opts).toArray();

// ---- people data --------------------------------------------------------------------------------------------
const PEOPLE = [
  'users', 'accounts', 'admin_users', 'memberships', 'verification_tokens', 'revoked_tokens', 'oidc_auth_codes', 'auth_events',
  'api_keys', 'api_key_requests', 'presence', 'reading_history', 'bookshelves', 'user_lists', 'user_list_items', 'highlights',
  'annotations', 'likes', 'discussions', 'feedback', 'bph_feedback_tasks', 'reader_messages', 'embassy_messages', 'embassy_threads',
  'embassy_rooms', 'embassy_room_messages', 'research_notebooks', 'shared_findings', 'pledges', 'volunteers', 'beta_subscribers',
  'signup_interest', 'research_access_requests', 'reader_terms_acceptances', 'partner_terms_acceptances', 'reader_check_tokens',
  'reader_check_judgements', 'hunt_solvers', 'curator_sessions', 'collection_proposals', 'search_queries', 'download_events',
  'podcast_plays', 'mcp_clients', 'mcp_tool_calls', 'dataset_access_log', 'analytics_events', 'analytics_pageviews', 'views',
  'not_found_reports', 'broken_image_reports', 'rate_limits', 'social_tags', 'page_corrections', 'correction_events',
];
const PERSON_KEY = /^(user_id|userId|user|email|ip|ip_hash|visitor_id|session_id|edited_by|by|actor|name|display_name|account_id|reader_id|submitter|contact)$/;
out.people = [];
for (const name of PEOPLE.filter((n) => existing.has(n))) {
  const n = await db.collection(name).estimatedDocumentCount();
  const s = await db.collection(name).aggregate([{ $sample: { size: 200 } }, { $project: { _k: { $map: { input: { $objectToArray: '$$ROOT' }, in: '$$this.k' } } } }], opts).toArray();
  const keys = [...new Set(s.flatMap((d) => d._k.filter((k) => PERSON_KEY.test(k))))].sort();
  out.people.push({ name, docs: n, person_keys: keys.join(' ') });
}
out.corpus_person_keys = [];
for (const name of ['books', 'pages', 'page_revisions', 'page_annotations', 'entities', 'book_revisions', 'gallery_images']) {
  const s = await db.collection(name).aggregate([{ $sample: { size: 2000 } }, { $project: { _k: { $map: { input: { $objectToArray: '$$ROOT' }, in: '$$this.k' } } } }], opts).toArray();
  const m = {};
  for (const d of s) for (const k of d._k) if (PERSON_KEY.test(k)) m[k] = (m[k] || 0) + 1;
  out.corpus_person_keys.push({ name, sampled: s.length, keys: Object.entries(m).map(([k, v]) => `${k}:${Math.round((100 * v) / s.length)}%`).join(' ') || '-' });
}

writeJson('7-ledgers-people.json', out);
console.log(`Ledgers (sample of 400 rows each: share with an author key, a reason key, the prior state)`);
console.log(table(out.ledgers));
for (const [f, v] of Object.entries(out.text_writes)) {
  console.log(`\n${f}: ${v.pages_written.toLocaleString()} pages written in ${DAYS} d; of ${v.sampled} sampled, ${v.with_revision_pct}% have a page_revisions row for that field in the window, ${v.with_author_and_reason_pct}% one with an author and a reason`);
  console.log(table(v.by_page_source));
}
console.log(`\npage_revisions in ${DAYS} d by field, writer kind, reason:`);
console.log(table(out.revisions_window.map((r) => ({ ...r._id, n: r.n }))));
console.log('\nedited_by labels (no addresses or ids):');
console.log(table(out.revision_labels.map((r) => ({ label: r._id, n: r.n }))));
console.log('\nAuthor keys on page_revisions (kind of value, every row):');
console.log(table(out.revision_author_keys));
console.log(table(out.revision_by_labels.map((r) => ({ by: r._id, n: r.n }))));
console.log('\nPeople data:');
console.log(table(out.people));
console.log('\nPerson keys inside corpus collections (sample of 2000):');
console.log(table(out.corpus_person_keys));
await closeAll();
process.exit(0);
