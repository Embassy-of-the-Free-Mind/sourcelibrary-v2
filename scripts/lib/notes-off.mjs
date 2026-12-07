/**
 * "Notes off" — the one definition of what disappears when a reader turns
 * annotations off, shared by the reader and every export.
 *
 * The editorial markup splits into two families, and the whole rule turns on
 * the distinction:
 *
 *   - **Page marks** (`<margin>`, `<gloss>`, `<insert>`, `<unclear>`, and the
 *     edition's `<footnote>`, #8567) mark text
 *     that is physically present on the page — a marginal note in the original,
 *     a scribal insertion, an uncertain reading. That is transcription. Notes
 *     off must never delete their content; it unwraps them, so the words stay
 *     and only the highlight chip goes. On pages whose text is mostly labels
 *     (maps, diagrams, plates) deleting them empties the page.
 *   - **AI annotations** (`<note>`, `<image-desc>`) are our own commentary, and
 *     are the only thing the toggle should actually hide.
 *
 * `<term>` sits across the line and needs the glossary-line rule below.
 *
 * This module exists because the rule was implemented independently on five
 * surfaces (reader, EPUB download ×2, PDF, Typst — census in #3825) and drifted:
 * #3811 fixed the reader deleting translated words, and #3870 found the EPUB/HTML
 * download still doing the same thing plus deleting page-mark content outright.
 * Every surface that honours a notes-off flag must call `applyNotesOff` rather
 * than hand-rolling the regexes again.
 *
 * PRIOR ART: src/lib/notes-off.ts — this rule, moved here unchanged (#594) so the
 * embed worker's snippet column (page-embedding-text.mjs) runs the same copy as the
 * reader; the .ts file re-exports it, the arrangement of term-definitions.mjs.
 */

import { splitInlineTermDefinitions } from './term-definitions.mjs';

/** Tags marking text physically on the page, as opposed to AI commentary. */
export const PAGE_MARK_TAGS = 'margin|gloss|insert|unclear|footnote';

/**
 * Handle `<term>` vocabulary chips when notes are hidden.
 *
 * A trailing glossary entry is a line of nothing but `<term>`+`<note>` pairs
 * (e.g. `<term>bite</term> <note>original: "morsus."</note>`). With notes off the
 * `<note>` disappears, leaving the term chip dangling with no definition — remove
 * those lines whole. But the same pair also occurs INLINE mid-sentence
 * (`a <term>scheme of roundness</term> <note>original: "schema rotundationis"</note>
 * is produced`), where the term IS the translation of the word: deleting the pair
 * there deletes sentence content (#3811). So only whole glossary lines are dropped;
 * every other `<term>` is unwrapped to plain text (its `<note>`, if any, is removed
 * by `stripAiAnnotations`). A `<term>` followed by a `<gloss>` keeps the term and
 * drops only the AI's rendering of it, otherwise the unwrapped gloss reads as a
 * duplicate.
 */
export function preprocessTerms(text) {
  // ONE pair, not `(?:pair[\s.,;:]*)+`: the same lines match (a run of pairs is one pair whose <note>
  // body spans to the last </note>), without the exponential backtracking the repeated form had on a
  // long line of inline pairs (see GLOSSARY_LINE in annotation-layer.mjs; #5942).
  const glossaryLine = /^[\s*\->#\d.]*<term>[^\n]*?<\/term>\s*<note>[^\n]*<\/note>[\s.,;:]*[\s*]*$/i;
  return text
    .split('\n')
    .filter((line) => !glossaryLine.test(line))
    .join('\n')
    .replace(/(<term>[\s\S]*?<\/term>)\s*<gloss>[\s\S]*?<\/gloss>/gi, '$1')
    .replace(/<term>([\s\S]*?)<\/term>/gi, '$1');
}

/** Unwrap page marks: keep the transcribed words, drop the chip. */
export function unwrapPageMarks(text) {
  return text.replace(
    new RegExp(`<(${PAGE_MARK_TAGS})(?:\\s[^>]*)?>([\\s\\S]*?)<\\/\\1>`, 'gi'),
    '$2'
  );
}

/**
 * Remove the AI's own commentary — the only thing the notes toggle hides.
 * Runs after `unwrapPageMarks`, so a note nested inside a page mark has already
 * been flattened into it.
 */
export function stripAiAnnotations(text) {
  return text
    // A mid-line note takes its leading space with it, so "Geomancy <note>…</note>,
    // an art" reads "Geomancy, an art" — not "Geomancy , an art" or a double space.
    // The body must not cross its own close tag: a lazy `[\s\S]*?` would, when the
    // first note ends a paragraph, run on to the NEXT note's close and delete the
    // page text between them (the paragraph break and "**Austromancy**", p.83).
    .replace(/[ \t]+<(note|image-desc)(?:\s[^>]*)?>(?:(?!<\/\1>)[\s\S])*<\/\1>(?=[ \t,.;:!?)\]]|\n|$)/gi, '')
    .replace(/<(note|image-desc)(?:\s[^>]*)?>[\s\S]*?<\/\1>/gi, '')
    .replace(/\n{3,}/g, '\n\n');
}

/**
 * The full notes-off transform, in the order the reader applies it. Whatever
 * survives is page text. Model definitions are first moved out of `<term>`
 * chips into `<note>`s (#5895), so the toggle hides them with the rest of the
 * commentary instead of unwrapping them into the book's text.
 *
 * Only shape 1 (the definition INSIDE the chip) runs here. Shape 2 — a
 * `<gloss>` after a term, relabelled `<note>` for display — must not: it turns
 * a headword line like `<term>Abba</term> <gloss>father</gloss>` into a
 * term+note pair, and the glossary-line rule in `preprocessTerms` then deletes
 * the book's own line (#5942: 7 of 800 pages). `preprocessTerms` already keeps
 * the term and drops the gloss. So callers pass the text BEFORE
 * `separateTermDefinitions`, which belongs to the notes-on path only.
 */
export function applyNotesOff(text) {
  return stripAiAnnotations(unwrapPageMarks(preprocessTerms(splitInlineTermDefinitions(text).text)));
}
