// PRIOR ART: src/app/api/books/[id]/visibility route (single book, admin session, no batch entry point from a worker) and
// scripts/maintenance/hold-pipeline-books.mjs (lifts the hold, never touches visibility). This is the visibility half of
// the Korean hanmun print release (#845, job kor-release-845), run per book after write.mjs and the hold release.
//
//   node --env-file=/root/sourcelibrary/.env.production.local scripts/workers/kor-print-845/publish.mjs <bookId>... [--apply]
// Dry run unless --apply.
//
// Per book, refuses unless: the book is not public yet, no pipeline hold remains, pages_count > 0 and pages_ocr > 0
// (the canonical live filter is visible:true && pages_count>0), and hidden_reason is absent or not rights-class
// (/copyright|takedown|dmca/i: never unhide those). Then ONE update sets visible:true and hidden:false and unsets
// hidden_reason (visibility-and-stats.md: opposites together, the reason unset in the same update), conditioned on the
// state just read; one sweep_log row and one book_events row. The text carries the machine-draft label in
// ocr.input.label (write.mjs), which the reader shows as a draft.
import { withMongo } from '../../lib/mongo.mjs';
import { recordSweepAction } from '../../lib/sweep-log.mjs';

const APPLY = process.argv.includes('--apply');
const ids = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const RIGHTS = /copyright|takedown|dmca/i;
const LANE = 'kor-print-845';

export function refuseReason(b) {
  if (!b) return 'book_missing';
  if (b.visible === true) return 'already_visible';
  if (b.pipeline_auto?.hold || b.pipeline_auto?.status === 'held' || b.pipeline_auto?.held) return 'still_held';
  if (!(b.pages_count > 0)) return 'no_pages';
  if (!(b.pages_ocr > 0)) return 'no_ocr';
  if (b.hidden_reason && RIGHTS.test(String(b.hidden_reason))) return 'rights_hidden';
  return null;
}

async function main() {
  if (!ids.length) { console.error('usage: publish.mjs <bookId>... [--apply]'); process.exit(2); }
  const now = new Date();
  await withMongo(async (db) => {
    const B = db.collection('books');
    for (const id of ids) {
      const b = await B.findOne({ id }, { projection: { id: 1, title: 1, visible: 1, hidden: 1, hidden_reason: 1, pages_count: 1, pages_ocr: 1, pipeline_auto: 1 } });
      const why = refuseReason(b);
      if (why) { console.log(`refused ${id} ${why}`); continue; }
      if (!APPLY) { console.log(`would publish ${id} (${b.pages_ocr}/${b.pages_count} pages OCR, hidden_reason=${b.hidden_reason ?? '-'}) | ${String(b.title).slice(0, 50)}`); continue; }
      const r = await B.updateOne(
        { id, visible: { $ne: true }, 'pipeline_auto.hold': { $exists: false } },
        { $set: { visible: true, hidden: false, updated_at: now }, $unset: { hidden_reason: '' } },
      );
      if (!r.modifiedCount) { console.log(`refused ${id} changed_under_us`); continue; }
      const detail = { issue: 845, prior: { visible: b.visible ?? null, hidden: b.hidden ?? null, hidden_reason: b.hidden_reason ?? null }, pages_ocr: b.pages_ocr, pages_count: b.pages_count, label: 'machine-draft' };
      await recordSweepAction(db, { sweep: LANE, book_id: id, action: 'made_visible', detail });
      await db.collection('book_events').insertOne({ book_id: id, type: 'visibility_changed', at: now, source: LANE, details: { visible: true, ...detail } });
      console.log(`published ${id} | ${String(b.title).slice(0, 50)}`);
    }
  });
}

const MAIN = import.meta.url === `file://${process.argv[1]}`;
if (MAIN) main().catch((e) => { console.error(e); process.exit(1); });
