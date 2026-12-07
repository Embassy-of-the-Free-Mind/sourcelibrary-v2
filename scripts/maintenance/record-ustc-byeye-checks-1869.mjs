#!/usr/bin/env node
// PRIOR ART: scripts/lib/book-checks.mjs recordPageVerdicts() — the shared recorder for page verdicts; not used here
// because it always writes page_findings and a page outcome, which would make a catalogue read count as a clean TEXT
// read (error-zoo labels, QA coverage). recordBookCheck() is called directly instead. Existing callers (lane spot checks, shelf runs) feed it TEXT verdicts from their own
// result files; none reads the #1804 / #1869 imprint and USTC-edition reads, whose verdict is about the catalogue
// record, not the page text.
/**
 * Record the by-eye reads of the USTC pass as book_checks rows (#1869 step 4), so "who verified this book's imprint
 * or USTC number, and what did they see?" can be queried.
 *
 * READS: scripts/maintenance/ustc-byeye-reads-1869/{imprint,edition}.jsonl — one line per read: book_id, code (the
 *   read's case id), run_id, selection (random | picked), pages (page numbers the reader cited), page_verdict
 *   (show | caveat | fix), verdict (the method's own word), note (what the reader saw and what became of it).
 *   Methods: scripts/eval/methods/ustc-imprint-byeye.md and ustc-edition-byeye.md.
 * WRITES: book_checks, one row per (book, method, run), write-once; re-running inserts nothing new. reader_warning
 *   false and frame.subject 'catalogue': these rows derive no warning, are not listed on /book/<id>/checks and do not
 *   count as text checks (TEXT_CHECK_FILTER). No page_findings. Nothing else.
 *
 *   node --env-file=.env.production.local scripts/maintenance/record-ustc-byeye-checks-1869.mjs          # dry run
 *   node --env-file=.env.production.local scripts/maintenance/record-ustc-byeye-checks-1869.mjs --apply
 */
import { MongoClient } from 'mongodb';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { recordBookCheck, buildBookCheck, ensureBookCheckIndexes, pageProvenance, pageExposure } from '../lib/book-checks.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const DIR = join(HERE, 'ustc-byeye-reads-1869');
const APPLY = process.argv.includes('--apply');
const OPUS = { kind: 'model', model: 'opus', image_opened: true };
// When each run's answers were written (the answer files' timestamps).
const CHECKED_AT = {
  'ustc-dates-1869-blind-ab': '2026-12-05T10:07:00Z',
  'ustc-dates-1869-blind-year': '2026-12-05T10:10:00Z',
  'ustc-dates-1869-1829-confirm': '2026-12-05T10:13:00Z',
  'ustc-edition-pass-1804-read-stored': '2026-12-04T06:26:00Z',
  'ustc-edition-pass-1804-read-hidden': '2026-12-04T06:34:00Z',
  'ustc-edition-pass-1804-read-vis2': '2026-12-04T09:36:00Z',
  'ustc-edition-pass-1804-read-vis3': '2026-12-04T15:14:00Z',
  'ustc-edition-pass-1804-read-hidden2': '2026-12-04T15:15:00Z',
};
const SOURCES = [
  { file: 'imprint.jsonl', method_id: 'ustc-imprint-byeye', reader: { ...OPUS, via: 'claude-code-agent' } },
  { file: 'edition.jsonl', method_id: 'ustc-edition-byeye', reader: { ...OPUS, via: 'claude-p' } },
];

const mc = new MongoClient(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 60000 });
await mc.connect();
const db = mc.db('bookstore');
if (APPLY) await ensureBookCheckIndexes(db);
const totals = { rows: 0, inserted: 0, already: 0, failed: [] };
const byRun = {};

for (const src of SOURCES) {
  const reads = readFileSync(join(DIR, src.file), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  for (const r of reads) {
    const row = {
      book_id: r.book_id, checked_at: CHECKED_AT[r.run_id], method_id: src.method_id, method_version: '1', run_id: r.run_id,
      pages_read: r.pages, reader: src.reader, verdict: r.page_verdict, verdict_source: 'rule',
      evidence_path: `scripts/maintenance/ustc-byeye-reads-1869/${src.file}`, note: `${r.code}: ${r.note}`,
      text_provenance: await pageProvenance(db, r.book_id, r.pages),
      exposure: await pageExposure(db, r.book_id, r.pages),
      page_notes: r.pages.map((n) => ({ page_number: n, verdict: r.verdict, defects: [] })),
      // subject 'catalogue' keeps the row out of text-check counts and off the reader's checks page (TEXT_CHECK_FILTER).
      // No page_findings: the text was not judged, so the row must not read as "no serious errors on these pages".
      frame: { subject: 'catalogue', selection: r.selection, stratum: r.stratum, stages: ['other'], issue: '#1869', code: r.code },
      reader_warning: false,
    };
    try {
      if (!APPLY) { buildBookCheck(row); totals.rows++; }
      else {
        const out = await recordBookCheck(db, row);
        totals.rows++; out.inserted ? totals.inserted++ : totals.already++;
      }
      const k = `${src.method_id} ${r.run_id} ${r.page_verdict}`;
      byRun[k] = (byRun[k] ?? 0) + 1;
    } catch (e) { totals.failed.push({ code: r.code, book_id: r.book_id, error: e.message }); }
  }
}
console.log(`${APPLY ? 'APPLIED' : 'DRY RUN'}: rows ${totals.rows}, inserted ${totals.inserted}, already ${totals.already}, failed ${totals.failed.length}`);
for (const [k, n] of Object.entries(byRun).sort()) console.log(`  ${k.padEnd(70)} ${n}`);
for (const f of totals.failed) console.log('  failed:', JSON.stringify(f));
await mc.close();
