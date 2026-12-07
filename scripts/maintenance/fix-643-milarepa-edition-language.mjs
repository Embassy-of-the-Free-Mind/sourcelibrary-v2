#!/usr/bin/env node
/**
 * PRIOR ART: `fix-7537-julien-laozi-edition-language.mjs` made this same kind of correction
 * (an edition catalogued in its SOURCE language) for one record, and its writes are copied
 * here; it carries a fixed id and a French target. `relabel-language-4884.mjs` proposes
 * relabels from a paid page read over candidates whose SCRIPT disagrees with the label; this
 * book was not in its candidate set and needs no read, the evidence below is already held.
 *
 * "Tibet's Great Yogi Milarepa" (id 699249bca2d53df4853bf2a0) is Kazi Dawa-Samdup's English
 * translation of the Jetsün-Kahbum, edited by W. Y. Evans-Wentz. It was catalogued
 * `language: Tibetan`, so it stood in the Tibetan filter and its cards said "Tibetan". The
 * rest of the record was already right: `text_role: modern-translation`,
 * `original_language: Tibetan`, `is_translation: true`. Only the edition's own language was
 * wrong, and `language_review: true` had been set with nothing acting on it.
 *
 * Evidence, 2026-11-20 (language-fields.md asks for two instruments and a reading):
 *   1. Page tags: 318 of 319 transcribed pages are tagged English, 1 "English, Greek".
 *   2. Characters across those pages: 576,345 Latin letters, 0 Tibetan-script characters.
 *   3. By eye: page images 7 (title page, "A BIOGRAPHY FROM THE TIBETAN … ACCORDING TO THE
 *      LATE LĀMA KAZI DAWA-SAMDUP'S ENGLISH RENDERING") and 8 (imprint page), both English.
 *
 * NOT changed: `original_language`, `text_role`, `is_translation` (already correct), and
 * `published`. The scan's imprint page reads "Second edition, 1951 … This reprint, 1971"
 * while the record says 1928; that is recorded on #643 and left for a person.
 *
 * WHAT READS THIS: `language` feeds every language filter and the cards;
 * sync-books-catalog.mjs carries it to Supabase on its next incremental run, which is why
 * updated_at is bumped. Both model routers read `books.language`: as English the book stops
 * being a candidate for translation into English, which is correct, it is already English.
 * Nothing re-OCRs on this change.
 *
 * Usage: node --env-file=.env.production.local scripts/maintenance/fix-643-milarepa-edition-language.mjs [--apply]
 */
import { MongoClient } from 'mongodb';
import { recordSweepAction } from '../lib/sweep-log.mjs';

const APPLY = process.argv.includes('--apply');
// Looked up by `id`, not `_id`: this record's `_id` was re-minted (book-deletion-and-identity.md).
const BOOK_ID = '699249bca2d53df4853bf2a0';
const SET = {
  language: 'English',
  languages: ['English'],
  language_multi: false,
  language_review: false,
};

const uri = process.env.MONGODB_URI;
if (!uri) { console.error('MONGODB_URI is not set.'); process.exit(1); }
const mc = new MongoClient(uri);
await mc.connect();
const db = mc.db('bookstore');
const B = db.collection('books');

const fields = Object.fromEntries(
  [...Object.keys(SET), 'id', 'title', 'original_language', 'text_role', 'is_translation', 'is_first_translation', 'field_provenance.language']
    .map((k) => [k, 1]),
);
const before = await B.findOne({ id: BOOK_ID }, { projection: fields });
if (!before) { console.error('Not found.'); await mc.close(); process.exit(1); }
console.log(JSON.stringify({ title: before.title, original_language: before.original_language, text_role: before.text_role, is_first_translation: before.is_first_translation }));

// Only while it holds the value being corrected, so a later hand fix is never overwritten.
if (before.language !== 'Tibetan') {
  console.log(`SKIP: language is "${before.language}", expected "Tibetan".`);
  await mc.close();
  process.exit(0);
}
for (const [k, v] of Object.entries(SET)) console.log(`  ${k}: ${JSON.stringify(before[k])} -> ${JSON.stringify(v)}`);

if (!APPLY) {
  console.log('Dry run. Pass --apply to write.');
} else {
  const r = await B.updateOne({ id: BOOK_ID, language: 'Tibetan' }, {
    $set: {
      ...SET,
      updated_at: new Date(),
      'field_provenance.language': {
        source: 'manual',
        value: 'English',
        previous_value: before.language,
        confidence: 'high',
        chosen_from: 'ocr_page_language_declaration',
        claims: [
          { source: 'ocr_page_language_declaration', value: 'English', detail: '318 of 319 transcribed pages' },
          { source: 'catalogue', value: 'Tibetan' },
        ],
        issue: 643,
        note: 'English translation from the Tibetan: 318 of 319 page tags English, 0 Tibetan-script characters, title page read by eye.',
        script: 'fix-643-milarepa-edition-language.mjs',
        date: new Date().toISOString(),
      },
    },
  });
  await recordSweepAction(db, {
    sweep: 'fix-643-milarepa-edition-language',
    book_id: BOOK_ID,
    action: 'language-relabelled-from-page-evidence',
    detail: { issue: 643, before },
  });
  const after = await B.findOne({ id: BOOK_ID }, { projection: fields });
  console.log('modified', r.modifiedCount, 'read back', JSON.stringify(after));
}
await mc.close();
