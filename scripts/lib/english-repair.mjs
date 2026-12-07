// PRIOR ART: scripts/eval/english-repair-342/repair.mjs — arm D's prompt (blind review), measured in the 2026-11-14 test;
// moved here unchanged so the lane and the test send the same words. The guards are the ones step 1 of #342's
// 2026-11-15 plan chose by eye ($JOB_SCRATCH/s1/guard.py, a Python prototype over the 199 D outputs); nothing in
// scripts/lib measured an English edit against its own source (write-text-guard.mjs, page-integrity.mjs copiesPrintedEnglish
// and the door's echo tier ask other questions: a cut text, printed English handed back, a neighbour's page).
/**
 * English repair (#342): a second pass over a page's STORED English against the page image and the CURRENT
 * transcription, told to correct what is wrong and leave the rest alone (the 2026-11-14 test's arm D, "blind review":
 * no findings are shown to it). Shared by scripts/eval/english-repair-342/repair.mjs and scripts/batch/english-repair-lane.mjs.
 *
 * THE GUARDS (repairGuard), each measured on the test's 199 D outputs (scripts/eval/experiments/2026-11-29-english-repair-checks-342.md):
 *   source overlap  the share of the output's character 4-grams that are also in the transcription (tags stripped,
 *                   lowercased, whitespace collapsed), minus the same share for the stored English. Over 0.3: refused.
 *                   The two real failures by eye returned the French / Latin source untranslated (rises 0.71, 0.70);
 *                   the third over 0.3 was chatter (0.52); the highest real translation rose 0.19.
 *   new tags        a tag name neither the stored English nor the transcription carries, outside the marks a review may
 *                   add (unclear, term, gloss, column-break, and page furniture: page-num, header, sig, footer, catchword): refused (a reply that is not a page's English). Tags the
 *                   transcription has (<page-num>, <header>, <sig> restored from it) are allowed: 29 of the 199 D outputs did that.
 *   unchanged       under 1% of words changed: not written (18 of 100 clean D outputs were byte-identical to the
 *                   stored English; a write would only churn revisions).
 *   chatter         cli-chatter.mjs cliChatterReason.
 * A cap on the share of words changed was tested and rejected: above 30% it stops 22 flagged pages, 21 of them judged
 * better. The door (translate-core writePageTranslation) runs its own refusals after these.
 */
import { TRANSLATION_SENTINEL_INSTRUCTION, cliChatterReason } from './cli-chatter.mjs';
import { stripMarkupTags } from './strip-markup-tags.mjs';
import { AGY_BULK_MODEL } from './agy-bulk-model.mjs';

/** The English the reader is served, without the page's <summary>/<keywords> (an index field, not the page's text). */
export const body = (t) => String(t || '').replace(/<summary>[\s\S]*?<\/summary>/g, '').replace(/<keywords>[\s\S]*?<\/keywords>/g, '').trim();
/** The stored English's <summary> and <keywords> blocks, to put back after the repaired body. */
export const indexBlocks = (t) => [...String(t || '').matchAll(/<(summary|keywords)>[\s\S]*?<\/\1>/g)].map((m) => m[0]);

export const HEAD = (r) => `You are reviewing the English translation of one page of a historical ${r.language || 'non-English'} book, for a library that publishes it beside the page image. The page image is attached. The transcription below was made from the image and may contain recognition errors; the image is the authority for what the page says.

TRANSCRIPTION:
"""
${body(r.ocr)}
"""

CURRENT ENGLISH TRANSLATION:
"""
${body(r.translation)}
"""
`;
export const TASK = `Check the English against the page, sentence by sentence. Correct what is wrong: a sense inverted or a qualifier dropped; a word, name or number mistranslated; a passage of the page left out; text added that the page does not say (invented notes or glosses included); text that belongs to another page. Where the transcription misreads the page, translate what the image shows. Leave everything that is right exactly as it is, including the markup tags (<header>, <note>, <term>, <gloss>, <page-num>, <column-break/> and the like) and the paragraphing: do not restyle, polish or modernise. If nothing needs correcting, return the English unchanged.

Return the complete corrected English translation of the page and nothing else. ${TRANSLATION_SENTINEL_INSTRUCTION}`;

/** Arm D of the 2026-11-14 test: r = { language, ocr, translation }. */
export const blindReviewPrompt = (r) => `${HEAD(r)}\n${TASK}`;
export const PROMPT_ID = 'english-repair-blind-342';
export const PROMPT_VERSION = '1';
export const MODEL = AGY_BULK_MODEL;

const plain = (s) => stripMarkupTags(String(s || ''), ' ').toLowerCase().replace(/\s+/g, ' ').trim();
const grams = (s) => { const t = plain(s), g = new Set(); for (let i = 0; i + 4 <= t.length; i++) g.add(t.slice(i, i + 4)); return g; };
/** Share of `text`'s character 4-grams that also occur in `source`. */
export function sourceOverlap(text, source) {
  const a = grams(text); if (!a.size) return 0;
  const s = grams(source); let n = 0; for (const g of a) if (s.has(g)) n++;
  return n / a.size;
}

/** Share of the stored English's words that the edit replaced, dropped or added to (word-level LCS), 0..n. */
export function wordChangeShare(before, after) {
  const A = plain(before).split(' ').filter(Boolean), B = plain(after).split(' ').filter(Boolean);
  if (!A.length) return B.length ? 1 : 0;
  let prev = new Uint16Array(B.length + 1), cur = new Uint16Array(B.length + 1);
  for (let i = 1; i <= A.length; i++) {
    for (let j = 1; j <= B.length; j++) cur[j] = A[i - 1] === B[j - 1] ? prev[j - 1] + 1 : Math.max(prev[j], cur[j - 1]);
    [prev, cur] = [cur, prev];
  }
  const lcs = prev[B.length];
  return (Math.max(A.length, B.length) - lcs) / A.length;
}

export const OVERLAP_RISE_MAX = 0.3;
export const UNCHANGED_SHARE = 0.01;
// Review marks, and page furniture (leaf-shift.mjs HEAD_TAGS) a review may restore from the image.
export const ADDABLE_TAGS = new Set(['unclear', 'term', 'gloss', 'column-break', 'page-num', 'header', 'sig', 'footer', 'catchword']);
const tagNames = (t) => new Set([...String(t || '').matchAll(/<\/?([a-z][a-z0-9-]*)\b/gi)].map((m) => m[1].toLowerCase()));

/**
 * { ok, reason?, measures } for a repaired body against the stored English and the current transcription.
 * reason: 'chatter: …' | 'source-overlap' | 'new-tags: …' | 'unchanged'. 'unchanged' is not a failure: nothing to write.
 */
export function repairGuard({ out, stored, ocr }) {
  const o = body(out), s = body(stored);
  const measures = { overlap_out: sourceOverlap(o, ocr), overlap_stored: sourceOverlap(s, ocr), changed: wordChangeShare(s, o) };
  measures.overlap_rise = measures.overlap_out - measures.overlap_stored;
  for (const k of Object.keys(measures)) measures[k] = Math.round(measures[k] * 1000) / 1000;
  const chat = cliChatterReason(o);
  if (chat) return { ok: false, reason: `chatter: ${chat}`, measures };
  if (measures.overlap_rise > OVERLAP_RISE_MAX) return { ok: false, reason: 'source-overlap', measures };
  const had = new Set([...tagNames(s), ...tagNames(ocr)]), added = [...tagNames(o)].filter((t) => !had.has(t) && !ADDABLE_TAGS.has(t));
  if (added.length) return { ok: false, reason: `new-tags: ${added.join(',')}`, measures };
  if (o === s || measures.changed < UNCHANGED_SHARE) return { ok: false, reason: 'unchanged', measures };
  return { ok: true, measures };
}
