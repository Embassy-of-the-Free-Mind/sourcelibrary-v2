#!/usr/bin/env node
// PRIOR ART: scripts/batch/reader-request-check.mjs recordRouteChecks — the same recordPageVerdicts() call for its own
// lane; this one turns the Household Book judge file (one row per cited page) into verdicts. scripts/lib/book-checks.mjs
// recordPageVerdicts — the recorder.
/**
 * Record the Household Book image check (method household-publish-image-check v1) in book_checks.
 *
 *   node --env-file=.env.production.local scripts/articles/household-image-check-record.mjs \
 *     --judge=<all.jsonl> --pages=<pages.json> [--apply]
 *
 * all.jsonl: one judge row per page {book_id, page, verdict: pass | pass_minor | stored_text_wrong, note}.
 * pages.json: the judge's input, which names each page's page_id. Dry run by default.
 */
import fs from 'node:fs';
import { getScriptClient } from '../lib/mongo.mjs';
import { recordPageVerdicts } from '../lib/book-checks.mjs';

const arg = (n) => process.argv.find((a) => a.startsWith(`--${n}=`))?.split('=').slice(1).join('=');
const apply = process.argv.includes('--apply');
const judge = fs.readFileSync(arg('judge'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
const pageIds = new Map(JSON.parse(fs.readFileSync(arg('pages'), 'utf8')).map((p) => [`${p.book_id}:${p.page}`, p.page_id]));
const checkedAt = new Date(fs.statSync(arg('judge')).mtime);

// Which serious pages hold another leaf's text rather than invented text (the judge's note says so).
const WRONG_LEAF = new Set(['69bda135f6d63c919748ec78:242']);

const verdicts = judge.map((r) => {
  const key = `${r.book_id}:${r.page}`;
  const serious = r.verdict === 'stored_text_wrong';
  return {
    page_id: pageIds.get(key),
    outcome: serious ? 'serious' : r.verdict === 'pass_minor' ? 'minor' : 'clean',
    page_verdict: serious ? 'fix' : r.verdict === 'pass_minor' ? 'caveat' : 'show',
    verdict: r.verdict,
    note: r.note,
    ...(serious ? { errors: [{ stage: 'ocr', kind: WRONG_LEAF.has(key) ? 'wrong_leaf' : 'confabulation', problem: 'stored transcription of the quoted region is not on the leaf' }] } : {}),
    defects: [],
  };
});
const missing = verdicts.filter((v) => !v.page_id);
if (missing.length) throw new Error(`${missing.length} judge rows have no page_id in pages.json`);

const { client, db } = await getScriptClient();
try {
  // pages.json holds some pages by their Mongo _id; recordPageVerdicts reads pages by `id`, so resolve each by book + page.
  for (const [i, r] of judge.entries()) {
    const p = await db.collection('pages').findOne({ book_id: r.book_id, page_number: r.page }, { projection: { id: 1 } });
    if (!p?.id) throw new Error(`no page ${r.book_id} p${r.page}`);
    verdicts[i].page_id = p.id;
  }
  const out = await recordPageVerdicts(db, {
    method_id: 'household-publish-image-check', method_version: 1, run_id: 'ch-household-publish-2026-12-09',
    checked_at: checkedAt, selection: 'picked', stages: ['ocr'],
    reader: { kind: 'model', model: 'claude-opus-5-5', model_source: 'Agent model: opus (Claude Code subagent)', image_opened: true },
    evidence_path: 'box:gex45:/root/jobs/ch-household-publish/packets/all.jsonl',
    reader_warning: false, frame: { issue: 2053, article: 'the-household-book' },
    note: 'The Household Book: every cited page, quotation against the leaf (conceptual-histories#43)', verdicts,
  }, { apply });
  console.log(JSON.stringify({ apply, books: out.rows.length, inserted: out.inserted, already: out.already, failed: out.failed,
    outcomes: verdicts.reduce((a, v) => ((a[v.outcome] = (a[v.outcome] || 0) + 1), a), {}) }, null, 1));
} finally { await client.close(); }
