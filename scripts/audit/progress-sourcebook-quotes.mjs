#!/usr/bin/env node
// PRIOR ART: scripts/audit/summary-quote-spread.mjs — checks AI summaries' quotes, not an authored data file; scripts/audit/english-served-divergence.mjs — compares served English to stored, not a quote list. None checks src/content/progress-sourcebook.json.
//
// Check every passage of the progress sourcebook (/progress, #2113) against the text its page serves today:
// the `english` must still be on the page (the translation, or the transcription on an English leaf), and the
// `original` must still be in the transcription. Read-only: one GET of /api/books/<id>/quote per passage.
// A failure means the page's text changed after the passage was checked (a re-read, a correction): re-check that
// passage against its page image and update the data file.
//
//   SL_API_KEY=… node scripts/audit/progress-sourcebook-quotes.mjs   # exit 1 if any passage no longer matches
// The key is required: without it the quote API serves a shortened page text, and most passages would read as gone.
import { readFileSync } from 'node:fs';

const FILE = new URL('../../src/content/progress-sourcebook.json', import.meta.url);
const { passages } = JSON.parse(readFileSync(FILE, 'utf8'));
if (!process.env.SL_API_KEY) {
  console.error('progress-sourcebook-quotes: set SL_API_KEY (the internal key). Without it the quote API shortens page text and the check would report false failures.');
  process.exit(2);
}
const headers = { Authorization: `Bearer ${process.env.SL_API_KEY}` };

// The data file joins line-end hyphens and collapses whitespace; compare on the same terms. Zero-width provenance
// marks (#3850), mark-up tags and italic asterisks are not words. Printed section numbers inside a sentence ("Περὶ 16 δὲ")
// are dropped from a display span, so a bare number between words is ignored too.
const norm = (s) => String(s ?? '')
  .replace(/[\u200b-\u200d\u2060\ufeff]/g, '')
  .replace(/<[^>]+>/g, '')
  .replace(/\*/g, '')
  .replace(/[-=^]\s*\n\s*/g, '')
  .replace(/\s+/g, ' ')
  .replace(/ ([,;:.])/g, '$1')
  .replace(/ \d{1,3}(?= )/g, '')
  .trim();

let failed = 0;
for (const p of passages) {
  const res = await fetch(`https://sourcelibrary.org/api/books/${p.book_id}/quote?page=${p.page}`, { headers });
  if (!res.ok) { failed++; console.log(`FAIL ${p.author} p.${p.page}: quote API ${res.status}`); continue; }
  const { quote } = await res.json();
  const english = norm(p.english_original ? quote.original : quote.translation);
  const okE = english.includes(norm(p.english));
  const okO = !p.original || norm(quote.original).includes(norm(p.original));
  if (!okE || !okO) {
    failed++;
    console.log(`FAIL ${p.author}, ${p.work} p.${p.page}: ${okE ? '' : 'english no longer on the page '}${okO ? '' : 'original no longer in the transcription'}`);
  }
}
console.log(`${passages.length} passages, ${failed} failing`);
process.exit(failed ? 1 : 0);
