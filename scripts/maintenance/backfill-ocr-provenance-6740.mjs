#!/usr/bin/env node
// PRIOR ART: scripts/maintenance/backfill-ia-ocr-provenance.mjs — fills `ocr.ia` (the Archive item's metadata) on
// ia_djvu pages and fetches archive.org per book; it never writes `ocr.engine`, and this backfill needs no network
// (the engine block is built from the `ocr.ia` already on the page). scripts/maintenance/restore-erased-stamps-8024.mjs
// — the dry-run / sweep_log / --revert shape copied here, but for book stamps. Nothing backfills a prompt hash.
/**
 * #6740 — backfill OCR provenance that two writers left out, Derek's answer 2026-11-21 ("yes, dry run first").
 *
 * PART A, `ocr.engine` on Archive-text pages. Since PR #7389 `ia-ocr-ingest.mjs` writes
 * `ocr.engine = iaEngine(meta, { run, sourceUrl, leaf })`; pages ingested before it carry only `ocr.ia`. This builds
 * the same block from the page's own `ocr.ia` (engine, module_version, converter), `ocr.source_url` and the
 * `#leaf=` anchor in it. The ingest run is `ocr.ia.ingest_run` when the page has one, else `not_recorded`. Adds
 * `ocr.engine.backfill = { run, issue, at, from }`, the key --revert matches on. Only where `ocr.engine` is absent.
 *
 * PART B, the prompt hash on the guarded Chinese lane's agy pages. `paddle-zh-guarded-lane.mjs` wrote its Flash
 * pages with `ocr.engine.prompt.hash: null` until #7389. The template it sent is read.py's PROMPT
 * (`ocr.engine.prompt.id: 'zh-residue-bakeoff-6871/read.py:PROMPT'`); its sha256 prefix is 36c937923f533635, and this
 * script recomputes that from scripts/eval/zh-residue-bakeoff-6871/read.py at start and refuses on a mismatch.
 * Pages are found from the lane's four `page_revisions` runs (indexed by run_id), then matched on lane, source,
 * prompt id and a null hash. Sets `ocr.engine.prompt.hash` and `ocr.engine.prompt.hash_backfill`.
 *
 * ROWS. One `sweep_log` row per book (A) and per book (B), written before the book's write. These are provenance
 * fields, not page text, so no `page_revisions` row: that collection is read as an OCR corpus (data-provenance.md),
 * and a revision row per page with unchanged text would add noise to it. --revert is exact without a backup file:
 * both parts wrote only into absent / null slots, and each write carries this run's marker.
 *
 * Usage (cwd = any checkout; env from the main checkout):
 *   node --env-file=/root/sourcelibrary/.env.production.local scripts/maintenance/backfill-ocr-provenance-6740.mjs
 *     [--part=a|b]   default both     [--limit N] books (part A)     [--apply]     [--revert --apply]
 */
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const RUN = 'backfill-ocr-provenance-6740';
export const HASH = '36c937923f533635';
export const PROMPT_ID = 'zh-residue-bakeoff-6871/read.py:PROMPT';
export const GUARDED_LANE = 'paddle-zh-guarded-2026-10';
export const GUARDED_RUNS = Object.freeze([
  'paddle-zh-guarded-lane-20261024T022454Z-fcf20e',
  'paddle-zh-guarded-lane-20261024T023400Z-2dcc51',
  'paddle-zh-guarded-lane-20261024T023506Z-e87ec6',
  'paddle-zh-guarded-lane-20261024T095839Z-b570cf',
]);
const NOT_RECORDED_RUN = 'not_recorded (ingested before the run was stored on the page)';

/** The leaf index in an `_djvu.xml#leaf=N` URL, or undefined. */
export function leafOf(url) {
  const m = /#leaf=(\d+)\b/.exec(String(url || ''));
  return m ? Number(m[1]) : undefined;
}

/**
 * The `ocr.engine` block for one ia_djvu page, from what is already on it, or null when the page lacks `ocr.ia` or
 * `ocr.source_url` (reported, never guessed).
 */
export function engineFromPage(ocr, iaEngine, at) {
  const ia = ocr?.ia;
  if (!ia || !ocr?.source_url) return null;
  const meta = { engine: ia.engine || null, version: ia.module_version || null, converter: ia.converter || null };
  const eng = iaEngine(meta, { run: ia.ingest_run || NOT_RECORDED_RUN, sourceUrl: ocr.source_url, leaf: leafOf(ocr.source_url) });
  return { ...eng, backfill: { run: RUN, issue: 6740, at, from: 'ocr.ia + ocr.source_url (no network)' } };
}

/** sha256 prefix of read.py's PROMPT literal — the template the guarded lane sent. */
function templateHash(root) {
  const src = readFileSync(join(root, 'scripts/eval/zh-residue-bakeoff-6871/read.py'), 'utf8');
  const m = /^PROMPT = \(([\s\S]*?)\)\n/m.exec(src);
  if (!m) throw new Error('read.py: PROMPT literal not found');
  // The literal is a run of adjacent Python string pieces; join them the way Python does.
  const pieces = [...m[1].matchAll(/'((?:[^'\\]|\\.)*)'|"((?:[^"\\]|\\.)*)"/g)].map((x) => (x[1] ?? x[2]));
  const text = pieces.map((p) => p.replace(/\\n/g, '\n').replace(/\\'/g, "'").replace(/\\"/g, '"').replace(/\\\\/g, '\\')).join('');
  return createHash('sha256').update(text).digest('hex').slice(0, 16);
}

async function main() {
  const { MongoClient } = await import('mongodb');
  const { recordSweepAction } = await import('../lib/sweep-log.mjs');
  const { iaEngine } = await import('../lib/ia-ocr-meta.mjs');
  const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
  const argv = process.argv.slice(2);
  const APPLY = argv.includes('--apply');
  const REVERT = argv.includes('--revert');
  const PART = (argv.find((a) => a.startsWith('--part=')) || '--part=ab').slice(7);
  const li = argv.indexOf('--limit'); const LIMIT = li >= 0 ? Number(argv[li + 1]) : Infinity;
  const at = new Date();

  const mc = new MongoClient(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 60000 });
  await mc.connect();
  const db = mc.db('bookstore');
  const P = db.collection('pages');
  try {
    if (REVERT) {
      const fa = { 'ocr.engine.backfill.run': RUN };
      const fb = { 'ocr.engine.prompt.hash_backfill.run': RUN };
      const [na, nb] = [await P.countDocuments(fa), await P.countDocuments(fb)];
      console.log(`revert: ${na} engine blocks, ${nb} prompt hashes carry ${RUN}${APPLY ? '' : ' (dry run)'}`);
      if (APPLY) {
        const ra = await P.updateMany(fa, { $unset: { 'ocr.engine': '' } });
        const rb = await P.updateMany(fb, { $set: { 'ocr.engine.prompt.hash': null }, $unset: { 'ocr.engine.prompt.hash_backfill': '' } });
        await recordSweepAction(db, { sweep: RUN, action: 'reverted', detail: { engine_blocks: ra.modifiedCount, prompt_hashes: rb.modifiedCount, issue: 6740 } });
        console.log(`reverted ${ra.modifiedCount} + ${rb.modifiedCount}`);
      }
      return;
    }

    if (PART.includes('b')) {
      const h = templateHash(ROOT);
      if (h !== HASH) throw new Error(`read.py PROMPT hashes to ${h}, not ${HASH}: refusing`);
      const ids = await db.collection('page_revisions').distinct('page_id', { run_id: { $in: [...GUARDED_RUNS] } });
      const filt = { 'ocr.source': 'ai', 'ocr.pipeline': GUARDED_LANE, 'ocr.engine.prompt.id': PROMPT_ID, 'ocr.engine.prompt.hash': null };
      const pages = await P.find({ id: { $in: ids }, ...filt }, { projection: { id: 1, book_id: 1 } }).toArray();
      const byBook = new Map();
      for (const p of pages) byBook.set(p.book_id, [...(byBook.get(p.book_id) || []), p.id]);
      console.log(`B: ${ids.length} pages in the lane's runs; ${pages.length} agy pages with no prompt hash on ${byBook.size} books (template hash ${h} verified)`);
      if (APPLY) {
        let n = 0;
        for (const [book_id, pids] of byBook) {
          await recordSweepAction(db, { sweep: RUN, book_id, action: 'set-ocr-prompt-hash', detail: { pages: pids.length, hash: HASH, prompt_id: PROMPT_ID, issue: 6740 } });
          const r = await P.updateMany({ id: { $in: pids }, ...filt }, { $set: { 'ocr.engine.prompt.hash': HASH,
            'ocr.engine.prompt.hash_backfill': { run: RUN, issue: 6740, at, how: 'sha256 of read.py PROMPT, first 16 hex (the lane template; flash.py recorded none)' } } });
          n += r.modifiedCount;
        }
        console.log(`B: WROTE ${n} prompt hashes`);
      }
    }

    if (PART.includes('a')) {
      // Driven from book_events, as backfill-ia-ocr-provenance.mjs is: `ocr.source` is unindexed on 'pages'.
      const bookIds = (await db.collection('book_events').distinct('book_id', { type: 'ia_ocr_ingest' })).slice(0, LIMIT);
      let books = 0, pages = 0, wrote = 0, noIa = 0, i = 0;
      const engines = {};
      for (const book_id of bookIds) {
        i++;
        const rows = await P.find({ book_id, 'ocr.source': 'ia_djvu', 'ocr.engine': { $exists: false } },
          { projection: { _id: 1, 'ocr.ia': 1, 'ocr.source_url': 1 } }).toArray();
        if (!rows.length) continue;
        const ops = [];
        for (const r of rows) {
          const eng = engineFromPage(r.ocr, iaEngine, at);
          if (!eng) { noIa++; continue; }
          engines[eng.model_label] = (engines[eng.model_label] || 0) + 1;
          ops.push({ updateOne: { filter: { _id: r._id, 'ocr.source': 'ia_djvu', 'ocr.engine': { $exists: false } }, update: { $set: { 'ocr.engine': eng } } } });
        }
        if (!ops.length) continue;
        books++; pages += ops.length;
        if (APPLY) {
          await recordSweepAction(db, { sweep: RUN, book_id, action: 'set-ocr-engine-ia', detail: { pages: ops.length, issue: 6740 } });
          for (let k = 0; k < ops.length; k += 500) wrote += (await P.bulkWrite(ops.slice(k, k + 500), { ordered: false })).modifiedCount;
        }
        if (i % 500 === 0) console.log(`  A: ${i}/${bookIds.length} books scanned, ${pages} pages${APPLY ? `, ${wrote} written` : ''}`);
      }
      console.log(`A: ${bookIds.length} ingested books; ${pages} ia_djvu pages on ${books} books lack ocr.engine; ${noIa} lack ocr.ia or source_url (left alone)`);
      console.log('A: engines', engines);
      if (APPLY) console.log(`A: WROTE ${wrote} engine blocks`);
    }
    if (!APPLY) console.log('\ndry run: nothing written (add --apply)');
  } finally {
    await mc.close();
  }
}

if (import.meta.url === `file://${process.argv[1]}`) main().catch((e) => { console.error(e); process.exit(1); });
