// PRIOR ART: scripts/eval/notes-layer-5942/s-format.mjs + arms.mjs (#5942 Part B, arm S: the model returns its notes
// as JSON annotations anchored by an `exact` phrase, resolved with annotation-layer's resolveAnchor) — that arm asked ONE
// call for text AND notes; here the translation is fixed (a PLAIN read) and a second call writes only the notes, so the
// prompt is new, the anchor rule is S's minus prefix/suffix (#5942 condition 2: compute them from `exact`).
// scripts/eval/plain-6728/prompts.mjs PLAIN_EDITS is the list of what PLAIN cut from v13; NOTES_STEP_V1 below is those
// notes / term / gloss / original instructions put back, as a prompt of their own, worded as v13 words them.
// scripts/maintenance/translation-prompt-v21-life-words.mjs buildV21 / LIFE_WORDS build v21, imported, not restated.
/**
 * #7965 step 2: the notes step as an eval harness. Pure: no I/O, no model, no database.
 *
 *   v21Request(v13Request)      the composed v13 request → the same request under v21 (production's v21 = buildV21(v13))
 *   notesRequest({...})         one notes-step call: transcription + clean PLAIN translation + previous page's notes
 *   parseNotes(raw, text)       the reply → page_annotations-shaped annotations, each anchor resolved in `text`
 *   inlineNotes(raw)            arm (a): a v21 read → its notes, through annotation-layer/3 (the backfill's parser)
 */
import crypto from 'node:crypto';
import { splitAnnotations, spanAnchor, resolveAnchor } from '../../lib/annotation-layer.mjs';
import { ANCHOR as V21_ANCHOR, LIFE_WORDS } from '../../maintenance/translation-prompt-v21-life-words.mjs';
// #1434: the anchor helpers moved to the production writer; imported back so the eval and the pipeline share them.
import { jsonOf, fold, segmentText, numberedText, placeAnchorV2 } from '../../lib/notes-step.mjs';
export { segmentText, numberedText, placeAnchorV2 };

export const SOURCE = 'notes-step/v1';
export const sha = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
export const md5 = (s) => crypto.createHash('md5').update(String(s)).digest('hex');

/** The composed v13 request with v21's one block stacked (the anchor occurs once in every panel request; else throw). */
export function v21Request(prompt) {
  if (prompt.split(V21_ANCHOR).length !== 2) throw new Error('v21 anchor not found exactly once in the request');
  return prompt.replace(V21_ANCHOR, () => LIFE_WORDS + V21_ANCHOR);
}

/** Sections of a composed translation request (translate-core buildTranslationPrompt's headings). */
export function requestParts(prompt) {
  const section = (h) => {
    const i = prompt.indexOf(`\n**${h}:**`);
    if (i < 0) return null;
    const rest = prompt.slice(i + h.length + 6);
    const j = rest.search(/\n\*\*(?:At the page break|Previous page translation for continuity|Text to translate|Page breaks|Source work|Note)[^*\n]*:\*\*/);
    return (j < 0 ? rest : rest.slice(0, j)).replace(/\n\nDo not open, read or write any file[\s\S]*$/, '').trim();
  };
  const sourceLanguage = (prompt.match(/\n\*\*Source language:\*\* ([^\n]*)/) || [])[1] || '';
  const sourceWork = (prompt.match(/\n\*\*Source work:\*\* ([^\n]*)/) || [])[1] || '';
  return { sourceLanguage, sourceWork, ocr: section('Text to translate'), previous: section('Previous page translation for continuity') };
}

/** The previous page's notes, as the step will see them: the commentary of its stored English (inline or a layer). */
export function previousNotes(previousEnglish) {
  if (!previousEnglish) return [];
  return splitAnnotations(previousEnglish).annotations
    .filter((a) => a.kind === 'commentary' && ['note', 'definition', 'original'].includes(a.type) && a.body && !a.malformed)
    .map((a) => ({ type: a.type, anchor: a.anchor?.exact || '', body: String(a.body).trim() }));
}

// v13's own words, kept: "interpretive notes, interpolated clarifications"; "technical/foreign terms kept in
// transliteration" + "definition immediately after a <term>"; "noting originals when significant" + "<note>original:
// "..."</note> to preserve important original phrases for scholars"; the three examples; instructions 6, 7, 8; the
// life-words block (v21); "Writing style for summaries and notes". What it does NOT carry: image descriptions (PLAIN
// keeps the OCR's <image-desc> in its own tag), summary, keywords and <meta> (out of scope, #7965).
export const NOTES_STEP_V1 = `You are writing the reader's notes for ONE page of a translated book. The English translation of the page is finished and will not change. Your notes are shown beside it, attached to its words; readers can toggle them off.

**Input:** the page's transcription (OCR) in the source language, the page's English translation, and the notes written for the previous page (for continuity: do not repeat a note the previous page already gives).

**Output contract (CRITICAL):**
- Your ENTIRE response is ONE JSON object: {"annotations": [{"type": "...", "anchor": "...", "body": "..."}, ...]}. Never address the reader or the requester; no introduction, no remark, no code fence.
- "anchor" is the words of the ENGLISH TRANSLATION the note attaches to, copied character for character from it (2 to 12 words, enough that they occur only once in the translation). Never quote the transcription as an anchor, and never change, add or drop a letter of the translation's words.
- "type" is one of:
  - "note": interpretive notes, interpolated clarifications;
  - "definition": the meaning of a technical/foreign term the translation keeps in transliteration (the anchor is the term itself, the body its meaning);
  - "original": an important original phrase preserved for scholars (the anchor is its English in the translation, the body is original: "..." with the source's words copied from the transcription).
- A page that needs no note gets {"annotations": []}.

**Notes:**
1. Note originals when significant: embedded Latin/Greek/Hebrew phrases, titles and key terms, as original: "...". The original words must be on the page.
2. For foreign terms kept in transliteration, give the definition: Chesed → Mercy/Loving-kindness.
3. For interpolated clarifications: a note such as "from the aspect of the secret".
4. Add notes to explain historical references or difficult phrases.
5. Style: warm museum label - explain rather than assume knowledge.

**Examples of annotations:**
- {"type": "original", "anchor": "On the World and Religion", "body": "original: \\"De Seculo, & Religione\\""}
- {"type": "definition", "anchor": "prima materia", "body": "first matter"}
- {"type": "definition", "anchor": "calcination", "body": "heating to powder"}
- {"type": "definition", "anchor": "sefirot", "body": "divine emanations"}

${LIFE_WORDS}**Writing style for notes:**
- Never use em-dashes (—). Use commas, colons, semicolons, or separate sentences.
- Avoid: "delves into", "rich tapestry", "fascinating exploration", "sheds light on", "comprehensive", "intricate", "nuanced", "multifaceted", "offers a window into".
- Use short, direct sentences. Scholarly but accessible.
`;

export const NOTES_STEP_V1_MD5 = md5(NOTES_STEP_V1);
/** The CLI lanes' wrapper line (agy-cli TRANSLATE_SUFFIX's form, for a JSON answer). */
export const CLI_SUFFIX = '\n\nDo not open, read or write any file and do not use any tool: the text is above. Write the JSON object between two marker lines, <<<BEGIN>>> and <<<END>>>. Output nothing outside the markers: no preamble, no plan, no summary, no offers, no questions.\n';

export function notesRequest({ ocr, translation, prevNotes = [], sourceLanguage, sourceWork, cli = false }) {
  const prev = prevNotes.length ? prevNotes.map((n) => `- [${n.type}] on "${n.anchor}": ${n.body}`).join('\n') : '(none)';
  return `${NOTES_STEP_V1}
**Source language:** ${sourceLanguage}
${sourceWork ? `**Source work:** ${sourceWork}\n` : ''}
**Transcription of this page:**
${ocr}

**English translation of this page (anchor your notes to these words):**
${translation}

**Notes on the previous page:**
${prev}
${cli ? CLI_SUFFIX : ''}`;
}

/**
 * Where `exact` stands in `text`: once exactly → 'exact'; not exactly but once after folding quotes and whitespace
 * (resolveAnchor's fuzzy pass, with the 32-character context built from that place) → 'fuzzy'; more than once →
 * 'repeated' (an orphan: the gate counts it as a miss); nowhere → null.
 */
export function placeAnchor(text, exact) {
  if (!exact || !text) return { how: null, occurrences: 0 };
  const occ = text.split(exact).length - 1;
  if (occ === 1) { const s = text.indexOf(exact); return { how: 'exact', occurrences: 1, anchor: spanAnchor(text, s, s + exact.length) }; }
  if (occ > 1) return { how: 'repeated', occurrences: occ };
  const ft = fold(text), fe = fold(exact).trim();
  const focc = fe ? ft.split(fe).length - 1 : 0;
  if (focc > 1) return { how: 'repeated', occurrences: focc };
  if (focc === 1) {
    const r = resolveAnchor(text, { exact });
    if (r) return { how: 'fuzzy', occurrences: 1, anchor: spanAnchor(text, r.start, r.end) };
    // resolveAnchor refuses a short phrase with no context; the folded place is unique, so map it back by length.
    const s = ft.indexOf(fe);
    if (ft === text) return { how: 'fuzzy', occurrences: 1, anchor: spanAnchor(text, s, s + fe.length) };
  }
  return { how: null, occurrences: 0 };
}

const TYPES = new Set(['note', 'definition', 'original']);
/** A notes-step reply → { ok, problem, annotations: [{type, anchor, body, source, how}] } (page_annotations shape). */
export function parseNotes(raw, text) {
  const { j, problem } = jsonOf(raw);
  if (!j || !Array.isArray(j.annotations)) return { ok: false, problem: problem || 'no "annotations" array', annotations: [] };
  const annotations = j.annotations.filter((a) => a && typeof a === 'object' && String(a.body ?? '').trim()).map((a) => {
    const type = TYPES.has(String(a.type).toLowerCase()) ? String(a.type).toLowerCase() : 'note';
    const exact = typeof a.anchor === 'string' ? a.anchor : typeof a.exact === 'string' ? a.exact : '';
    const p = placeAnchor(text, exact);
    return { type, anchor: p.anchor ?? { exact, prefix: '', suffix: '', start: null, end: null }, body: String(a.body).trim(), source: SOURCE, how: p.how, occurrences: p.occurrences, type_given: a.type ?? null };
  });
  return { ok: true, problem, annotations };
}

// ---------------------------------------------------------------------------------------------------------------
// notes-step/v2 (PREREGISTRATION-notes-step-v2-7965.md): the same prompt with the anchor contract replaced. v1 asked
// for "enough words that they occur only once", and the model could not count: 164 of Flash's 174 misses were a
// phrase the page repeats. v2 numbers the sentences of the English and asks which sentence the words are in.

export const SOURCE_V2 = 'notes-step/v2';

const V1_ANCHOR_RULES = `- Your ENTIRE response is ONE JSON object: {"annotations": [{"type": "...", "anchor": "...", "body": "..."}, ...]}. Never address the reader or the requester; no introduction, no remark, no code fence.
- "anchor" is the words of the ENGLISH TRANSLATION the note attaches to, copied character for character from it (2 to 12 words, enough that they occur only once in the translation). Never quote the transcription as an anchor, and never change, add or drop a letter of the translation's words.`;
const V2_ANCHOR_RULES = `- Your ENTIRE response is ONE JSON object: {"annotations": [{"type": "...", "s": 3, "anchor": "...", "body": "..."}, ...]}. Never address the reader or the requester; no introduction, no remark, no code fence.
- The English translation is shown with its sentences numbered ⟦1⟧, ⟦2⟧, ... "s" is the number of the sentence your anchor words are in.
- "anchor" is the words of that sentence the note attaches to, copied character for character from it (1 to 8 words; never include a ⟦n⟧ number). Never quote the transcription as an anchor, and never change, add or drop a letter of the translation's words.
- A definition attaches to the first sentence where the term appears.`;
if (!NOTES_STEP_V1.includes(V1_ANCHOR_RULES)) throw new Error('notes-step v2: v1 anchor rules not found in NOTES_STEP_V1');
export const NOTES_STEP_V2 = NOTES_STEP_V1
  .replace(V1_ANCHOR_RULES, V2_ANCHOR_RULES)
  .replace('{"type": "original", "anchor": "On the World and Religion"', '{"type": "original", "s": 1, "anchor": "On the World and Religion"')
  .replace('{"type": "definition", "anchor": "prima materia"', '{"type": "definition", "s": 4, "anchor": "prima materia"')
  .replace('{"type": "definition", "anchor": "calcination"', '{"type": "definition", "s": 6, "anchor": "calcination"')
  .replace('{"type": "definition", "anchor": "sefirot"', '{"type": "definition", "s": 2, "anchor": "sefirot"');
export const NOTES_STEP_V2_MD5 = md5(NOTES_STEP_V2);

export function notesRequestV2({ ocr, translation, prevNotes = [], sourceLanguage, sourceWork, cli = false }) {
  const prev = prevNotes.length ? prevNotes.map((n) => `- [${n.type}] on "${n.anchor}": ${n.body}`).join('\n') : '(none)';
  return `${NOTES_STEP_V2}
**Source language:** ${sourceLanguage}
${sourceWork ? `**Source work:** ${sourceWork}\n` : ''}
**Transcription of this page:**
${ocr}

**English translation of this page, sentences numbered (anchor your notes to these words):**
${numberedText(translation)}

**Notes on the previous page:**
${prev}
${cli ? CLI_SUFFIX : ''}`;
}

// notes-step/v3 (PREREGISTRATION-notes-step-v3-7965.md): v2 with ONLY rules 4 and 5 of **Notes:** replaced. v2 wrote
// 1.9x v21's notes; its excess errors were half-right background details and guesses stated as fact (#7965, the
// 2026-11-22 sort of the judge's reasons). Rule 4 asks for a note only where it is needed; the new rule 5 forbids the
// guess. Same output contract, so parseNotesV2 parses v3.
const V2_VOLUME_RULES = `4. Add notes to explain historical references or difficult phrases.
5. Style: warm museum label - explain rather than assume knowledge.`;
const V3_VOLUME_RULES = `4. Explain a historical reference or a difficult phrase only where a general reader would be stuck without the note. Most pages need only a few notes, and some need none: a note the reader does not need is a cost, not a gift.
5. Say only what you are sure of. Do not explain a word the page does not clearly show (a garbled or uncertain reading gets no note), and do not state an identification, date, place, source or motive as fact unless the page or well-established knowledge supports it. If you are unsure, leave the note out; do not hedge it.
6. Style: a short, warm museum label.`;
if (!NOTES_STEP_V2.includes(V2_VOLUME_RULES)) throw new Error('notes-step v3: v2 rules 4-5 not found in NOTES_STEP_V2');
export const NOTES_STEP_V3 = NOTES_STEP_V2.replace(V2_VOLUME_RULES, V3_VOLUME_RULES);
export const NOTES_STEP_V3_MD5 = md5(NOTES_STEP_V3);

// notes-step/v4 (PREREGISTRATION-notes-step-v4-7965.md): v3 with rules 1-4 of **Notes:** replaced by one need test that
// every note type must pass. v3 still REQUIRED an "original" for every significant phrase and a definition for every
// kept term, so 391 of its 600 notes were originals or definitions and no page went without a note (Derek,
// 2026-11-30: "why does every page need a note?"). Rules 5 (only what you are sure of) and 6 (style) are v3's.
const V3_TYPE_RULES = `1. Note originals when significant: embedded Latin/Greek/Hebrew phrases, titles and key terms, as original: "...". The original words must be on the page.
2. For foreign terms kept in transliteration, give the definition: Chesed → Mercy/Loving-kindness.
3. For interpolated clarifications: a note such as "from the aspect of the secret".
4. Explain a historical reference or a difficult phrase only where a general reader would be stuck without the note. Most pages need only a few notes, and some need none: a note the reader does not need is a cost, not a gift.`;
const V4_TYPE_RULES = `1. Every note, of every type, must pass one test: would a general reader (an educated English reader who knows neither the source language nor the field) be stuck, or misread the passage, at these words without it? If not, leave it out. Many pages need no note at all, and most need no more than three. An empty list is a good answer.
2. "original": only where the source's own words matter to that reader: a term the English cannot carry, wordplay, a rendering a reader might question, or a title or quotation a reader would want to look up. Never for an ordinary phrase, a name, or a word the English already renders plainly.
3. "definition": only for a term the translation leaves untranslated, or a word used in a sense a modern reader would misread (Venus meaning copper). Define a term once: not if the previous page's notes already define it, and never twice on one page.
4. "note": only for a reference or a phrase the reader cannot follow without it: who a named person is, what an allusion points to, what a technical step means. Never for what the sentence already says.`;
if (!NOTES_STEP_V3.includes(V3_TYPE_RULES)) throw new Error('notes-step v4: v3 rules 1-4 not found in NOTES_STEP_V3');
export const NOTES_STEP_V4 = NOTES_STEP_V3.replace(V3_TYPE_RULES, V4_TYPE_RULES);
export const NOTES_STEP_V4_MD5 = md5(NOTES_STEP_V4);

/** Anchors the v2 gate counts as resolved (prereg rule 1). */
export const V2_RESOLVED = new Set(['segment', 'exact', 'fuzzy', 'near']);

/** A notes-step/v2 reply → { ok, problem, annotations } in the same shape as parseNotes, plus `s`. */
export function parseNotesV2(raw, text) {
  const { j, problem } = jsonOf(raw);
  if (!j || !Array.isArray(j.annotations)) return { ok: false, problem: problem || 'no "annotations" array', annotations: [] };
  const segs = segmentText(text);
  const annotations = j.annotations.filter((a) => a && typeof a === 'object' && String(a.body ?? '').trim()).map((a) => {
    const type = TYPES.has(String(a.type).toLowerCase()) ? String(a.type).toLowerCase() : 'note';
    const exact = typeof a.anchor === 'string' ? a.anchor : typeof a.exact === 'string' ? a.exact : '';
    const p = placeAnchorV2(text, segs, a.s, exact, type);
    return { type, s: a.s ?? null, anchor: p.anchor ?? { exact, prefix: '', suffix: '', start: null, end: null }, body: String(a.body).trim(), source: SOURCE_V2, how: p.how, occurrences: p.occurrences, type_given: a.type ?? null };
  });
  return { ok: true, problem, annotations };
}

/** Arm (a): a v21 inline read → { text, notes } through annotation-layer/3; notes = commentary note/definition/original. */
export function inlineNotes(raw) {
  const s = splitAnnotations(raw, { source: 'inline-v21' });
  const notes = s.annotations.filter((a) => a.kind === 'commentary' && ['note', 'definition', 'original'].includes(a.type) && !a.malformed && String(a.body ?? '').trim());
  return { text: s.text, notes, images: s.annotations.filter((a) => a.type === 'image').length };
}

// notes-step/v5 (PREREGISTRATION-notes-step-v5-1433.md, #1433): v3 with rules 1-3 of **Notes:** replaced and four rules
// added after rule 4. From #1433's brief: (a) connect a Greek or Latin key term to English (Derek, 2026-11-30); (b) no
// repeat of a definition the previous page's notes gave; (c) no notes describing the page itself. From what v3 missed
// on the #1417 reference set (2026-11-30): decode a name fully, say whose words these are, flag an old sense of a plain
// English word; and 54 of v3's 59 bare "original:" quotes matched no reference note. Every example is a word that
// occurs on none of the 37 reference pages. Rule 4 (need), rule 5 → 9 (only what you are sure of) and 6 → 10 (style)
// are v3's words. Same output contract as v2/v3, so parseNotesV2 parses v5.
const V5_TYPE_RULES = `1. Connect a key term to words the reader knows. For a Greek or Latin key term of the passage, give the source word, romanized (Greek in Latin letters), with its English cognate where there is one (Greek pneuma, 'breath, spirit', as in English 'pneumatic'), or the Latin original where it helps the reader see the term (Latin potentia, 'power, capacity', behind English 'potential'). Put this in the term's definition or note. Write a separate "original" note only for a term the English cannot carry, wordplay, or a title or quotation a reader would want to look up; never for a phrase the English already renders plainly, a name, or a heading.
2. For foreign terms kept in transliteration, give the definition: Chesed → Mercy/Loving-kindness. Define or explain a term once: not again if the notes on the previous page already do, and never twice on one page.
3. For interpolated clarifications: a note such as "from the aspect of the secret".
4. Explain a historical reference or a difficult phrase only where a general reader would be stuck without the note. Most pages need only a few notes, and some need none: a note the reader does not need is a cost, not a gift.
5. Decode what a name stands for. A cover name (Luna for silver), a byname for a person or a group (the Stagirite for Aristotle), an old chemical or technical name (butter of antimony): say what it is in plain modern terms and, in a few words, what it does or means in this passage.
6. Say whose words these are when the page shows they are not the author's own (a quoted source, a letter, a section by another writer named in a running head, an editor's remark) and a reader would otherwise take them for the author's.
7. A plain-looking English word used in an older or technical sense ('conversation' meaning way of life) gets a short note: the reader cannot know to look it up.
8. Never write a note that only describes the page itself: its layout, headings, page numbers, catchwords, columns, ornaments, or what a figure looks like.`;
const V3_RULES_5_6 = ['5. Say only what you are sure of.', '6. Style: a short, warm museum label.'];
const V2_DEF_EXAMPLE = '- {"type": "definition", "s": 4, "anchor": "prima materia", "body": "first matter"}';
const V5_CONNECT_EXAMPLE = `- {"type": "definition", "s": 2, "anchor": "pneuma", "body": "Greek pneuma, 'breath, spirit', as in English 'pneumatic'"}\n`;
if (!NOTES_STEP_V3.includes(V3_TYPE_RULES) || !V3_RULES_5_6.every((r) => NOTES_STEP_V3.split(r).length === 2) || NOTES_STEP_V3.split(V2_DEF_EXAMPLE).length !== 2) throw new Error('notes-step v5: v3 anchors not found');
export const NOTES_STEP_V5 = NOTES_STEP_V3
  .replace(V3_TYPE_RULES, V5_TYPE_RULES)
  .replace(V3_RULES_5_6[0], '9. Say only what you are sure of.')
  .replace(V3_RULES_5_6[1], '10. Style: a short, warm museum label.')
  .replace(V2_DEF_EXAMPLE, V5_CONNECT_EXAMPLE + V2_DEF_EXAMPLE);
export const NOTES_STEP_V5_MD5 = md5(NOTES_STEP_V5);
