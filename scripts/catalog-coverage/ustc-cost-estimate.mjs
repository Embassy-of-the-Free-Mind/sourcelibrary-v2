#!/usr/bin/env node
// PRIOR ART: scripts/catalog-coverage/ustc-edition-link.mjs writes ustc_match.cost with measured tokens for books it
//   links from 2026-12-05 (#1875); this gives the books it linked BEFORE then the same shape, with an estimate.
/**
 * ustc-cost-estimate.mjs — a labelled token estimate on USTC links made before per-call tokens were kept (#1879).
 *
 * Those books carry ustc_match.cost_usd: 0. True (the subscription bills nothing per call) and misleading: the judge
 * pass spent about two weeks of one login's weekly limit, which is counted in tokens. The calls kept no usage per
 * book, but their session transcripts survived on the main box, one per call. RUN_COST below is their mean per call,
 * measured 2026-12-05 by summing each transcript's usage (once per message id). The spread is narrow (p10-p90 within
 * ±4%), so the mean is a fair per-book figure; it is still an estimate, and is stored as one.
 *
 * Writes ustc_match.cost = { billed_usd: 0, basis: 'subscription', tokens: null, tokens_estimate: {...}, estimate: true }
 * and unsets ustc_match.cost_usd; one sweep_log row per book keeps the old value. Only books with no ustc_match.cost
 * and a run in RUN_COST are touched. A book judged more than once is given one call: the one that linked it.
 *
 *   node --env-file=.env.production.local scripts/catalog-coverage/ustc-cost-estimate.mjs           # dry run: counts
 *   node --env-file=.env.production.local scripts/catalog-coverage/ustc-cost-estimate.mjs --apply
 *   node --env-file=.env.production.local scripts/catalog-coverage/ustc-cost-estimate.mjs --undo --apply
 */
import { MongoClient } from 'mongodb';
import { recordSweepActions } from '../lib/sweep-log.mjs';

const SWEEP = 'ustc-cost-estimate-1879';
// Measured 2026-12-05 on the main box from /root/.claude/projects/<folder>/*.jsonl, one transcript per judge call.
const BARE_1804 = { per_call: { cache_read: 10823, cache_write: 38795, input: 2, output: 198 }, total: 49817, p10: 48043, p90: 51861,
  n_calls: 4494, source: 'mean of 4,494 judge transcripts, job ustc-left-judge-1804 (2026-12-04, bare claude -p from the repo: ~43K tokens of Claude Code preamble a call)' };
const RUN_COST = {
  'ustc-edition-link-7761': { per_call: { cache_read: 10097, cache_write: 9066, input: 2, output: 200 }, total: 19364, p10: 17984, p90: 21083,
    n_calls: 6952, source: 'mean of 6,952 judge transcripts, /root/ustc-7761 (2026-11-01..02)' },
  'ustc-edition-link-1804': BARE_1804, 'ustc-edition-link-1804-vis1': BARE_1804, 'ustc-edition-link-1804-vis2': BARE_1804,
  'ustc-edition-link-1804-vis3': BARE_1804, 'ustc-edition-link-1804-hidden': BARE_1804, 'ustc-edition-link-1804-hidden2': BARE_1804,
  'ustc-edition-link-1804-stored': BARE_1804,
};

const APPLY = process.argv.includes('--apply'), UNDO = process.argv.includes('--undo');
const client = new MongoClient(process.env.MONGODB_URI);
await client.connect();
const db = client.db(process.env.MONGODB_DB || 'bookstore');
const books = db.collection('books');

if (UNDO) {
  const q = { 'ustc_match.cost.estimate': true, 'ustc_match.cost.tokens_estimate.sweep': SWEEP };
  const n = await books.countDocuments(q);
  console.log(`undo: ${n} books carry this sweep's estimate · ${APPLY ? 'APPLY' : 'dry run'}`);
  if (APPLY) {
    const r = await books.updateMany(q, { $set: { 'ustc_match.cost_usd': 0 }, $unset: { 'ustc_match.cost': '' } });
    console.log(`restored cost_usd: 0 on ${r.modifiedCount}`);
  }
  await client.close(); process.exit(0);
}

const q = { 'ustc_match.cost': { $exists: false }, 'ustc_match.run': { $in: Object.keys(RUN_COST) } };
const rows = await books.find(q, { projection: { id: 1, 'ustc_match.run': 1, 'ustc_match.cost_usd': 1 } }).toArray();
const tally = {};
let tokens = 0;
for (const b of rows) { const run = b.ustc_match.run; tally[run] = (tally[run] || 0) + 1; tokens += RUN_COST[run].total; }
console.log(`${rows.length} books · estimated ${(tokens / 1e6).toFixed(1)}M tokens · ${APPLY ? 'APPLY' : 'dry run'}`);
for (const [run, n] of Object.entries(tally).sort((a, b) => b[1] - a[1])) console.log(`  ${String(n).padStart(6)}  ${run}  (${RUN_COST[run].total} a call)`);

if (APPLY) {
  const now = new Date();
  const ops = rows.map((b) => {
    const c = RUN_COST[b.ustc_match.run];
    const cost = { billed_usd: 0, basis: 'subscription', tokens: null, estimate: true,
      tokens_estimate: { ...c.per_call, total: c.total, p10: c.p10, p90: c.p90, n_calls: c.n_calls, method: c.source, sweep: SWEEP, at: now } };
    return { updateOne: { filter: { id: b.id, 'ustc_match.cost': { $exists: false }, 'ustc_match.run': b.ustc_match.run },
      update: { $set: { 'ustc_match.cost': cost }, $unset: { 'ustc_match.cost_usd': '' } } } };
  });
  let modified = 0;
  for (let i = 0; i < ops.length; i += 1000) modified += (await books.bulkWrite(ops.slice(i, i + 1000), { ordered: false })).modifiedCount;
  const logged = await recordSweepActions(db, rows.map((b) => ({ sweep: SWEEP, book_id: b.id, action: 'ustc_cost_estimate',
    detail: { run: b.ustc_match.run, previous_cost_usd: b.ustc_match.cost_usd ?? null, tokens_estimate_total: RUN_COST[b.ustc_match.run].total } })));
  console.log(`modified ${modified} · sweep_log rows ${logged}`);
}
await client.close();
