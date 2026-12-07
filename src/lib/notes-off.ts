/**
 * "Notes off" — the one definition of what disappears when a reader turns
 * annotations off, shared by the reader, every export and the search snippets.
 *
 * The rule itself lives in scripts/lib/notes-off.mjs — ONE copy, shared with the
 * embed worker that writes the semantic-search snippet column (#594). Change it
 * there; this file only gives it its `@/lib` name. The rationale (page marks vs
 * AI annotations, the glossary-line rule, #3811/#3870/#5942) is in that file.
 */
export {
  PAGE_MARK_TAGS,
  preprocessTerms,
  unwrapPageMarks,
  stripAiAnnotations,
  applyNotesOff,
} from '../../scripts/lib/notes-off.mjs';
