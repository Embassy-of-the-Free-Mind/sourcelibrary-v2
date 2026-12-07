#!/usr/bin/env node
/**
 * Rewrite the stored snippet column `page_translations.translation` to what the embed writers
 * write today, leaving the vector alone (#594).
 *
 * WHY: the column is served as a quotable snippet by the semantic search lanes
 * (`src/lib/semantic-search.ts` reads it directly). Until PR #638 it stored the translator
 * model's `<note>` words fused into the author's sentence (Kepler: "even the aphelion the point
 * in an orbit furthest from the sun of Mars"); 1,229 of 2,000 sampled rows carried note text.
 * New rows are clean since #638; this rewrites the old ones. No model call, no re-embed.
 *
 * THE RULE IS NOT RESTATED HERE. The new value is `storedSnippetForPage` from
 * `scripts/lib/page-embedding-text.mjs`: `workerEmbeddingInput` (with the #7100 English-original
 * rule) then `pageSnippetColumn`, the same function `buildPageEmbeddingRow` writes with. An
 * earlier version of this script keyed rows by Mongo `_id` (the table is keyed by `pages.id`,
 * which differs on re-minted books), fell back to OCR text (the column promises English), ignored
 * #7100 and called `cleanPageText`, which keeps the note words.
 *
 * SAFETY (each is a skip reason counted in the report, never a write):
 *   - the page is missing in Mongo, or its book is            → row untouched
 *   - the row is withheld (`withheld_at` set)                  → row untouched
 *   - the stored text is empty                                 → row untouched (nothing to clean;
 *     filling it would also move the row out of the untranslated HNSW partial index)
 *   - the new text would be empty where the old was not       → row untouched, printed
 *     (English original, translation gone or a stub: the re-embed lanes own those rows)
 *   - the worker would write no row for the page              → row untouched
 * The UPDATE sets `translation` only, and only where the stored text is still the text this
 * script read (compare-and-set), so a re-embed that lands mid-run is never clobbered.
 *
 * Modes (dry run is the default; nothing is written without --write):
 *   --sample N        dry run on N random rows (TABLESAMPLE SYSTEM, then shuffled). Never writes.
 *   (default)         walk the table in page_id order
 *   --after ID        resume cursor: start after this page_id (printed after every batch)
 *   --limit N         stop after reading N rows (required with --write)
 *   --book ID         only this book's rows
 *   --batch N         rows per batch (default 500)
 *   --pairs N         random before/after pairs to print from the would-change set (default 10)
 *   --report FILE     write every planned row as JSONL (gzip it yourself if large)
 *   --report-text     include the full before/after text of changed and would-empty rows
 *   --write           actually UPDATE; records one sweep_log row per book per batch
 *
 * Env: MONGODB_URI, SUPABASE_DB_URL
 *   node --env-file=/root/sourcelibrary/.env.production.local scripts/maintenance/backfill-clean-snippets.mjs --sample 6000
 */

import { fileURLToPath } from 'node:url';
import { createWriteStream } from 'node:fs';
import { storedSnippetForPage, cleanPageText, pageEmbeddingRowTs } from '../lib/page-embedding-text.mjs';
import { servesTranscriptionInsteadOfTranslation } from '../lib/english-original-text.mjs';

export const SWEEP = 'backfill-clean-snippets-594';

/** Only `translation` is set. The vector columns are never named (pinned by a test). */
export const UPDATE_SQL = `UPDATE page_translations AS p
     SET translation = v.next
    FROM unnest($1::text[], $2::text[], $3::text[]) AS v(page_id, prev, next)
   WHERE p.page_id = v.page_id
     AND p.withheld_at IS NULL
     AND p.translation = v.prev`;

/** Book fields the #7100 rule reads (`servesTranscriptionInsteadOfTranslation`). */
export const BOOK_PROJECTION = { id: 1, language: 1, 'translation_state.english_original': 1, 'facing_translation.source': 1 };
export const PAGE_PROJECTION = {
  id: 1, book_id: 1, page_number: 1, updated_at: 1,
  'translation.data': 1, 'translation.updated_at': 1, 'ocr.data': 1, 'ocr.updated_at': 1,
};

/**
 * Decide one stored row. `row` is { page_id, translation, withheld_at }; `page` is the Mongo page
 * found by `pages.id === row.page_id` (or undefined); `book` its book (or undefined).
 * Returns { action: 'change' | 'unchanged' | 'skip', reason?, next? }.
 */
export function planRow(row, page, book) {
  const prev = row.translation || '';
  if (row.withheld_at) return { action: 'skip', reason: 'withheld' };
  if (!page) return { action: 'skip', reason: 'page-missing-in-mongo' };
  if (page.id !== row.page_id) return { action: 'skip', reason: 'page-id-mismatch' };
  if (!book) return { action: 'skip', reason: 'book-missing-in-mongo' };
  if (!prev) return { action: 'skip', reason: 'stored-empty' };
  const next = storedSnippetForPage(page, { book });
  if (next === null) return { action: 'skip', reason: 'worker-would-write-no-row' };
  if (next === prev) return { action: 'unchanged' };
  if (!next) {
    const reason = servesTranscriptionInsteadOfTranslation(page, book)
      ? 'would-empty:english-original'
      : (typeof page.translation?.data === 'string' && page.translation.data.trim())
        ? 'would-empty:stub-translation'
        : 'would-empty:no-translation';
    return { action: 'skip', reason, next };
  }
  return { action: 'change', next };
}

function arg(name) {
  const a = process.argv.slice(2);
  const i = a.indexOf(name);
  return i >= 0 ? a[i + 1] : undefined;
}

function quantile(sorted, q) {
  if (!sorted.length) return null;
  return sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))];
}

async function main() {
  const { MongoClient, ObjectId } = await import('mongodb');
  const { newPgClient } = await import('../lib/pg-client.mjs');
  const { recordSweepActions } = await import('../lib/sweep-log.mjs');

  const argv = process.argv.slice(2);
  const WRITE = argv.includes('--write');
  const SAMPLE = parseInt(arg('--sample') || '0', 10) || 0;
  const LIMIT = parseInt(arg('--limit') || '0', 10) || 0;
  const AFTER = arg('--after') || '';
  const BOOK_ID = arg('--book') || '';
  const BATCH = parseInt(arg('--batch') || '500', 10) || 500;
  const PAIRS = parseInt(arg('--pairs') || '10', 10);
  const REPORT = arg('--report');
  const REPORT_TEXT = argv.includes('--report-text');

  if (WRITE && SAMPLE) { console.error('--sample is dry-run only'); process.exit(1); }
  if (WRITE && !LIMIT) { console.error('--write needs an explicit --limit N (rows to read this run)'); process.exit(1); }
  if (!process.env.MONGODB_URI || !process.env.SUPABASE_DB_URL) {
    console.error('Missing env: MONGODB_URI, SUPABASE_DB_URL'); process.exit(1);
  }

  const mongo = new MongoClient(process.env.MONGODB_URI);
  await mongo.connect();
  const db = mongo.db('bookstore');
  const client = newPgClient();
  await client.connect();
  await client.query("SET statement_timeout = '300s'");

  const report = REPORT ? createWriteStream(REPORT) : null;
  const counts = { read: 0, change: 0, unchanged: 0, skip: 0, written: 0, lostRace: 0 };
  // Why a would-change row differs (diagnostic only; every kind is written the same way):
  //   notes-only   the stored text is what the pre-#638 rule makes of today's translation,
  //                so the change is exactly the notes rule
  //   stale-row    Mongo's translation is newer than the row's watermark (the re-embed lane's)
  //   older-rule   neither: the row was written by an older cleaner from this same text
  const kinds = { 'notes-only': 0, 'stale-row': 0, 'older-rule': 0 };
  const reasons = {};
  const deltas = [];
  const changePool = [];
  const emptied = [];
  const bookCache = new Map();

  async function loadBooks(ids) {
    const want = [...new Set(ids)].filter((id) => id && !bookCache.has(id));
    if (!want.length) return;
    // A book is looked up by `id` OR `_id` (book-deletion-and-identity.md: re-minted books).
    const oids = want.filter((id) => /^[0-9a-f]{24}$/i.test(id)).map((id) => new ObjectId(id));
    const books = await db.collection('books')
      .find({ $or: [{ id: { $in: want } }, { _id: { $in: oids } }] }, { projection: BOOK_PROJECTION }).toArray();
    for (const b of books) {
      if (b.id) bookCache.set(b.id, b);
      bookCache.set(String(b._id), b);
    }
    for (const id of want) if (!bookCache.has(id)) bookCache.set(id, null);
  }

  async function processBatch(rows) {
    const ids = rows.map((r) => r.page_id);
    const pages = await db.collection('pages').find({ id: { $in: ids } }, { projection: PAGE_PROJECTION }).toArray();
    const byId = new Map(pages.map((p) => [p.id, p]));
    await loadBooks(pages.map((p) => p.book_id));
    const updates = [];
    for (const row of rows) {
      counts.read++;
      const page = byId.get(row.page_id);
      const book = page ? bookCache.get(page.book_id) || undefined : undefined;
      const plan = planRow(row, page, book);
      counts[plan.action]++;
      if (plan.action === 'skip') reasons[plan.reason] = (reasons[plan.reason] || 0) + 1;
      const prev = row.translation || '';
      let kind;
      if (plan.action === 'change') {
        const ts = pageEmbeddingRowTs(page);
        kind = cleanPageText(page.translation?.data) === prev ? 'notes-only'
          : (ts && row.mongo_updated_at && new Date(ts) > new Date(row.mongo_updated_at)) ? 'stale-row' : 'older-rule';
        kinds[kind]++;
        deltas.push(prev.length - plan.next.length);
        changePool.push({ kind, page_id: row.page_id, book_id: page.book_id, page_number: page.page_number, before: prev, after: plan.next });
        updates.push({ page_id: row.page_id, book_id: page.book_id, prev, next: plan.next });
      }
      if (plan.reason?.startsWith('would-empty')) {
        emptied.push({ page_id: row.page_id, book_id: page.book_id, reason: plan.reason, before: prev.slice(0, 160) });
      }
      report?.write(JSON.stringify({ page_id: row.page_id, action: plan.action, reason: plan.reason, kind, before_len: prev.length, after_len: plan.next?.length ?? null,
        ...(REPORT_TEXT && plan.next !== undefined ? { book_id: page?.book_id, before: prev, after: plan.next } : {}) }) + '\n');
    }
    if (WRITE && updates.length) {
      const res = await client.query(UPDATE_SQL, [updates.map((u) => u.page_id), updates.map((u) => u.prev), updates.map((u) => u.next)]);
      counts.written += res.rowCount;
      counts.lostRace += updates.length - res.rowCount;
      const perBook = new Map();
      for (const u of updates) perBook.set(u.book_id, (perBook.get(u.book_id) || 0) + 1);
      await recordSweepActions(db, [...perBook].map(([book_id, n]) => ({
        sweep: SWEEP, book_id, action: 'page-translations-snippet-cleaned',
        detail: { rows: n, batch_first: rows[0].page_id, batch_last: rows[rows.length - 1].page_id },
      })));
    }
    // Keep the change pool bounded on a long run: a uniform reservoir of 1,000 rows.
    if (changePool.length > 2000) changePool.splice(0, changePool.length, ...shuffle(changePool).slice(0, 1000));
  }

  if (SAMPLE) {
    // Fraction of heap blocks to read: ~3x the rows wanted, then a shuffle picks N.
    const { rows: [{ n: est }] } = await client.query("SELECT reltuples::bigint AS n FROM pg_class WHERE relname = 'page_translations'");
    const pct = Math.min(100, Math.max(0.01, (SAMPLE * 3 * 100) / Number(est)));
    const { rows } = await client.query(
      `SELECT page_id, translation, withheld_at, mongo_updated_at FROM page_translations TABLESAMPLE SYSTEM (${pct.toFixed(4)})
        ${BOOK_ID ? 'WHERE book_id = $2' : ''} ORDER BY random() LIMIT $1`,
      BOOK_ID ? [SAMPLE, BOOK_ID] : [SAMPLE]);
    console.log(`Sampled ${rows.length} rows (TABLESAMPLE SYSTEM ${pct.toFixed(4)}% of ~${Number(est).toLocaleString()}, shuffled)`);
    for (let i = 0; i < rows.length; i += BATCH) await processBatch(rows.slice(i, i + BATCH));
  } else {
    let cursor = AFTER;
    for (;;) {
      const take = LIMIT ? Math.min(BATCH, LIMIT - counts.read) : BATCH;
      if (take <= 0) break;
      const params = [cursor, take];
      if (BOOK_ID) params.push(BOOK_ID);
      const { rows } = await client.query(
        `SELECT page_id, translation, withheld_at, mongo_updated_at FROM page_translations
          WHERE page_id > $1 ${BOOK_ID ? 'AND book_id = $3' : ''} ORDER BY page_id LIMIT $2`, params);
      if (!rows.length) break;
      await processBatch(rows);
      cursor = rows[rows.length - 1].page_id;
      console.log(`  read ${counts.read} | change ${counts.change} | written ${counts.written} | resume: --after ${cursor}`);
    }
  }

  deltas.sort((a, b) => a - b);
  console.log(`\n${WRITE ? 'WRITE' : 'DRY RUN'}: read ${counts.read} | would change ${counts.change} | unchanged ${counts.unchanged} | skipped ${counts.skip}${WRITE ? ` | written ${counts.written} | lost race ${counts.lostRace}` : ''}`);
  for (const [r, n] of Object.entries(reasons).sort((a, b) => b[1] - a[1])) console.log(`  skip ${r}: ${n}`);
  console.log(`Would-change by kind: ${Object.entries(kinds).map(([k, n]) => `${k} ${n}`).join(' | ')}`);
  console.log(`Characters removed per changed row: median ${quantile(deltas, 0.5)}, p95 ${quantile(deltas, 0.95)}, max ${deltas.at(-1) ?? null}, min ${deltas[0] ?? null}`);
  if (emptied.length) {
    console.log(`\nRows the new rule would EMPTY (skipped, not written): ${emptied.length}`);
    for (const e of emptied.slice(0, 20)) console.log(`  ${e.page_id} (${e.book_id}) ${e.reason}: ${JSON.stringify(e.before)}`);
  }
  const pairs = shuffle(changePool).slice(0, PAIRS);
  for (const [i, p] of pairs.entries()) {
    console.log(`\n=== pair ${i + 1} [${p.kind}]: page ${p.page_id} (book ${p.book_id}, p${p.page_number}) ${p.before.length} -> ${p.after.length} chars`);
    console.log(`--- BEFORE\n${p.before}\n--- AFTER\n${p.after}`);
  }
  report?.end();
  await client.end();
  await mongo.close();
}

function shuffle(a) {
  const b = [...a];
  for (let i = b.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [b[i], b[j]] = [b[j], b[i]];
  }
  return b;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((e) => { console.error(e); process.exit(1); });
}
