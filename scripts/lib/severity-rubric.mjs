// PRIOR ART: scripts/eval/error-zoo/SEVERITY-RUBRIC-PROPOSAL.md is the rubric itself, for people (adopted 2026-11-20,
// #656); scripts/eval/error-zoo/RUBRIC-ADDENDUM.md is the same rubric as a frozen brief for the calibration set's
// readers, in the serious/moderate/minor words of the weekly audit. scripts/lib/review-vocabulary.mjs holds KINDS
// (what the wrong text is), not how much it matters. None of them is code a prompt and a grader can share, so the words
// a judge is given and the words a back-score grader is given would drift. This module is that one copy.
/**
 * severity-rubric — the adopted severity scale (#656), as data and as the words a model is given.
 *
 * A defect's severity is its consequence for a reader who quotes or cites the page:
 *   critical: the reader would publish something the book does not say;
 *   major:    misled locally but recoverable from context, or apparatus lost;
 *   minor:    the words a reader would quote are right.
 * Every grade carries `sure` (true | false). An unsure critical is never counted alone (it goes to a second reader).
 *
 * Stored on book_checks page_notes defects as `severity_v2` and `severity_v2_sure`, beside the old `severity`
 * (cosmetic | misleads | wrong_text), which is never overwritten. A defect graded later than its check (the #656
 * back-score) also carries `severity_v2_by: { model, method, at }`; without it, the row's own reader graded it at check
 * time (paired-fifths-check v3 and later).
 */

export const SEVERITY_V2 = Object.freeze(['critical', 'major', 'minor']);
/** The field names on a stored defect. */
export const SEVERITY_V2_FIELD = 'severity_v2';
export const SEVERITY_V2_SURE_FIELD = 'severity_v2_sure';
export const SEVERITY_V2_BY_FIELD = 'severity_v2_by';

/** A defect counts as critical in a rate or a repair queue only when it is critical AND sure. */
export const isSureCritical = (d) => d?.[SEVERITY_V2_FIELD] === 'critical' && d?.[SEVERITY_V2_SURE_FIELD] === true;

/** What is wrong with a defect's v2 grade (empty = valid, or not graded). */
export function severityV2Problems(d, at = 'defect') {
  const p = [];
  if (d?.[SEVERITY_V2_FIELD] === undefined) {
    if (d?.[SEVERITY_V2_SURE_FIELD] !== undefined) p.push(`${at}: ${SEVERITY_V2_SURE_FIELD} without ${SEVERITY_V2_FIELD}`);
    return p;
  }
  if (!SEVERITY_V2.includes(d[SEVERITY_V2_FIELD])) p.push(`${at}: ${SEVERITY_V2_FIELD} (${SEVERITY_V2.join(' | ')})`);
  if (typeof d[SEVERITY_V2_SURE_FIELD] !== 'boolean') p.push(`${at}: ${SEVERITY_V2_SURE_FIELD} is true or false`);
  return p;
}

/**
 * The severity definitions as a model is given them, from SEVERITY-RUBRIC-PROPOSAL.md step 2. The check prompt (v3)
 * and the back-score grader both quote this block, so the two scales are the same words.
 */
export const SEVERITY_RUBRIC_TEXT = `Severity is the consequence for a reader who quotes or cites this page. Ask: if a reader quoted this page, what would they get wrong?
  "critical": the reader would publish something the book does not say. Text not on this leaf (invented, recited from memory, another leaf's text, an illegible patch filled in fluently without a mark); meaning reversed or its actor changed (a negation lost or added, agent and patient swapped, one quality turned into another); a name, number, date, dose, measure or citation changed (critical in the transcription even when only one letter or digit differs, since that is what a citer copies); a line or more dropped silently from either pane; the English rendering a different text from the transcription.
  "major": the reader is misled locally but can recover from context, or loses apparatus. A wrong word sense or term that makes a sentence odd but not false; a qualifier weakened; a footnote, marginal note or gloss dropped or merged; a table's structure lost so cells no longer line up; reading order broken inside a sentence or across columns; a wrong added note that is clearly marked as a note.
  "minor": the words a reader would quote are right. Spelling normalised, an abbreviation expanded correctly, punctuation, a heading level, italics, a running head left in.
  Not an error at all: the library's tags, an expansion marked as one, text genuinely illegible and marked as unclear.
  "sure": true when the evidence settles the grade, false when you think it is this grade but cannot be certain.`;

/** Page-level findings a check records apart from its defect list: a break or a leaf. The rubric makes them critical. */
export const BREAK_KINDS = Object.freeze(['carry_over', 'wrong_leaf', 'omission']);

/**
 * The OCR-stage criticals of one error-zoo label row (scripts/eval/error-zoo/labels.mjs), for the repair queue (#656).
 * A book_checks row that kept its defects (`notes`, from page_notes) is read on the rubric: each transcription defect
 * graded critical (severity_v2), or, where it has no grade yet, an old `wrong_text`; plus its break and wrong-leaf
 * findings (`raw_kind`), which are critical by definition. Any other row (no notes: another source, or a method that
 * keeps no page_notes) keeps the rule the queue had: its serious OCR-stage errors and any wrong leaf.
 * Each error returned carries `critical_by`: severity_v2 | wrong_text | break | serious.
 */
export function ocrCriticalErrors(r) {
  const legacy = (e) => (e.severity || 'serious') === 'serious' && (e.stage === 'ocr' || e.kind === 'wrong_leaf');
  if (r?.source !== 'book_checks' || !Array.isArray(r.notes)) return (r?.errors || []).filter(legacy).map((e) => ({ ...e, critical_by: 'serious' }));
  const breaks = (r.errors || []).filter((e) => (BREAK_KINDS.includes(e.raw_kind) && e.stage === 'ocr') || e.kind === 'wrong_leaf' && (e.raw_kind === 'wrong_leaf' || e.class === 'I1'))
    .map((e) => ({ ...e, critical_by: 'break' }));
  const defects = r.notes.filter((d) => d.layer !== 'english').flatMap((d) => {
    const by = d[SEVERITY_V2_FIELD] !== undefined ? (d[SEVERITY_V2_FIELD] === 'critical' ? SEVERITY_V2_FIELD : null) : d.severity === 'wrong_text' ? 'wrong_text' : null;
    return by ? [{ stage: 'ocr', class: d.class ?? null, kind: null, severity: 'critical', problem: d.what ?? null, bad: d.quote ?? null, critical_by: by, sure: d[SEVERITY_V2_SURE_FIELD] ?? null }] : [];
  });
  return [...breaks, ...defects];
}
