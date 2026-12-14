// PRIOR ART: scripts/eval/notes-step-7965/lib.mjs — the notes step as an eval harness (v1-v4 prompts, the numbered-
// sentence anchor contract, parseNotesV2). It is pure and writes nothing; this is the production writer built from it:
// the v3 prompt (PASS, v2#7965, 2026-11-22) and the anchor helpers are MOVED here and that file imports them back, so
// the eval and the pipeline cannot drift. scripts/lib/translation-text.mjs is the layer's storage (annotationsInsertOp,
// layerMarkup) and is called, not restated. scripts/lib/agy-cli.mjs gatedTextCall is the call. Looked in: scripts/lib,
// scripts/batch (git grep "notes-step", "page_annotations").
/**
 * The notes step (#1434 step 2, v2#7965 step 2): the reader's notes for a page translated with the PLAIN prompt.
 *
 * WHO IT SERVES: a reader of a newly translated page. PLAIN (translation only) is about 0.25 more faithful and omits
 * text on half as many pages (v2#7499), but writes no notes. This step writes them, in a call of its own, right after
 * the translation is written, so the page is never served without them.
 *
 * INPUT per page: its transcription, its clean English (`translation.text`, numbered by sentence for the anchors), and
 * the previous page's notes (continuity: no repeats). OUTPUT: one `page_annotations` doc per page and run:
 *   { page_id, book_id, source: 'notes-step/v3', run_id, anchor_kind: 'model', data_hash, annotations[], created_at,
 *     model, prompt_md5, call, dropped }
 * `data_hash` is the hash of the `translation.data` the notes were written for: the reader shows them only while that
 * is still the page's text (reader-text-layer.ts). Every anchor is resolved in the text before the doc is written, and
 * the whole set is checked with layerMarkup (the reader's own composer): a note whose anchor does not resolve is left
 * out and counted in `dropped`, so one bad anchor never costs the page its other notes.
 *
 * THE PAGE'S OWN MARKS GO IN THE DOC TOO. The reader draws ONE doc per page (the newest for the current text), and the
 * door already wrote an `inline-v<N>` doc for this text holding what the parser took out of it: a printed <gloss>, an
 * <image-desc>, <margin>, <insert>, <unclear>, page blocks. The notes doc is newer, so it must carry those marks as well
 * (`marks`), or the reader would drop them the moment the notes land.
 *
 * KEEP THE READS (#5942): a doc is INSERTED under its own run id ($setOnInsert); an existing doc is never overwritten.
 * A page that already has a current doc of this source is skipped, so a re-run pays nothing twice. A doc is written
 * even when the model gives no notes (annotations: []), so "the step ran" is recorded.
 *
 * WHICH PAGES: a page whose stored translation was made by a prompt that writes no notes (`promptWritesNoNotes`: its
 * `translation.prompt_name` is in NOTES_FREE_PROMPT_NAMES). Every other page keeps its inline notes, untouched.
 *
 * ROUTE: by the engine below. agy pages: 3.8 Flash low (the model v3 was measured on); Claude pages: Sonnet at the CLI's
 * pinned effort (medium, #2151). Both on the subscriptions; $0 paid. A quota reply stops the run; the pages left are
 * owed and picked up by the next run (the selector is idempotent).
 *
 * ENGINES (#2166): the step could only call agy, so while the agy logins were suspended (2026-12) every page Opus
 * translated with PLAIN went without notes (1,534 pages in three books on 2026-12-10). NOTES_STEP_ENGINES names the
 * CLIs the step can call: `agy` (above) and `claude` (`claude -p` on the subscription, claude-cli.mjs
 * claudeGatedTextCall). Same prompt, same parser, same doc; the doc's `model` is the exact id that answered and
 * `call.engine` the CLI. `auto` gives each page the engine family that translated it (a Claude lane then never needs
 * an agy login, nor the other way round). The engine is the `engine` option, else NOTES_STEP_ENGINE, else
 * NOTES_STEP_ENGINE_DEFAULT, which is `auto` since #2245: a page a Claude model translated gets Sonnet's notes in the
 * same run, and every other page stays on agy. What `auto` was tested against: NO notes, not agy (12 agy notes docs
 * existed to pair with). On 150 new Claude-translated pages, one per book, a blind Opus judge with the image ranked
 * Sonnet's notes above none on 92% of pages [87.3%, 96.0%], 0.093 serious notes a page [0.047, 0.147] against v3 on
 * Flash's 0.129 [0.068, 0.197] (scripts/eval/experiments/2026-12-11-notes-step-auto-2245.md). Undo: NOTES_STEP_ENGINE=agy
 * in the environment the lane is launched with (read per run, so it applies from the next run; while agy is suspended
 * it means no notes), or this constant back to 'agy'. Neither removes notes already written.
 *
 * SWAP THE PROMPT: NOTES_STEP_PROMPT / NOTES_STEP_VERSION below (#1433 may bring v5): change the two together; the md5
 * check at load refuses a prompt that is not the one named.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import { spanAnchor, splitAnnotations } from './annotation-layer.mjs';
import { ANNOTATIONS_COLLECTION, annotationsInsertOp, layerMarkup, translationTextIsCurrent, getTranslationText, translationLayers } from './translation-text.mjs';
import { contentHash } from './write-provenance.mjs';
import { AGY_BULK_MODEL } from './agy-bulk-model.mjs';
import { engineSkipLine, enginesOrNull } from './engines.mjs';

export const md5 = (s) => crypto.createHash('md5').update(String(s)).digest('hex');

// ── the prompt ────────────────────────────────────────────────────────────────────────────────────────────────────
// notes-step/v3, byte for byte as measured (scripts/eval/notes-step-7965/lib.mjs NOTES_STEP_V3; md5 pinned below and by
// tests/unit/notes-step.test.ts against the eval's own construction).
export const NOTES_STEP_VERSION = 'v3';
export const NOTES_STEP_PROMPT = `You are writing the reader's notes for ONE page of a translated book. The English translation of the page is finished and will not change. Your notes are shown beside it, attached to its words; readers can toggle them off.

**Input:** the page's transcription (OCR) in the source language, the page's English translation, and the notes written for the previous page (for continuity: do not repeat a note the previous page already gives).

**Output contract (CRITICAL):**
- Your ENTIRE response is ONE JSON object: {"annotations": [{"type": "...", "s": 3, "anchor": "...", "body": "..."}, ...]}. Never address the reader or the requester; no introduction, no remark, no code fence.
- The English translation is shown with its sentences numbered ⟦1⟧, ⟦2⟧, ... "s" is the number of the sentence your anchor words are in.
- "anchor" is the words of that sentence the note attaches to, copied character for character from it (1 to 8 words; never include a ⟦n⟧ number). Never quote the transcription as an anchor, and never change, add or drop a letter of the translation's words.
- A definition attaches to the first sentence where the term appears.
- "type" is one of:
  - "note": interpretive notes, interpolated clarifications;
  - "definition": the meaning of a technical/foreign term the translation keeps in transliteration (the anchor is the term itself, the body its meaning);
  - "original": an important original phrase preserved for scholars (the anchor is its English in the translation, the body is original: "..." with the source's words copied from the transcription).
- A page that needs no note gets {"annotations": []}.

**Notes:**
1. Note originals when significant: embedded Latin/Greek/Hebrew phrases, titles and key terms, as original: "...". The original words must be on the page.
2. For foreign terms kept in transliteration, give the definition: Chesed → Mercy/Loving-kindness.
3. For interpolated clarifications: a note such as "from the aspect of the secret".
4. Explain a historical reference or a difficult phrase only where a general reader would be stuck without the note. Most pages need only a few notes, and some need none: a note the reader does not need is a cost, not a gift.
5. Say only what you are sure of. Do not explain a word the page does not clearly show (a garbled or uncertain reading gets no note), and do not state an identification, date, place, source or motive as fact unless the page or well-established knowledge supports it. If you are unsure, leave the note out; do not hedge it.
6. Style: a short, warm museum label.

**Examples of annotations:**
- {"type": "original", "s": 1, "anchor": "On the World and Religion", "body": "original: \\"De Seculo, & Religione\\""}
- {"type": "definition", "s": 4, "anchor": "prima materia", "body": "first matter"}
- {"type": "definition", "s": 6, "anchor": "calcination", "body": "heating to powder"}
- {"type": "definition", "s": 2, "anchor": "sefirot", "body": "divine emanations"}

**Words for breath, life and lifespan (in the text and in <gloss>, <term> and <note>):**
- Render these words by what they say in this source, never by a modern idea of a "life force" or "energy":
  - 氣 / qi: "breath", "vapour" or "air", as the context requires; where no one English word fits, keep <term>qi</term> <gloss>breath, vapour</gloss>. Never "vital energy", "life force" or "energy".
  - prāṇa: "breath" (its five kinds are breaths or winds); āyus: "lifespan"; 命: "life", "lifespan" or "allotted fate", as the context requires.
  - pneuma, spiritus, ruach, rlung, srog: "breath", "spirit", "wind" or "life", as the source uses the word.
- Write "life force", "vital force" or "vital energy" only where the source itself names such a force: vis vitalis, Lebenskraft, force vitale or an equivalent. A note may say what a word meant to its author; it must not add a later vitalist reading.

**Writing style for notes:**
- Never use em-dashes (—). Use commas, colons, semicolons, or separate sentences.
- Avoid: "delves into", "rich tapestry", "fascinating exploration", "sheds light on", "comprehensive", "intricate", "nuanced", "multifaceted", "offers a window into".
- Use short, direct sentences. Scholarly but accessible.
`;
export const NOTES_STEP_MD5 = '7bfab0d45a29a5f7d2938921205c5824';
if (md5(NOTES_STEP_PROMPT) !== NOTES_STEP_MD5) throw new Error(`notes-step: NOTES_STEP_PROMPT is not notes-step/${NOTES_STEP_VERSION} (md5 ${md5(NOTES_STEP_PROMPT)})`);
export const NOTES_STEP_SOURCE = `notes-step/${NOTES_STEP_VERSION}`;
/** The engine v3 was measured on (agy, subscription). */
export const NOTES_STEP_MODEL = AGY_BULK_MODEL;
/** The CLIs the step can call, each with the model it asks for when the caller names none (header: ENGINES). */
export const NOTES_STEP_ENGINES = Object.freeze({
  agy: Object.freeze({ model: AGY_BULK_MODEL }),
  claude: Object.freeze({ model: 'sonnet' }),
});
export const NOTES_STEP_ENGINE_DEFAULT = 'auto';
/** The engine a run was asked for: a key of NOTES_STEP_ENGINES, or 'auto'. Throws on any other name. */
export function notesStepEngine(name = process.env.NOTES_STEP_ENGINE || NOTES_STEP_ENGINE_DEFAULT) {
  if (name === 'auto' || Object.hasOwn(NOTES_STEP_ENGINES, name)) return name;
  throw new Error(`notes-step: unknown engine "${name}" (one of ${Object.keys(NOTES_STEP_ENGINES).join(', ')}, auto)`);
}
/** 'auto' → the engine family that translated the page (`translation.model`); any other engine is itself. */
export const engineForPage = (page, engine) => (engine !== 'auto' ? engine : /^claude/i.test(String(page?.translation?.model ?? '')) ? 'claude' : 'agy');
/** The call for one engine: (prompt, { model }) → { answer, problem, cls, usage, calls, model? }. */
async function engineCall(engine) {
  if (engine === 'claude') {
    const { claudeGatedTextCall } = await import('./claude-cli.mjs');
    return (prompt, o) => claudeGatedTextCall(prompt, { model: o.model, label: 'notes-step' });
  }
  const { gatedTextCall } = await import('./agy-cli.mjs');
  return (prompt, o) => gatedTextCall(prompt, { model: o.model, task: 'translate' });
}
/** The CLI lanes' wrapper line, for a JSON answer between markers (as the eval sent it). */
export const CLI_SUFFIX = '\n\nDo not open, read or write any file and do not use any tool: the text is above. Write the JSON object between two marker lines, <<<BEGIN>>> and <<<END>>>. Output nothing outside the markers: no preamble, no plan, no summary, no offers, no questions.\n';

/**
 * Translation prompts that write no notes: a page they made gets the notes step. The PLAIN prompt row (#1434 step 3)
 * carries this name. Matched on the stored `translation.prompt_name`.
 */
export const NOTES_FREE_PROMPT_NAMES = new Set(['Plain Translation']);
export const promptWritesNoNotes = (translation) => NOTES_FREE_PROMPT_NAMES.has(String(translation?.prompt_name ?? ''));

// ── anchors (moved from the eval harness; unchanged) ──────────────────────────────────────────────────────────────
export const fold = (s) => String(s).normalize('NFC').replace(/[‘’ʼ]/g, "'").replace(/[“”]/g, '"').replace(/\s+/g, ' ');

/** First JSON object of a reply (fences and stray prose tolerated). */
export function jsonOf(raw) {
  const t = String(raw || '').trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  try { return { j: JSON.parse(t), problem: null }; } catch { /* below */ }
  const a = t.indexOf('{'), b = t.lastIndexOf('}');
  if (a >= 0 && b > a) { try { return { j: JSON.parse(t.slice(a, b + 1)), problem: 'text around the JSON' }; } catch { /* below */ } }
  return { j: null, problem: 'not JSON' };
}

/**
 * The English cut into numbered sentences: [{ n, start, end }] over `text` (offsets into the original string).
 * A cut follows . ! ? ; or : plus white space, and every line break; empty pieces are dropped.
 */
export function segmentText(text) {
  const segs = [];
  const re = /[.!?;:]["'”’)\]]*[ \t]+|\n+/g;
  let from = 0, m;
  const push = (s, e) => {
    while (s < e && /\s/.test(text[s])) s++;
    while (e > s && /\s/.test(text[e - 1])) e--;
    if (e > s) segs.push({ n: segs.length + 1, start: s, end: e });
  };
  while ((m = re.exec(text))) { push(from, m.index + m[0].trimEnd().length); from = m.index + m[0].length; }
  push(from, text.length);
  return segs;
}

/** The English as the model sees it: ⟦n⟧ before each sentence, paragraph breaks kept. */
export function numberedText(text, segs = segmentText(text)) {
  let out = '', pos = 0;
  for (const s of segs) { out += text.slice(pos, s.start) + `⟦${s.n}⟧ `; out += text.slice(s.start, s.end); pos = s.end; }
  return out + text.slice(pos);
}

/** Every start offset of `needle` in `hay` (exact), or of its folded form when the fold keeps the length. */
function occurrences(hay, needle) {
  const at = [];
  if (!needle) return at;
  for (let i = hay.indexOf(needle); i >= 0; i = hay.indexOf(needle, i + 1)) at.push({ s: i, e: i + needle.length, how: 'exact' });
  if (at.length) return at;
  const fh = fold(hay), fn = fold(needle).trim();
  if (fn && fh.length === hay.length) for (let i = fh.indexOf(fn); i >= 0; i = fh.indexOf(fn, i + 1)) at.push({ s: i, e: i + fn.length, how: 'fuzzy' });
  return at;
}

/**
 * Where an anchor stands. Order: the named sentence, first occurrence there → 'segment'; unique in the page →
 * 'exact' / 'fuzzy'; the sentence before or after → 'near'; a definition's first occurrence in the page → 'first';
 * else 'repeated' (several places, none chosen) or null. Returns { how, occurrences, anchor? }.
 */
export function placeAnchorV2(text, segs, s, exact, type) {
  const clean = String(exact || '').replace(/⟦\d+⟧\s*/g, '').trim();
  if (!clean || !text) return { how: null, occurrences: 0 };
  const all = occurrences(text, clean);
  const inSeg = (n) => {
    const g = segs.find((x) => x.n === n);
    return g ? all.filter((o) => o.s >= g.start && o.e <= g.end) : [];
  };
  const hit = (o, how) => ({ how, occurrences: all.length, anchor: spanAnchor(text, o.s, o.e) });
  const n = s == null || s === '' ? NaN : Number(s);   // a missing "s" is no sentence, not sentence 0
  if (Number.isInteger(n)) {
    const here = inSeg(n);
    if (here.length) return hit(here[0], 'segment');
  }
  if (all.length === 1) return hit(all[0], all[0].how);
  if (Number.isInteger(n)) for (const m of [n - 1, n + 1]) { const near = inSeg(m); if (near.length) return hit(near[0], 'near'); }
  if (all.length > 1 && type === 'definition') return hit(all[0], 'first');
  return all.length > 1 ? { how: 'repeated', occurrences: all.length } : { how: null, occurrences: 0 };
}

/** Anchors the v2/v3 gate counted as resolved; 'first' (a definition's first occurrence) is stored too. */
export const STORED_ANCHORS = new Set(['segment', 'exact', 'fuzzy', 'near', 'first']);

// ── request and reply ─────────────────────────────────────────────────────────────────────────────────────────────
/** `Title: … | Author: … | Date: …`, as translationPromptHeader writes the source-work line. */
export function sourceWorkLine(book) {
  const parts = [];
  if (book?.display_title || book?.title) parts.push(`Title: ${book.display_title || book.title}`);
  if (book?.author) parts.push(`Author: ${book.author}`);
  if (book?.year || book?.published) parts.push(`Date: ${book.year || book.published}`);
  return parts.join(' | ');
}

/** One notes-step call: transcription + clean English (numbered) + the previous page's notes. As the eval built it. */
export function notesStepRequest({ ocr, translation, prevNotes = [], sourceLanguage, sourceWork }) {
  const prev = prevNotes.length ? prevNotes.map((n) => `- [${n.type}] on "${n.anchor}": ${n.body}`).join('\n') : '(none)';
  return `${NOTES_STEP_PROMPT}
**Source language:** ${sourceLanguage}
${sourceWork ? `**Source work:** ${sourceWork}\n` : ''}
**Transcription of this page:**
${ocr}

**English translation of this page, sentences numbered (anchor your notes to these words):**
${numberedText(translation)}

**Notes on the previous page:**
${prev}
${CLI_SUFFIX}`;
}

const TYPES = new Set(['note', 'definition', 'original']);
/** A stored annotation (translation-text.mjs's flat shape), drawn by the reader as a <note> after its anchor. */
const stored = (type, anchor, body) => ({ type, exact: anchor.exact, prefix: anchor.prefix, suffix: anchor.suffix, start: anchor.start, end: anchor.end, body, kind: 'commentary', tag: 'note', by: 'notes-step' });

/**
 * A notes-step reply → { ok, problem, annotations (stored shape, every anchor resolved in `text`), dropped }.
 * `dropped`: [{ type, anchor, why }] for notes left out (anchor not found, or several places and none named, or the
 * composed page would not render). ok=false only when the reply is not the JSON object asked for.
 * `marks`: the page's own parsed annotations (stored shape), which the notes must compose WITH; they are not returned.
 */
export function parseNotesStep(raw, text, { marks = [] } = {}) {
  const { j, problem } = jsonOf(raw);
  if (!j || !Array.isArray(j.annotations)) return { ok: false, problem: problem || 'no "annotations" array', annotations: [], dropped: [] };
  const segs = segmentText(text);
  const annotations = [], dropped = [];
  for (const a of j.annotations) {
    if (!a || typeof a !== 'object' || !String(a.body ?? '').trim()) continue;
    const type = TYPES.has(String(a.type).toLowerCase()) ? String(a.type).toLowerCase() : 'note';
    const exact = typeof a.anchor === 'string' ? a.anchor : typeof a.exact === 'string' ? a.exact : '';
    const p = placeAnchorV2(text, segs, a.s, exact, type);
    if (!p.anchor || !STORED_ANCHORS.has(p.how)) { dropped.push({ type, anchor: exact, why: p.how || 'not found' }); continue; }
    const s = stored(type, p.anchor, String(a.body).trim());
    // The reader's own composer, one note at a time: a note it cannot put back is left out, not the page.
    if (layerMarkup(text, [...marks, s]) === null) { dropped.push({ type, anchor: exact, why: 'does not compose' }); continue; }
    annotations.push(s);
  }
  if (annotations.length && layerMarkup(text, [...marks, ...annotations]) === null) {
    return { ok: true, problem: 'notes do not compose together', annotations: [], dropped: [...dropped, ...annotations.map((x) => ({ type: x.type, anchor: x.exact, why: 'set does not compose' }))] };
  }
  return { ok: true, problem, annotations, dropped };
}

/** The previous page's notes as the step sees them: its current notes-step doc, else its inline notes. */
export function previousNotesOf(prevPage, prevDoc) {
  if (prevDoc?.annotations) return prevDoc.annotations.filter((a) => TYPES.has(a.type) && a.body).map((a) => ({ type: a.type, anchor: a.exact || '', body: String(a.body).trim() }));
  const data = prevPage?.translation?.data;
  if (!data) return [];
  return splitAnnotations(data).annotations
    .filter((a) => a.kind === 'commentary' && TYPES.has(a.type) && a.body && !a.malformed)
    .map((a) => ({ type: a.type, anchor: a.anchor?.exact || '', body: String(a.body).trim() }));
}

/** The doc the step writes for one page and run. */
export function notesStepDoc({ page, run_id, data_hash, parsed, marks = [], model, call = null, created_at = new Date() }) {
  return {
    page_id: page.id, book_id: page.book_id ?? null, source: NOTES_STEP_SOURCE, run_id: String(run_id), anchor_kind: 'model',
    data_hash, annotations: [...marks, ...parsed.annotations], marks: marks.length, notes: parsed.annotations.length, created_at, model, prompt_md5: NOTES_STEP_MD5,
    ...(parsed.problem && { problem: parsed.problem }), dropped: parsed.dropped.length, ...(parsed.dropped.length && { dropped_notes: parsed.dropped.slice(0, 20) }),
    ...(call && { call }),
  };
}

// ── owed pages ────────────────────────────────────────────────────────────────────────────────────────────────────
/**
 * Pages a run could not note (a quota stop) are OWED: their ids go to a file on the box, and the next run notes them
 * first. Without it a book the lane finished would keep un-noted pages until someone ran the catch-up by hand.
 */
export const NOTES_OWED_FILE = process.env.NOTES_STEP_OWED_FILE || '/var/log/sourcelibrary/notes-step-owed.txt';
export function readOwed(file = NOTES_OWED_FILE) {
  try { return fs.readFileSync(file, 'utf8').split('\n').map((l) => l.trim()).filter(Boolean); } catch { return []; }
}
/** At most this many ids are kept owed (newest last); a page that never gets a usable reply must not grow it forever. */
export const NOTES_OWED_MAX = 5000;
export function writeOwed(ids, file = NOTES_OWED_FILE) {
  const keep = [...new Set(ids)].slice(-NOTES_OWED_MAX);
  try { fs.writeFileSync(file, keep.join('\n') + (keep.length ? '\n' : '')); } catch (e) { console.warn(`[notes-step] owed list not written (${file}): ${e?.message || e}`); }
}

// ── the writer ────────────────────────────────────────────────────────────────────────────────────────────────────
const PAGE_PROJECTION = { _id: 0, id: 1, book_id: 1, page_number: 1, 'ocr.data': 1, 'translation.data': 1, 'translation.text': 1, 'translation.text_from': 1, 'translation.prompt_name': 1, 'translation.prompt_version': 1, 'translation.model': 1 };

/** The newest current doc of this source for each page id (data_hash = hash of its stored data). */
async function currentDocs(db, pages) {
  const want = new Map(pages.filter((p) => p?.translation?.data).map((p) => [p.id, contentHash(p.translation.data)]));
  if (!want.size) return new Map();
  const docs = await db.collection(ANNOTATIONS_COLLECTION).find({ page_id: { $in: [...want.keys()] }, source: NOTES_STEP_SOURCE }, { projection: { _id: 0, page_id: 1, data_hash: 1, annotations: 1, created_at: 1 } }).sort({ created_at: -1 }).toArray();
  const out = new Map();
  for (const d of docs) if (!out.has(d.page_id) && want.get(d.page_id) === d.data_hash) out.set(d.page_id, d);
  return out;
}

/** Why a page gets no notes-step call, or null. */
export function notesStepSkip(page, { hasCurrentDoc = false } = {}) {
  if (!page?.translation?.data) return 'no translation';
  if (!promptWritesNoNotes(page.translation)) return 'prompt writes its own notes';
  if (!translationTextIsCurrent(page.translation)) return 'translation.text not current';
  if (!getTranslationText(page).trim()) return 'empty text';
  if (!String(page.ocr?.data ?? '').trim()) return 'no transcription';
  if (hasCurrentDoc) return 'already noted';
  return null;
}

/**
 * Write the notes for `pageIds` (any order; run in book and page order, one call at a time, so each page sees the
 * notes just written for the page before it).
 * @param {import('mongodb').Db} db
 * @param {string[]} pageIds
 * @param {{ runId: string, apply?: boolean, engine?: string, model?: string, call?: Function, log?: Function, books?: Map<string, object> }} opts
 *   engine: a key of NOTES_STEP_ENGINES or 'auto' (header: ENGINES); model: asked of every page's engine in place of
 *   that engine's own.
 *   call(prompt, { model }) → gatedTextCall's result ({ answer, problem, cls, usage, calls }); injected by tests, and
 *   then used for every page whatever the engine.
 * @returns {Promise<{ noted: number, notes: number, empty: number, skipped: object, failed: object, stopped: string|null, left: string[] }>}
 *   left: page ids still owed a doc (a failed call or reply, text changed during the call, or a page of an engine that
 *   answered quota this run: that engine is not called again, the other engine's pages go on); stopped: the first quota.
 *   The caller keeps `left` for its next run.
 */
export async function runNotesStep(db, pageIds, { runId, apply = false, engine, model, call, log = console.log, books = new Map(), engines = undefined } = {}) {
  if (!runId) throw new Error('runNotesStep: runId is required (one doc per page and run)');
  const asked = notesStepEngine(engine);
  const engineCalls = new Map(); // engine → its call, loaded when a page first needs it
  const callFor = async (e) => call ?? engineCalls.get(e) ?? engineCalls.set(e, await engineCall(e)).get(e);
  const tally = { noted: 0, notes: 0, empty: 0, skipped: {}, failed: {}, stopped: null, left: [] };
  const bump = (o, k) => { o[k] = (o[k] || 0) + 1; };
  const ids = [...new Set(pageIds)];
  if (!ids.length) return tally;
  const pages = await db.collection('pages').find({ id: { $in: ids } }, { projection: PAGE_PROJECTION }).toArray();
  pages.sort((a, b) => String(a.book_id).localeCompare(String(b.book_id)) || a.page_number - b.page_number);
  const have = await currentDocs(db, pages);
  const written = new Map(); // page id → the doc this run wrote (a dry run's too), for the next page's continuity
  // #2182: an engine infrastructure/engines.json marks unavailable is owed its pages, never called (as after a quota
  // stop); the other engine's pages go on. An injected `call` (tests) reads the file only when `engines` is passed.
  const table = engines !== undefined ? engines : call ? null : enginesOrNull().table;
  const offEngines = new Set(Object.keys(NOTES_STEP_ENGINES).filter((e) => engineSkipLine(table, e === 'claude' ? 'meter:climits' : 'meter:agy', 'x')));
  for (const e of offEngines) log(`  ${engineSkipLine(table, e === 'claude' ? 'meter:climits' : 'meter:agy', 'notes-step').replace(/ Exit 0\.$/, ` Its pages are owed.`)}`);
  const quotaHit = new Set(); // engines that answered quota this run: their remaining pages are owed, not called
  for (const page of pages) {
    const why = notesStepSkip(page, { hasCurrentDoc: have.has(page.id) });
    if (why) { bump(tally.skipped, why); continue; }
    if (!books.has(page.book_id)) books.set(page.book_id, await db.collection('books').findOne({ id: page.book_id }, { projection: { _id: 0, id: 1, language: 1, title: 1, display_title: 1, author: 1, year: 1, published: 1 } }));
    const book = books.get(page.book_id);
    const prev = await db.collection('pages').findOne({ book_id: page.book_id, page_number: page.page_number - 1 }, { projection: PAGE_PROJECTION });
    const prevDoc = prev ? written.get(prev.id) ?? (await currentDocs(db, [prev])).get(prev.id) : null;
    const text = getTranslationText(page);
    // The page's own marks (what the door's inline doc holds for this text): they go in the notes doc with the notes.
    const marks = translationLayers(page.translation.data, { promptVersion: page.translation.prompt_version }).annotations;
    if (marks.length && layerMarkup(text, marks) === null) { bump(tally.skipped, 'page marks do not compose (the reader parses this page live)'); continue; }
    const prompt = notesStepRequest({ ocr: page.ocr.data, translation: text, prevNotes: previousNotesOf(prev, prevDoc), sourceLanguage: book?.language || 'Latin', sourceWork: sourceWorkLine(book) });
    const pageEngine = engineForPage(page, asked);
    // A quota stop is per engine (#2245): a suspended agy must not keep a Claude page behind it from its notes.
    if (quotaHit.has(pageEngine) || offEngines.has(pageEngine)) { tally.left.push(page.id); continue; }
    const askedModel = model ?? NOTES_STEP_ENGINES[pageEngine].model;
    const r = await (await callFor(pageEngine))(prompt, { model: askedModel });
    if (r.cls === 'quota') { quotaHit.add(pageEngine); tally.stopped ??= `quota at ${page.id}`; tally.left.push(page.id); log(`  notes-step: QUOTA (${pageEngine}) at p.${page.page_number} (${page.book_id}); no more ${pageEngine} calls this run, its pages are picked up by the next run`); continue; }
    if (r.cls || r.problem) { bump(tally.failed, r.cls || `reply: ${r.problem}`); tally.left.push(page.id); log(`  notes-step p.${page.page_number}: ${r.cls || r.problem}`); continue; }
    const parsed = parseNotesStep(r.answer, text, { marks });
    if (!parsed.ok) { bump(tally.failed, parsed.problem); tally.left.push(page.id); log(`  notes-step p.${page.page_number}: ${parsed.problem}`); continue; }
    // `model`: the exact id that answered when the CLI reports one (claude resolves an alias), else the one asked for.
    const doc = notesStepDoc({ page, run_id: runId, data_hash: contentHash(page.translation.data), parsed, marks, model: r.model || askedModel,
      call: { engine: pageEngine, usage: r.usage ?? null, calls: r.calls ?? 1, prompt_chars: prompt.length, ...(r.effort && { effort: r.effort }), ...(r.model && r.model !== askedModel && { model_requested: askedModel }) } });
    if (apply) {
      // Re-read the text the notes were written for: a page rewritten during the call gets no doc for its old text.
      const now = await db.collection('pages').findOne({ id: page.id }, { projection: { 'translation.data': 1 } });
      if (contentHash(now?.translation?.data ?? '') !== doc.data_hash) { bump(tally.skipped, 'text changed during the call'); tally.left.push(page.id); continue; }
      await db.collection(ANNOTATIONS_COLLECTION).bulkWrite([annotationsInsertOp(doc)], { ordered: false });
    }
    written.set(page.id, doc);
    tally.noted++;
    tally.notes += doc.notes;
    if (!doc.notes) tally.empty++;
    log(`  notes-step p.${page.page_number}: ${doc.notes} note(s)${marks.length ? ` + ${marks.length} page mark(s)` : ''}${doc.dropped ? `, ${doc.dropped} dropped` : ''}${apply ? '' : ' (dry run)'}`);
  }
  return tally;
}
