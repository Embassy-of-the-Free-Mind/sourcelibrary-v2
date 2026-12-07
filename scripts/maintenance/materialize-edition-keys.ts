/**
 * materialize-edition-keys — write the edition layer onto `books`.
 *
 * Workstream A of #3258 / step 3 of #3102. Computes `edition_key`,
 * `edition_key_quality` and `edition_external_ids` from the canonical builder in
 * `src/lib/edition-key.ts` (single source of truth — do not reimplement the key
 * here; three divergent private copies is the problem this layer removes).
 *
 * Dry-run by DEFAULT. Nothing is written without `--apply`, and `--apply` takes
 * a backup of every field it is about to overwrite first, so `--restore` can put
 * the collection back exactly as it was.
 *
 *   DOTENV_CONFIG_PATH=.env.production.local npx tsx -r dotenv/config \
 *     scripts/maintenance/materialize-edition-keys.ts [flags]
 *
 * or, from a checkout with the env sourced:
 *
 *   set -a; source .env.production.local; set +a
 *   npx tsx scripts/maintenance/materialize-edition-keys.ts            # dry run + report
 *   npx tsx scripts/maintenance/materialize-edition-keys.ts --apply
 *   npx tsx scripts/maintenance/materialize-edition-keys.ts --restore=<backup.jsonl>
 *   npx tsx scripts/maintenance/materialize-edition-keys.ts --clear --apply
 *
 * Flags:
 *   --apply            actually write (default: report only)
 *   --clear            $unset the three fields instead of computing them
 *   --restore=PATH     replay a backup file written by a previous --apply
 *   --limit=N          only process the first N books (smoke test)
 *   --book-id=ID       only this book: restamp one record after a catalogue correction
 *                      (the cluster report then covers that one book, not the corpus)
 *   --ids-file=PATH    only the books whose `id` is listed in PATH, one per line
 *                      (ustc-edition-link.mjs apply stamps the books it just linked)
 *   --collection=NAME  `books` (default) or `books_warehouse`. The import gate
 *                      reads keys from both, so a builder change re-stamps both.
 *   --out=PATH         where to write the cluster report (default scripts/output/)
 *   --json             machine-readable summary on stdout
 */
import { MongoClient, type AnyBulkWriteOperation, type Collection, type Document } from 'mongodb';
import { createWriteStream, existsSync, mkdirSync, readFileSync } from 'fs';
import { dirname, join } from 'path';
import { buildEditionKey, ustcEditionLink, type EditionKeyQuality, type UstcInput } from '../../src/lib/edition-key';

const argv = process.argv.slice(2);
const has = (f: string) => argv.includes(f);
const val = (f: string) => argv.find((a) => a.startsWith(`${f}=`))?.split('=').slice(1).join('=');

const APPLY = has('--apply');
const CLEAR = has('--clear');
const RESTORE = val('--restore');
const LIMIT = val('--limit') ? parseInt(val('--limit')!, 10) : 0;
const JSON_OUT = has('--json');
const BOOK_ID = val('--book-id');
const IDS_FILE = val('--ids-file');
const COLLECTION = val('--collection') || 'books';
if (!['books', 'books_warehouse'].includes(COLLECTION)) {
  console.error(`--collection must be books or books_warehouse, got "${COLLECTION}"`);
  process.exit(1);
}

const OUT_DIR = join(process.cwd(), 'scripts/output');
const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');

const log = (...a: unknown[]) => { if (!JSON_OUT) console.log(...a); };

/**
 * Fields this script owns. Backup and --clear must stay in sync with this list.
 * Of `edition_external_ids` it owns only the three USTC keys: the object also
 * holds numbers other writers put there (vd16 / vd17 / vd18 on 36,000 books,
 * alden, sabin, istc), and setting or unsetting the whole object erased them.
 */
const USTC_KEYS = ['ustc', 'ustc_scope', 'ustc_reason'] as const;
const OWNED_FIELDS = ['edition_key', 'edition_key_quality', ...USTC_KEYS.map((k) => `edition_external_ids.${k}`)] as const;

interface BookRow extends UstcInput {
  id?: string;
  _id: unknown;
  slug?: string;
  visible?: boolean;
  edition_key?: string | null;
  edition_key_quality?: string | null;
  edition_external_ids?: Record<string, unknown> | null;
}

async function main() {
  const uri = process.env.MONGODB_URI;
  if (!uri) { console.error('MONGODB_URI not set'); process.exit(1); }
  const client = new MongoClient(uri);
  await client.connect();
  const db = client.db(process.env.MONGODB_DB || 'bookstore');
  const books = db.collection(COLLECTION);

  if (RESTORE) { await restore(books, RESTORE); await client.close(); return; }

  // Artworks have their own sha1/CLIP identity lane — they are not editions.
  const scope: Document = { content_type: { $ne: 'artwork' } };
  if (BOOK_ID) scope.id = BOOK_ID;
  if (IDS_FILE) {
    if (BOOK_ID) { console.error('--ids-file and --book-id are exclusive'); process.exit(1); }
    const ids = readFileSync(IDS_FILE, 'utf8').split('\n').map((l) => l.trim()).filter(Boolean);
    if (!ids.length) { console.error(`--ids-file ${IDS_FILE} lists no ids`); process.exit(1); }
    scope.id = { $in: ids };
  }

  if (CLEAR && (BOOK_ID || IDS_FILE)) {
    console.error('--clear ignores --book-id and --ids-file and would clear every book; run them separately');
    process.exit(1);
  }
  if (CLEAR) {
    if (!APPLY) {
      const n = await books.countDocuments({ edition_key: { $exists: true } });
      log(`--clear dry run: would $unset ${OWNED_FIELDS.join(', ')} on ${n} books. Re-run with --apply.`);
      await client.close();
      return;
    }
    const unset = Object.fromEntries(OWNED_FIELDS.map((f) => [f, '']));
    const r = await books.updateMany({ edition_key: { $exists: true } }, { $unset: unset });
    log(`cleared edition fields on ${r.modifiedCount} books`);
    await client.close();
    return;
  }

  const cursor = books.find(scope, {
    projection: {
      id: 1, slug: 1, title: 1, display_title: 1, author: 1, year: 1, published: 1,
      visible: 1, ustc_id: 1, 'ustc_match.ustc_year': 1, 'ustc_match.confidence': 1, 'ustc_match.imprint_check': 1,
      edition_key: 1, edition_key_quality: 1, edition_external_ids: 1,
    },
  }).batchSize(1000);
  if (LIMIT) cursor.limit(LIMIT);

  // ---- pass 1: compute -----------------------------------------------------
  const quality: Record<string, number> = { full: 0, 'no-year': 0, 'no-author': 0, 'title-only': 0 };
  const unkeyable: Record<string, number> = {};
  const ustcScope: Record<string, number> = { edition: 0, unverified: 0 };
  const clusters = new Map<string, { ids: string[]; visible: number; quality: EditionKeyQuality }>();

  let scanned = 0;
  let keyed = 0;
  let unchanged = 0;
  const ops: AnyBulkWriteOperation<Document>[] = [];
  const backupRows: string[] = [];

  for await (const raw of cursor) {
    const b = raw as unknown as BookRow;
    scanned++;
    const id = b.id || String(b._id);

    const built = buildEditionKey(b);
    const link = ustcEditionLink(b);
    if (link) ustcScope[link.scope]++;

    if (!built.key) {
      unkeyable[built.reason || 'unknown'] = (unkeyable[built.reason || 'unknown'] || 0) + 1;
    } else {
      keyed++;
      quality[built.quality!]++;
      const c = clusters.get(built.key);
      if (c) { c.ids.push(id); if (b.visible) c.visible++; }
      else clusters.set(built.key, { ids: [id], visible: b.visible ? 1 : 0, quality: built.quality! });
    }

    // Only touch documents whose stored value actually differs — a no-op
    // bulkWrite over 100k docs is pure churn, and modifiedCount is how we
    // verify the run did what it claims. One asymmetry: an ABSENT field is
    // never "unchanged", even when the computed value is null — the convention
    // (src/lib/identity-fields.ts) is field-absent = never computed, field-null
    // = computed-and-unkeyable, and the identity worker's queue query depends
    // on unkeyable books getting their explicit null stamped exactly once.
    const hasField = Object.prototype.hasOwnProperty.call(raw, 'edition_key');
    // Only the three USTC keys are compared and written; every other key in the object is another writer's.
    const nextUstc: Record<string, string | null> = { ustc: link?.ustc ?? null, ustc_scope: link?.scope ?? null, ustc_reason: link?.reason ?? null };
    const sameKey = (b.edition_key ?? null) === built.key;
    const sameQuality = (b.edition_key_quality ?? null) === (built.quality ?? null);
    const sameExternal = USTC_KEYS.every((k) => ((b.edition_external_ids?.[k] as string | undefined) ?? null) === nextUstc[k]);
    if (hasField && sameKey && sameQuality && sameExternal) { unchanged++; continue; }

    if (APPLY) {
      backupRows.push(JSON.stringify({
        id,
        edition_key: b.edition_key ?? null,
        edition_key_quality: b.edition_key_quality ?? null,
        edition_external_ids: b.edition_external_ids ?? null,
      }));
      const set: Document = { edition_key: built.key, edition_key_quality: built.quality };
      const unset: Document = {};
      if (b.edition_external_ids === null && link) {
        // Mongo cannot set a dotted key under a null parent; a null object holds nothing to lose.
        set.edition_external_ids = { ustc: link.ustc, ustc_scope: link.scope, ustc_reason: link.reason };
      } else {
        for (const k of USTC_KEYS) {
          if (nextUstc[k] != null) set[`edition_external_ids.${k}`] = nextUstc[k];
          else if (b.edition_external_ids?.[k] != null) unset[`edition_external_ids.${k}`] = '';
        }
      }
      ops.push({
        updateOne: {
          filter: { _id: b._id as never },
          update: Object.keys(unset).length ? { $set: set, $unset: unset } : { $set: set },
        },
      });
    }
  }

  // ---- pass 2: what the clusters look like --------------------------------
  let multi = 0, multiVisible = 0, extraVisibleCopies = 0, multiFullQuality = 0;
  const biggest: { key: string; n: number; visible: number; quality: string }[] = [];
  for (const [key, c] of clusters) {
    if (c.ids.length < 2) continue;
    multi++;
    if (c.quality === 'full') multiFullQuality++;
    if (c.visible >= 2) { multiVisible++; extraVisibleCopies += c.visible - 1; }
    biggest.push({ key, n: c.ids.length, visible: c.visible, quality: c.quality });
  }
  biggest.sort((a, b) => b.n - a.n);

  const summary = {
    date: stamp,
    applied: APPLY,
    scanned,
    keyed,
    unkeyable,
    unchanged,
    quality,
    ustcScope,
    distinctKeys: clusters.size,
    clustersGe2: multi,
    clustersGe2FullQuality: multiFullQuality,
    bothVisibleClusters: multiVisible,
    extraVisibleCopies,
    written: 0,
  };

  // ---- write ---------------------------------------------------------------
  if (APPLY && ops.length) {
    if (!existsSync(OUT_DIR)) mkdirSync(OUT_DIR, { recursive: true });
    const backupPath = join(OUT_DIR, `edition-key-backup-${COLLECTION}-${stamp}.jsonl`);
    const bs = createWriteStream(backupPath);
    for (const r of backupRows) bs.write(r + '\n');
    await new Promise((res) => bs.end(res));
    log(`backup (${backupRows.length} rows) -> ${backupPath}`);

    for (let i = 0; i < ops.length; i += 1000) {
      const r = await books.bulkWrite(ops.slice(i, i + 1000), { ordered: false });
      summary.written += r.modifiedCount;
      log(`  wrote ${summary.written}/${ops.length}`);
    }

    await books.createIndex({ edition_key: 1 });
    await books.createIndex({ edition_key: 1, visible: 1 });
    log('indexes ensured on edition_key');
  }

  // ---- report --------------------------------------------------------------
  const outPath = val('--out') || join(OUT_DIR, `edition-key-clusters-${COLLECTION}-${stamp}.json`);
  if (!existsSync(dirname(outPath))) mkdirSync(dirname(outPath), { recursive: true });
  const report = {
    summary,
    largestClusters: biggest.slice(0, 40),
    bothVisibleClusters: [...clusters.entries()]
      .filter(([, c]) => c.visible >= 2)
      .map(([key, c]) => ({ key, quality: c.quality, ids: c.ids })),
  };
  const rs = createWriteStream(outPath);
  rs.write(JSON.stringify(report, null, 2));
  await new Promise((res) => rs.end(res));

  if (JSON_OUT) {
    console.log(JSON.stringify(summary));
  } else {
    console.log('');
    console.log(`edition_key materialization — ${COLLECTION} — ${stamp} ${APPLY ? '(APPLIED)' : '(dry run)'}`);
    console.log(`  scanned:        ${scanned}`);
    console.log(`  keyed:          ${keyed}  (unkeyable: ${JSON.stringify(unkeyable)})`);
    console.log(`  quality:        ${JSON.stringify(quality)}`);
    console.log(`  distinct keys:  ${clusters.size}`);
    console.log(`  clusters >=2:   ${multi}  (${multiFullQuality} at full quality)`);
    console.log(`  both-visible:   ${multiVisible} clusters, +${extraVisibleCopies} extra visible copies`);
    console.log(`                  (duplicate-integrity-check.mjs baseline: 296 / +340 on 2026-07-19)`);
    console.log(`  USTC links:     ${ustcScope.edition} edition-authority, ${ustcScope.unverified} unverified`);
    console.log(`  already correct: ${unchanged}`);
    if (APPLY) console.log(`  WRITTEN:        ${summary.written}`);
    else console.log(`  would write:    ${ops.length === 0 ? scanned - unchanged : ops.length} (re-run with --apply)`);
    console.log(`  report ->       ${outPath}`);
  }

  await client.close();
}

async function restore(books: Collection<Document>, path: string) {
  const lines = readFileSync(path, 'utf8').split('\n').filter(Boolean);
  const ops: AnyBulkWriteOperation<Document>[] = [];
  for (const line of lines) {
    const row = JSON.parse(line) as Record<string, unknown> & { id: string };
    const set: Document = {};
    const unset: Document = {};
    // A backup row holds the whole `edition_external_ids` object as it was; only the USTC keys go back.
    const ext = (row.edition_external_ids ?? null) as Record<string, unknown> | null;
    const before = (f: string) => (f.startsWith('edition_external_ids.') ? ext?.[f.slice('edition_external_ids.'.length)] : row[f]);
    for (const f of OWNED_FIELDS) {
      if (before(f) == null) unset[f] = '';
      else set[f] = before(f);
    }
    ops.push({
      updateOne: {
        filter: { id: row.id },
        update: Object.keys(set).length ? { $set: set, $unset: unset } : { $unset: unset },
      },
    });
  }
  // Mongo cannot $set a dotted key under a null parent, and one such row would fail its whole batch.
  // A null object holds nothing, so remove it first (0 books had one on 2026-12-03).
  const ids = lines.map((l) => (JSON.parse(l) as { id: string }).id);
  for (let i = 0; i < ids.length; i += 1000) {
    await books.updateMany({ id: { $in: ids.slice(i, i + 1000) }, edition_external_ids: null }, { $unset: { edition_external_ids: '' } });
  }
  let restored = 0;
  for (let i = 0; i < ops.length; i += 1000) {
    const r = await books.bulkWrite(ops.slice(i, i + 1000), { ordered: false });
    restored += r.modifiedCount;
  }
  console.log(`restored ${restored} of ${lines.length} rows from ${path}`);
}

main().catch((e) => { console.error(e); process.exit(1); });
