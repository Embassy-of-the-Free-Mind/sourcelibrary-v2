#!/usr/bin/env node
// PRIOR ART: scripts/maintenance/backfill-book-checks.mjs creates book_checks rows from old evidence files and fills
// page_findings with attachPageFindings(); it never adds what wrote each page. The rows' own text_provenance (written at
// check time by judgedProvenance) holds the model ids and the hashes of the judged text, but not the grade, the
// correction passes, the image provider or the script that #581 compares by. scripts/audit/provenance-grades.mjs is the
// #201 grader, reused here (gradeField), not restated.
/**
 * backfill-page-provenance-581 — add frame.page_provenance (v3 #581 item 2) to the paired-fifths uniform rows that were
 * written before recordPageVerdicts() recorded it.
 *
 * For each page a row read, the provenance is taken as of the check:
 *   - the live page's transcription and English are hashed and compared with the hashes of the text the reader was given
 *     (text_provenance[].ocr_hash / translation_hash, 'judged text'). Equal: the page still holds the judged text, so its
 *     stored record is the record at the check, and pageProvenanceEntry() reads it (as_of 'backfill');
 *   - different, or no judged hashes on the row: `unknown — rewritten after check`. Never guessed;
 *   - the model ids must also agree with the ones text_provenance recorded at the check; when they do not, unknown.
 * Pages written before 28 Sep count as a model only when the page itself names its writer (#201 grade recorded,
 * recorded on page, imported or human); inferred and not-recorded grades are unknown (fieldAttribution).
 *
 * Read-only by default: prints known/unknown counts per field and reason. --apply writes with attachPageProvenance()
 * (write-once: a row that has page_provenance is left alone). This is a write to rows the quality-sample snapshot cron
 * reads (scripts/audit/quality-sample-snapshot.mjs, daily on l7a): its next run uses them.
 *
 *   node --env-file=/root/sourcelibrary/.env.production.local scripts/maintenance/backfill-page-provenance-581.mjs [--apply] [--out=FILE.jsonl]
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { withMongo } from '../lib/mongo.mjs';
import { contentHash } from '../lib/write-provenance.mjs';
import { PAGE_PROVENANCE_PROJECTION, attachPageProvenance, loadProvenanceDeps, pageProvenanceEntry, unknownProvenance } from '../lib/book-checks.mjs';

const APPLY = process.argv.includes('--apply');
const arg = (n) => process.argv.find((a) => a.startsWith(`--${n}=`))?.split('=').slice(1).join('=');
const METHOD_ID = 'paired-fifths-check';

/**
 * The entry for one page of a row, or the reason it is unknown. tp: the row's text_provenance entry for the page; page:
 * the live page (with text); deps: loadProvenanceDeps().
 */
export function backfillEntry(tp, page, image_provider, deps) {
  const unk = (why) => unknownProvenance(tp.page_number, tp.page_id ?? page?.id, why, { image_provider, as_of: 'backfill' });
  if (!page) return unk('unknown — no page record now');
  if (tp.changed_since_check === true) return unk('unknown — rewritten before the row was written');
  if (tp.hash_of !== 'judged text' || !tp.ocr_hash || !tp.translation_hash) return unk('unknown — the row kept no hash of the judged text');
  if (contentHash(page.ocr?.data ?? '') !== tp.ocr_hash || contentHash(page.translation?.data ?? '') !== tp.translation_hash) return unk('unknown — rewritten after check');
  const e = pageProvenanceEntry(page, { image_provider, as_of: 'backfill' }, deps);
  // The text is unchanged; its record must be too. A model id that moved without the text is not trusted.
  const same = (a, b) => (a ?? null) === (b ?? null);
  if (!same(page.ocr?.model ?? (page.ocr?.source ? `source:${page.ocr.source}` : null), tp.ocr_model) || !same(page.translation?.model, tp.translation_model)) {
    return unk('unknown — the page record changed since the check without its text');
  }
  return e;
}

async function main() {
  const deps = await loadProvenanceDeps();
  const out = arg('out') ?? path.join(process.env.JOB_SCRATCH || process.env.TMPDIR || '/tmp', 'page-provenance-581.jsonl');
  const tally = { rows: 0, pages: 0, attached: 0, already: 0, ocr: { known: 0, unknown: 0 }, translation: { known: 0, unknown: 0, none: 0 }, reasons: {}, grades: {} };
  const bump = (o, k) => { o[k] = (o[k] ?? 0) + 1; };
  const lines = [];
  await withMongo(async (db) => {
    const rows = await db.collection('book_checks').find({ method_id: METHOD_ID, 'frame.stratum': 'uniform', 'frame.page_provenance': { $exists: false } },
      { projection: { _id: 0, book_id: 1, method_id: 1, run_id: 1, checked_at: 1, text_provenance: 1 } }).toArray();
    const bookIds = [...new Set(rows.map((r) => r.book_id))];
    const providers = new Map();
    for (const b of await db.collection('books').find({ $or: [{ id: { $in: bookIds } }, { _id: { $in: bookIds } }] }, { projection: { _id: 1, id: 1, 'image_source.provider': 1 } }).toArray()) {
      for (const k of [b.id, String(b._id)]) if (k && !providers.has(k)) providers.set(k, b.image_source?.provider ?? null);
    }
    for (const r of rows) {
      tally.rows++;
      const ids = r.text_provenance.map((t) => t.page_id).filter(Boolean);
      const pages = new Map((await db.collection('pages').find({ id: { $in: ids } }, { projection: { _id: 0, id: 1, page_number: 1, 'translation.text': 1, ...PAGE_PROVENANCE_PROJECTION } }).toArray()).map((p) => [p.id, p]));
      const page_provenance = r.text_provenance.map((tp) => backfillEntry(tp, pages.get(tp.page_id), providers.get(r.book_id) ?? null, deps));
      for (const e of page_provenance) {
        tally.pages++;
        tally.ocr[e.ocr.known ? 'known' : 'unknown']++;
        if (!e.ocr.known) bump(tally.reasons, `ocr: ${e.ocr.unknown_reason}`);
        if (e.ocr.grade) bump(tally.grades, `ocr ${e.ocr.grade}`);
        if (!e.translation) tally.translation.none++;
        else {
          tally.translation[e.translation.known ? 'known' : 'unknown']++;
          if (!e.translation.known) bump(tally.reasons, `translation: ${e.translation.unknown_reason}`);
          if (e.translation.grade) bump(tally.grades, `translation ${e.translation.grade}`);
        }
      }
      lines.push(JSON.stringify({ book_id: r.book_id, run_id: r.run_id, page_provenance }));
      if (APPLY) {
        const a = await attachPageProvenance(db, { book_id: r.book_id, method_id: r.method_id, run_id: r.run_id, page_provenance });
        if (a.attached) tally.attached++; else tally.already++;
      }
    }
  }, { noTimeout: true });
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, lines.join('\n') + '\n');
  console.log(JSON.stringify(tally, null, 1));
  console.log(`${APPLY ? 'APPLIED' : 'dry run'}: ${tally.rows} rows, ${tally.pages} pages; entries in ${out}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main().catch((e) => { console.error(e); process.exit(1); });
