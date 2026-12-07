/**
 * translate-core — the one door for writing a page translation (issue #3725).
 *
 * Every code path that produces a translation (worker, batch collector, repair
 * script, one-off) must go through this module rather than carrying its own
 * copy of the logic. The door enforces the four promises of the pipeline:
 *
 *   1. The MODEL is chosen by routing (getTranslateModelForBook), never
 *      hardcoded — BPH books get full flash, everything else (Latin AND
 *      non-Latin scripts) gets lite. Translation routing differs from OCR
 *      routing on purpose since #4759; see getTranslateModelForBook.
 *   2. The PROMPT comes from the `prompts` DB collection (loadTranslationPrompts),
 *      and every written page records which prompt produced it.
 *   3. Nothing is overwritten without a `page_revisions` snapshot first
 *      (writePageTranslation does this internally — callers cannot forget it).
 *   4. The book's cached counters are recomputed with the canonical
 *      visible-pages convention (syncBookTranslationCounters → page-counts.mjs).
 *
 * TS twin for API routes: src/lib/types/ai-models.ts (routing) +
 * src/lib/prompts.ts (prompt fetch) + src/lib/page-counts.ts (counters).
 * Parity is pinned by tests/unit/translate-core-parity.test.ts — if you change
 * routing here or in ai-models.ts, change both or the suite fails.
 */

import { isStagedLeaf } from './split-stage.mjs';
import { hasPublishedFacingTranslation, leafRole } from './facing-translation.mjs';
import { createHash, randomBytes } from 'crypto';
import { existsSync } from 'fs';
import { recountBook, VISIBLE_PAGE_MATCH } from './page-counts.mjs';
import { saveRevisionBeforeOverwrite } from './page-revisions.mjs';
import { loopVerdict } from './ocr-loop-guard.mjs';
import { illegibleGateEnabled, illegibleSourceVerdict } from './illegible-source-gate.mjs';
import { stripMarkupTags } from './strip-markup-tags.mjs';
import { stripAnchor } from './block-page-guard.mjs';
import { repairAnnotationTags } from './annotation-tag-repair.mjs';
import { guardStray, strayScriptVerdict, STRAY_SCRIPT_REASON } from './stray-script.mjs';
import { checkNeighbours } from './neighbour-guard.mjs';
import { guardTranslationText } from './translation-write-guard.mjs';
import { checkWrittenText, writeGuardReason } from './write-text-guard.mjs';
export { STRAY_SCRIPT_REASON };
import { CLEAR_STALE_UNSET } from './stale-translation.mjs';
import { createRequire } from 'node:module';
import { translateEngineFor, tableRowFor, validateTranslationTable, translateLaneForBook as laneFromTable, cliBookFilter, CLI_TRANSLATE_HOLD } from './translation-routing.mjs';

export { CLI_TRANSLATE_HOLD };
import { resolvePageBreak, lookaheadSnippet, LOOKAHEAD_CLAUSE } from './page-break-devices.mjs';
import { echoedSource, refusableReasoningLeak, REASONING_LEAK_REASON } from './page-integrity.mjs';
export { REASONING_LEAK_REASON };
import { unwrapHiddenTranslation, hidesPageInMeta, HIDDEN_META_REASON, HIDDEN_META_MIN_WORDS } from './hidden-translation.mjs';
export { hidesPageInMeta, HIDDEN_META_REASON, HIDDEN_META_MIN_WORDS };
import { englishSource } from './same-language.mjs';
import { countLeafBreaks, leafBreakNote, leafUnitsHealth, dropLeafSeamBreaches } from './leaf-break.mjs';
export { dropLeafSeamBreaches };

export const MODEL_FLASH = 'gemini-3-flash-preview';
export const MODEL_LITE = 'gemini-3.1-flash-lite';

/**
 * Mirror of LATIN_SCRIPT_LANGUAGES in src/lib/types/ai-models.ts — the
 * allowlist of languages safe for the cheaper lite model. Allowlist (not
 * denylist) so unknown/null routes to the safer full model.
 *
 * NOTE: Malay is deliberately absent. Our Malay holdings are mostly Jawi
 * (Arabic-script) manuscripts — flash-lite garbles them into confident
 * nonsense (2026-07-18 Hikayat Tanah Hitu pilot). Malay must route to full
 * flash. A drifted copy of this list in translate-worker.mjs used to include
 * it, which is exactly why the copies were consolidated here. A second pair of
 * drifted copies, on the OCR side, carried it until 2026-09-04 — batch OCR now
 * reads this list too, via scripts/lib/ocr-routing.mjs. Do not paste this list
 * anywhere; import it. Parity across all three surviving implementations is
 * pinned by tests/unit/translate-core-parity.test.ts.
 */
export const LATIN_SCRIPT_LANGUAGES = new Set([
  'english', 'en', 'eng',
  'latin', 'la', 'lat',
  'french', 'fr', 'fra',
  'italian', 'it', 'ita',
  'spanish', 'es', 'spa',
  'portuguese', 'pt', 'por',
  'romanian', 'ro', 'ron', 'rum',
  'catalan', 'ca', 'cat',
  'german', 'de', 'deu', 'ger',
  'dutch', 'nl', 'nld', 'dut',
  'swedish', 'sv', 'swe',
  'norwegian', 'no', 'nor',
  'danish', 'da', 'dan',
  'finnish', 'fi', 'fin',
  'icelandic', 'is', 'isl', 'ice',
  'welsh', 'cy', 'cym', 'wel',
  'irish', 'ga', 'gle',
  'polish', 'pl', 'pol',
  'czech', 'cs', 'ces', 'cze',
  'slovak', 'sk', 'slk', 'slo',
  'slovenian', 'sl', 'slv',
  'croatian', 'hr', 'hrv',
  'hungarian', 'hu', 'hun',
  'estonian', 'et', 'est',
  'latvian', 'lv', 'lav',
  'lithuanian', 'lt', 'lit',
  'albanian', 'sq', 'sqi', 'alb',
  'turkish', 'tr', 'tur',
  'indonesian', 'id', 'ind',
  'vietnamese', 'vi', 'vie',
  'tagalog', 'tl', 'tgl', 'filipino',
  'swahili', 'sw', 'swa',
]);

export function isLatinScriptLanguage(language) {
  if (!language) return false;
  return LATIN_SCRIPT_LANGUAGES.has(String(language).toLowerCase().trim());
}

/**
 * THE model routing for TRANSLATION. TS twin: getTranslateModelForBook in
 * src/lib/types/ai-models.ts (the Lambda sink). Parity between the two is
 * pinned by tests/unit/translate-core-parity.test.ts.
 *
 * This DELIBERATELY DIFFERS from OCR routing (getOcrModelForBook in
 * ocr-routing.mjs / getModelForBook in ai-models.ts) — issue #4759:
 *
 * - BPH books: full flash (partner institution's manuscripts).
 * - Tibetan: full flash (#4742 — measured exception, see isTibetanBook).
 * - Greek, Hebrew/Aramaic, Arabic, Persian, Sanskrit, Pali, Chinese: full
 *   flash (#5695, measured against published human translations — see
 *   isFlashMeasuredLanguage).
 * - Everything else (Latin-script languages, and non-Latin scripts nobody has
 *   measured yet — Syriac, Japanese, Armenian, Russian, …): flash-lite.
 *
 * OCR keeps its non-Latin carve-out because flash-lite hallucinates when
 * VISUAL decoding is hard (#1726: a Bhutanese astrological text read as a
 * "ritual manual for weather control"). Translation reads `ocr.data` as
 * text — no visual decoding — and #1726 offered no translation evidence
 * when it swept translation along. The only translation A/B on record (#467,
 * six languages) favoured lite, and the free observational read over the
 * Mar 27 – May 12 2026 lite era (scripts/eval/results/translation-model-obs-*)
 * found no faithfulness gap. Worth ~$12K over 5.4M untranslated pages.
 * Do not "fix" this back into parity with OCR without new evidence.
 *
 * READ FROM THE TABLE (#7170): the rules above are the rows of translation-routing-table.json
 * (bph, tibetan, flash-measured; default lite), which the TS twin reads too. A routing change is a
 * reviewed edit of that file, proposed by scripts/eval/estimator/routing/derive_routes.py; the
 * evidence comments here and on the helpers below stay as the history of why each row exists.
 */
export const TRANSLATION_ROUTING_TABLE = Object.freeze(
  validateTranslationTable(createRequire(import.meta.url)('./translation-routing-table.json'), [MODEL_FLASH, MODEL_LITE]),
);

export function getTranslateModelForBook(book) {
  return translateEngineFor(TRANSLATION_ROUTING_TABLE, book);
}

/**
 * The CHANNEL for this book (#7075): { channel: 'cli', engine, reader, model, row } when a `channel: "cli"` row of the
 * table fits, else { channel: 'batch', engine, row }. getTranslateModelForBook stays the Batch engine (a cli row is
 * invisible to it); the pipeline orchestrator asks this first and holds a cli book (CLI_TRANSLATE_HOLD) instead of
 * dispatching it to the API.
 */
export function translateLaneForBook(book) {
  return laneFromTable(TRANSLATION_ROUTING_TABLE, book);
}

/** The Mongo filter for the books translateLaneForBook sends to a cli lane (cliBookFilter over the table, #7263). */
export const CLI_TRANSLATE_BOOK_FILTER = cliBookFilter(TRANSLATION_ROUTING_TABLE);

/**
 * Languages where flash measurably beats lite at TRANSLATION, judged blind
 * against published human translations (#5695, 2026-10-03; two Opus judges,
 * controls passed, A-vs-A lite floor ≈ 0). Flash − lite fidelity on a 1–5
 * scale: Greek +0.32 (75 pages; print +0.38, manuscripts 0.00 — there the
 * OCR is the problem), Hebrew/Aramaic/Arabic/Persian +0.53 (52), Sanskrit/
 * Pali/classical Chinese +0.40 (64; reversed statements 15 → 6 per 100 pages).
 * Latin (+0.22) and the Latin-script vernaculars (+0.21) also gained, but
 * stayed on lite then (routes are now the router table, .claude/docs/routing.md).
 * Matches the book's FIRST language label, so "Greek-Latin" and
 * "Hebrew and Aramaic" route here and "Latin; Greek" does not.
 */
export function isFlashMeasuredLanguage(book) {
  return tableRowFor(TRANSLATION_ROUTING_TABLE, { language: book?.language })?.id === 'flash-measured';
}

/**
 * Tibetan is the one measured exception to "non-Latin translates on lite" (#4742,
 * 2026-09-25). On 21 Kanjur pages judged blind against the 84000 English, lite
 * inverted a comparative negation ("does not approach a hundredth of the merit")
 * on both pages carrying it, collapsed a four-fold emptiness enumeration, and
 * misparsed the ṛddhipāda formula; flash-preview got all three right (median
 * fidelity 5 vs lite 5/4, invention 2.4% vs 4.8%). #4759's evidence was general
 * and did not include Buddhist canonical Tibetan. Matches "Tibetan" and the
 * compound labels that start with it ("Tibetan (script); Tibetan; Chinese").
 */
export function isTibetanBook(book) {
  return /^\s*tibetan\b/i.test(String(book?.language ?? ''));
}

/**
 * Safety settings required on EVERY translation call: without BLOCK_NONE,
 * pre-1930 public-domain works trip RECITATION/safety refusals page after page
 * (2026-03-28 lesson). The pre-1930 note added by buildTranslationPrompt is
 * the other half of that fix.
 */
export const SAFETY_SETTINGS = [
  { category: 'HARM_CATEGORY_HARASSMENT', threshold: 'BLOCK_NONE' },
  { category: 'HARM_CATEGORY_HATE_SPEECH', threshold: 'BLOCK_NONE' },
  { category: 'HARM_CATEGORY_SEXUALLY_EXPLICIT', threshold: 'BLOCK_NONE' },
  { category: 'HARM_CATEGORY_DANGEROUS_CONTENT', threshold: 'BLOCK_NONE' },
  { category: 'HARM_CATEGORY_CIVIC_INTEGRITY', threshold: 'BLOCK_NONE' },
];

/**
 * Load the default translation + english_modernization prompts from the DB.
 * Throws if either is missing — a silent hardcoded fallback is how prompt
 * provenance was lost before; scripts should fail loudly instead.
 *
 * Returns { translation, english }, each { text, ref } where ref carries
 * { id, name, version, content_hash } for page provenance stamping.
 */
export async function loadTranslationPrompts(db) {
  const load = async (type) => {
    const doc = await db.collection('prompts').findOne(
      { type, is_default: true },
      { sort: { version: -1 } }
    );
    if (!doc?.content) {
      throw new Error(
        `[translate-core] No default '${type}' prompt in the prompts collection — seed it before running (prompts are DB-owned, never hardcoded).`
      );
    }
    return {
      text: doc.content,
      ref: {
        id: doc._id?.toString(),
        name: doc.name,
        version: doc.version,
        content_hash: doc.content_hash
          || createHash('md5').update(doc.content).digest('hex'),
      },
    };
  };
  return {
    translation: await load('translation'),
    english: await load('english_modernization'),
  };
}

/** English books are modernized, not translated. */
export function isEnglishBook(book) {
  return (book?.language || '').toLowerCase().trim() === 'english';
}

/**
 * Why this page must not go to a translation model, or null (#5154). Derek, 2026-09-30: "I
 * don't want to do any more English-English translations, just OCR." An English book is never
 * translated (its reading text is the transcription; modernization is reader-triggered only,
 * #4958), and an English page inside any book is copied by the realtime worker or skipped by the
 * batch lanes — never paraphrased. The page test is evidence, not the tag: same-language.mjs.
 */
export function sameLanguageReason({ book, page } = {}) {
  if (isEnglishBook(book)) return 'english-book';
  if (page && englishSource(page.ocr?.data).english) return 'english-page';
  if (page && facingEditionLeaf(book, page)) return FACING_EDITION_REASON;
  return null;
}

/** sameLanguageReason's answer for a leaf of a facing-page edition (#1256). */
export const FACING_EDITION_REASON = 'facing-edition';

/**
 * A leaf of a FACING-PAGE EDITION (#1256; `books.facing_translation`, #8321: a Loeb, the original on the left leaf,
 * the published English on the right): an original leaf's English is the printed English on the leaf beside it, and an
 * English leaf serves its own transcription, so no lane writes a stored English for either. The rule is the one the
 * split swap already lets these books in by (split-stage.mjs swapTranslatable): the book carries the flag and the
 * leaf has a role (facing-translation.mjs leafRole). A leaf too short to say (a colophon, a half-title) still gets
 * English. Needs `book.facing_translation`: a caller whose book projection leaves it out gets the old answer.
 */
export function facingEditionLeaf(book, page) {
  return hasPublishedFacingTranslation(book) && leafRole(page?.ocr?.data) !== null;
}

/**
 * Build the full user prompt for one page, mirroring the production worker:
 * language substitution, source-work metadata, the pre-1930 public-domain
 * note, the page text, and previous-page continuity (the chain that makes
 * translation sequential — see the pipeline explainer).
 */

// The previous page's translation, as continuity context. Three shapes have
// been measured on the pinned 58-seam sample (PR #4912, blind judge):
//
//   head      first 2,000 chars + '...'         production 2025-12-12 → 2026-09-22
//   tail      last 2,000 chars, blocks stripped  PR #4970, lost to head 13–24
//   hybrid    head 600 + […] + tail 1,400 + blocks   this — 13–16, a tie with head
//
// The head could not see the seam it was told to continue (#4968): on 5.5% of
// production seams page N ends mid-sentence and N+1 restarts the clause. But
// the tail alone lost the things the head carried, and the judge said which:
// running headers, page numbering, quote style, capitalisation, and name and
// term consistency — the last of which the <summary>/<keywords> blocks help
// with. So the hybrid keeps both ends and the blocks.
//
// Honest about the evidence: no variant beat another decisively. 19 of the 56
// judged prompts were byte-identical (short pages, where hybrid ≡ head) and
// the judge still split 6–5 on those, a 52.6% noise floor that the hybrid's
// 52.7% sits exactly on. The hybrid is chosen because it strictly contains
// what the head carried AND fixes the blind seam, not because it won.
export const CONTINUITY_CONTEXT_CHARS = 2000;
const CONTINUITY_HEAD_CHARS = 600;
const CONTINUITY_TAIL_CHARS = 1400;

/**
 * The prompt fragment carrying the previous page's translation. Empty string
 * when there is nothing to continue from.
 */
export function continuityContext(previousTranslation, { english = false } = {}) {
  if (!previousTranslation) return '';
  const raw = String(previousTranslation);
  // The blocks that close a page: dropped from the body so they cannot eat the
  // window, then re-appended whole — they name the page's people and terms.
  const blocks = (raw.match(/<(summary|keywords)(?:\s[^>]*)?>[\s\S]*?<\/\1>/gi) || []).join('\n');
  const body = raw.replace(/<(meta|summary|keywords|vocab|warning)(?:\s[^>]*)?>[\s\S]*?<\/\1>/gi, '').trim();
  if (!body && !blocks) return '';
  const core = body.length <= CONTINUITY_CONTEXT_CHARS
    ? body
    : `${body.slice(0, CONTINUITY_HEAD_CHARS)}\n[…]\n${body.slice(-CONTINUITY_TAIL_CHARS)}`;
  // The trailing '...' is production's own mark that the page is cut off here.
  // A page whose text already ends in an ellipsis would otherwise read
  // '......' — the one deliberate departure from the string that was judged,
  // and a cosmetic one (the arm carried the artifact and still tied).
  const seed = `${core}${blocks ? `\n${blocks}` : ''}...`.replace(/(?:\.\.\.|…)\s*\.\.\.$/, '...');
  return english
    ? `\n\n**Previous page (modernized) for continuity:**\n${seed}`
    : `\n\n**Previous page translation for continuity:**\n${seed}`;
}

/**
 * The part of a translation prompt that depends only on the book: the base
 * prompt from the DB with its placeholders filled, the source-work line and the
 * public-domain note. Shared by the single-page prompt below and the Batch API
 * lane's multi-page block prompt (translate-batch-seam.mjs), so the two cannot
 * drift apart.
 */
export function translationPromptHeader({ prompts, book }) {
  const english = isEnglishBook(book);
  const base = english ? prompts.english : prompts.translation;
  let prompt = base.text
    .replace('{source_language}', book?.language || 'Latin')
    .replace('{target_language}', 'English')
    .replace('{language}', book?.language || 'Latin');

  const parts = [];
  if (book?.display_title || book?.title) parts.push(`Title: ${book.display_title || book.title}`);
  if (book?.author) parts.push(`Author: ${book.author}`);
  if (book?.year || book?.published) parts.push(`Date: ${book.year || book.published}`);
  if (parts.length) prompt += `\n\n**Source work:** ${parts.join(' | ')}`;

  const year = parseInt(book?.year || book?.published, 10);
  if (year && year < 1930) {
    prompt += `\n\n**Note:** This is a public domain work published in ${year}. It is not under copyright.`;
  }
  return { prompt, promptRef: base.ref, isEnglish: english };
}

/**
 * Page-break devices (#5103) — OFF by default; production is unchanged until a measured flip.
 *
 * The source-grounded seam judge (EXPERIMENTS.md 2026-09-25 late) found production defective at
 * 10 of 12 breaks where the page ends on a catchword or a split word, and at 3 in 4 mid-flow breaks
 * overall. The translator is told nothing about either device and sees only the previous page's
 * translation, never the next page's source. Four pieces, each switchable so a test can prove it
 * carries weight (tests/unit/translate-page-break.test.ts):
 *
 *   splitWords   "Augspur-" | "gischen" is joined onto the page where it begins and the fragment is
 *                removed from the next page's translatable text          (page-break-devices.mjs)
 *   catchwords   a trailing catchword is removed from the page's text and named as a printer's device
 *   lookahead    the SOURCE of the next page's first sentence is sent as context, so a sentence that
 *                crosses the break is translated knowing how it ends
 *   rule         one prompt line naming catchwords and split words
 *
 * Pass `pageBreak: PAGE_BREAK_FIX` with `prevOcrText` / `nextOcrText` to enable. With `pageBreak`
 * absent the prompt is byte-identical to what it was before this option existed.
 */
export const PAGE_BREAK_FIX = Object.freeze({ splitWords: true, catchwords: true, lookahead: true, rule: true, leafBreaks: true });

/**
 * Leaf seams (#5260): a page whose OCR carries `<leaf-break/>` (two leaves photographed on one
 * frame, read per leaf — the Tibetan EAP captures) is a FIFTH piece of the same option, handled
 * where the page-break devices are and switchable like them (`leafBreaks`). It fires only on a
 * page that carries the marker; every other page is byte-identical with or without it. The note
 * and the rule line live in scripts/lib/leaf-break.mjs with the marker's other consumers.
 */
export const LEAF_BREAK_RULE = '**Leaf breaks:** the marker <leaf-break/> divides leaves that share one page image and are not continuous. Each leaf is translated on its own; the marker is written back on its own line between the translated leaves, and no sentence is carried, completed or moved across it.';

export const PAGE_BREAK_RULE ='**Page breaks:** a catchword (the next page\'s first word printed again at the foot of this page) is a printer\'s device, not text: never translate it. A word split by a hyphen at the page break is one word: translate it once, on the page where it begins. A sentence that runs across the break is translated in the light of how it continues, but only this page\'s words are rendered here: never repeat or complete the next page\'s words.';

/**
 * The SCOPED form (#5103, the flip candidate): edits + rule line, no lookahead, and applied only to a
 * page that actually ends on (or begins after) a split word or a catchword. On every other page the
 * prompt is byte-identical to production — pinned by tests/unit/translate-page-break.test.ts. Measured
 * 2026-09-25: the lookahead is where the duplications came from (flash-lite renders "context only"
 * text), and the edits alone halved the share of device breaks carrying a defect.
 */
export const PAGE_BREAK_SCOPED = Object.freeze({ splitWords: true, catchwords: true, lookahead: false, rule: true, scoped: true, leafBreaks: true });

/**
 * Leaf seams ONLY (#5260): for a lane that has not adopted the page-break devices (the Batch API
 * lane, translate-batch-seam.mjs, whose block prompt was measured without them). No edit, no
 * catchword, no rule line — a page with a `<leaf-break/>` gets the leaf note and the leaf rule,
 * and nothing else changes on any page.
 */
export const LEAF_BREAK_ONLY = Object.freeze({ splitWords: false, catchwords: false, lookahead: false, rule: false, scoped: true, leafBreaks: true });

/**
 * The name of the page-break option a lane passed, for `engine.input.context.page_break` (#7499). The prompt
 * sent is the DB row PLUS these devices, and PAGE_BREAK_SCOPED changed it without a version bump, so a page
 * names the option it was built with — from the object passed, not a hand-typed string. 'none' = no devices.
 */
export function pageBreakVariant(pageBreak) {
  if (!pageBreak) return 'none';
  if (pageBreak === PAGE_BREAK_SCOPED) return 'scoped';
  if (pageBreak === LEAF_BREAK_ONLY) return 'leaf-only';
  return `custom:${Object.keys(pageBreak).filter((k) => pageBreak[k]).sort().join('+')}`;
}

/**
 * Resolve the devices around ONE page: the break before it (a word the previous page began, a
 * catchword it repeats) and the break after it (its own foot). Pure; the prompt builders below
 * decide whether to APPLY the result (`pageBreak.scoped` applies it only when something fired).
 *
 * @returns {{ text: string, notes: string[], lookahead: string, fired: boolean, meta: object }}
 */
export function resolvePageBreakForPage({ ocrText, prevOcrText, nextOcrText, pageBreak }) {
  let text = ocrText;
  const notes = [];
  let lookahead = '';
  const meta = { kind: null, joined: null, catchword: null, headJoined: null, headRemoved: null, lookahead: false };
  const edits = { splitWords: !!pageBreak.splitWords, catchwords: !!pageBreak.catchwords };
  // The break BEFORE this page: a word the previous page began is translated there.
  if (prevOcrText && (edits.splitWords || edits.catchwords)) {
    const head = resolvePageBreak(prevOcrText, text, edits);
    text = head.ocrNext;
    if (head.joined) {
      meta.headJoined = head.joined;
      notes.push(`The word «${head.joined}» was split across the break from the previous page and is translated there; this page's text begins after it.`);
    } else if (head.removedFromNext) {
      meta.headRemoved = head.removedFromNext;
      notes.push(`The word «${head.removedFromNext}» at the head of this page repeats the previous page's catchword and has been removed; it is not translated twice.`);
    }
  }
  // The break AFTER this page: the devices at its foot, and the next page's opening as context.
  if (nextOcrText) {
    const foot = resolvePageBreak(text, nextOcrText, edits);
    if (edits.splitWords || edits.catchwords) text = foot.ocrN;
    meta.kind = foot.kind;
    meta.joined = foot.joined;
    meta.catchword = foot.catchword;
    // "ordinary text … like any other word": round 3 (EXPERIMENTS.md 2026-09-26) counted untranslated
    // words on the fix arm; the joined word, set apart in «», must not read as a term to preserve.
    if (foot.joined) notes.push(`This page ends with the word «${foot.joined}», completed from the top of the next page; it is ordinary text of this page, so translate it here as part of its sentence like any other word — do not leave it in the original.`);
    // A tagged catchword that is the second half of the joined word ("gischen" under
    // "Augspur-") is part of that word, not a separate device to warn about.
    const partOfJoin = foot.joined && foot.catchword && foot.joined.toLowerCase().includes(foot.catchword.toLowerCase().replace(/[^\p{L}]/gu, ''));
    if (foot.catchword && edits.catchwords && !partOfJoin) notes.push(`The catchword «${foot.catchword}» at the foot of this page is a printer's device repeating the next page's first word: it is not text of this page and must not be translated.`);
    // lookahead: true = the first sentence; 'clause' = only to the first clause boundary.
    if (pageBreak.lookahead) {
      lookahead = lookaheadSnippet(foot.ocrNext, pageBreak.lookahead === 'clause' ? LOOKAHEAD_CLAUSE : {});
      meta.lookahead = !!lookahead;
    }
  }
  // The seam INSIDE the page (#5260): leaves read separately and served together. The note goes
  // last — it is about the whole page, the device notes are about its edges.
  meta.leafSeams = 0;
  if (pageBreak.leafBreaks) {
    meta.leafSeams = countLeafBreaks(text);
    if (meta.leafSeams) notes.push(leafBreakNote(meta.leafSeams));
  }
  // `deviceFired`: a device at an EDGE (the rule line is about those); `fired`: anything at all,
  // which is what the scoped option keys on. A page with only a leaf seam gets the leaf rule, not
  // the catchword rule.
  const deviceFired = !!(meta.headJoined || meta.headRemoved || meta.kind || meta.catchword);
  const fired = deviceFired || !!meta.leafSeams;
  return { text, notes, lookahead, fired, deviceFired, meta };
}

export function buildTranslationPrompt({ prompts, book, ocrText, previousTranslation, prevOcrText, nextOcrText, pageBreak }) {
  const { prompt: header, promptRef, isEnglish: english } = translationPromptHeader({ prompts, book });
  let prompt = header;

  const r = pageBreak ? resolvePageBreakForPage({ ocrText, prevOcrText, nextOcrText, pageBreak }) : null;
  // Scoped: a page with no device at either break gets production's prompt, byte for byte.
  const applied = !!r && (!pageBreak.scoped || r.fired);
  const text = applied ? r.text : ocrText;
  if (applied && pageBreak.rule && (!pageBreak.scoped || r.deviceFired)) prompt += `\n\n${PAGE_BREAK_RULE}`;
  if (applied && r.meta.leafSeams) prompt += `\n\n${LEAF_BREAK_RULE}`;

  prompt += english
    ? `\n\n**Text to modernize:**\n${text}`
    : `\n\n**Text to translate:**\n${text}`;

  if (applied && r.notes.length) prompt += `\n\n**At the page break:** ${r.notes.join(' ')}`;
  if (applied && r.lookahead) prompt += `\n\n**The next page opens (source, for context only; do NOT translate it, the next page carries it):**\n${r.lookahead}`;

  // #5274: a nearly empty leaf (a plate, a caption, a title) does not get the leaf before's English. With it, the
  // model rendered that English as this leaf's: on 695 Feb-Mar 2026 leaves written 0-10 min after n-1, 470 carried
  // n-1's text (2/22 written before n-1); the own-leaf repair passed 28/30 by blind Opus. The same line as isRecited.
  // A short page whose break device fired (a word split across the leaves) is running text: it keeps the context.
  const nearlyEmpty = sourceWeight(ocrText) < RECITED_SOURCE_MAX && !(applied && r.fired);
  if (!nearlyEmpty) prompt += continuityContext(previousTranslation, { english });

  return { prompt, promptRef, isEnglish: english, context_dropped: nearlyEmpty && !!previousTranslation, pageBreak: r ? { ...r.meta, fired: r.fired, applied } : null };
}

/**
 * Folio markers (#5678) — OFF by default; with `folioMarkers` absent the block prompt is
 * byte-identical to production. On: instead of one self-contained `<translation page="N">` per
 * page (which makes the model END each page, so a sentence that runs over the turn is completed
 * on one side and dropped or repeated on the other — vol 96 p35 showed 7 of ~21 verses), the
 * block comes back as ONE continuous English text with `<pb n="N"/>` where each source page
 * begins. scripts/lib/folio-markers.mjs splits it into page spans. Adopted by the CLI lane
 * (scripts/batch/cli-translate.mjs, Latin-script page pairs, #7118); the chained Batch lane's flag stays off.
 */
export const FOLIO_MARKER_RULE = `**IMPORTANT: The pages below are consecutive pages of ONE continuous text. Translate them as one continuous English text inside a single <translation> wrapper, and mark every page turn inside it:**
- Write <pb n="N"/> at the exact point in the English where source page N begins: before page N's first translated word, in the middle of a sentence or clause if the page turns there. Every page gets exactly one marker, in page order; the first page's marker opens the text, before its first word.
- N is the number from that page's "--- Page N ---" line below, never a printed page, folio or signature number from the page itself (<page-num>, <header>, <sig>, a number in the text): if the "--- Page 21 ---" page shows the printed number 97, its marker is <pb n="21"/>.
- Keep the English continuous: a sentence or verse that runs across a page turn is translated once, as one sentence, with the marker inside it. Do not end a page early, and do not restart, summarize or repeat at a marker.
- Render every source word exactly once, on the side of the marker where it stands in the source: never move words from one page to another, never complete a sentence the source leaves unfinished, never omit anything. Where English word order differs from the source, place the marker at the nearest word boundary that keeps each page's words on its own side.
- If the first page begins mid-sentence, the English begins mid-sentence too: no invented lead-in.
- After </translation>, give ONE <summary> and ONE <keywords> for the whole block.`;

/**
 * THE block prompt: production translates BATCH_SIZE (8) consecutive pages in one call
 * (translate-worker.mjs translateBatch), the previous block's last translation as continuity, each
 * page wrapped in `<translation page="N">`. Moved here from the worker's inline assembly (2026-09-25)
 * so the worker and the evals send the same bytes — the Batch-lane harness had carried a drifting
 * copy. `pages` are `{ page_number, ocr }` with `ocr` a string or the page's `ocr` object.
 *
 * With `pageBreak`, every in-block break is resolved page against page (the block's first and last
 * pages against `prevOcrText` / `nextOcrText`); the lookahead is never used in a block, the next
 * page is already in the prompt. Under `scoped`, a block in which no page fired is byte-identical
 * to production; in one that did, only the pages that fired are edited or annotated, and the rule
 * line is added once.
 *
 * A break is only resolved between pages whose `page_number`s are consecutive: the worker's block
 * is drawn from the pages still to translate, so two neighbours in the array can be pages 16 and
 * 18, and a hyphen at the foot of 16 must not be "completed" from the head of 18. `prevOcrText` /
 * `nextOcrText` are the caller's promise of the pages adjacent to the block's ends.
 */
export function buildBlockTranslationPrompt({ prompts, book, pages, previousTranslation, prevOcrText, nextOcrText, pageBreak, folioMarkers = false }) {
  const { prompt: header, promptRef, isEnglish } = translationPromptHeader({ prompts, book });
  const ocrOf = (p) => (typeof p.ocr === 'string' ? p.ocr : p.ocr?.data) || '';
  const adjacent = (a, b) => a?.page_number == null || b?.page_number == null || Number(a.page_number) + 1 === Number(b.page_number);
  const per = pages.map((p, i) => (pageBreak
    ? resolvePageBreakForPage({
      ocrText: ocrOf(p),
      prevOcrText: i > 0 ? (adjacent(pages[i - 1], p) ? ocrOf(pages[i - 1]) : undefined) : prevOcrText,
      nextOcrText: i + 1 < pages.length ? (adjacent(p, pages[i + 1]) ? ocrOf(pages[i + 1]) : undefined) : nextOcrText,
      pageBreak: { ...pageBreak, lookahead: false },
    })
    : null));
  const applied = !!pageBreak && (!pageBreak.scoped || per.some((r) => r.fired));

  let prompt = header;
  // #5274: a one-page call on a nearly empty leaf gets no previous English, as in buildTranslationPrompt
  const oneEmpty = pages.length === 1 && sourceWeight(ocrOf(pages[0])) < RECITED_SOURCE_MAX && !(applied && per[0]?.fired);
  if (!oneEmpty) prompt += continuityContext(previousTranslation, { english: isEnglish });
  if (applied && pageBreak.rule && (!pageBreak.scoped || per.some((r) => r.deviceFired))) prompt += `\n\n${PAGE_BREAK_RULE}`;
  if (applied && per.some((r) => r.meta.leafSeams)) prompt += `\n\n${LEAF_BREAK_RULE}`;

  const verb = isEnglish ? 'modernize' : 'translate';
  if (folioMarkers) {
    prompt += `\n\n${FOLIO_MARKER_RULE}\n`;
    prompt += `\`\`\`\n<translation>\n${pages.map((p) => `<pb n="${p.page_number}"/>...${verb}d text of page ${p.page_number}...`).join(' ')}\n</translation>\n<summary>...</summary>\n<keywords>...</keywords>\n\`\`\`\n`;
  } else {
    prompt += `\n\n**IMPORTANT: You will receive ${pages.length} consecutive pages. ${isEnglish ? 'Modernize' : 'Translate'} each one separately. Wrap each translation in XML tags with the page number:**\n`;
    prompt += `\`\`\`\n${pages.map((p) => `<translation page="${p.page_number}">...${verb}d text...</translation>`).join('\n')}\n\`\`\`\n`;
  }
  prompt += `\n**Pages to ${verb}:**\n`;
  pages.forEach((p, i) => {
    prompt += `\n--- Page ${p.page_number} ---\n${applied ? per[i].text : ocrOf(p)}\n`;
    if (applied && per[i].notes.length) prompt += `**At the page break:** ${per[i].notes.join(' ')}\n`;
  });

  return { prompt, promptRef, isEnglish, pageBreak: pageBreak ? { applied, pages: per.map((r) => ({ ...r.meta, fired: r.fired })) } : null };
}

/** Close unterminated inline tags the model sometimes emits mid-stream, repair malformed,
 *  nested and unclosed annotation tags — <note> included (repairAnnotationTags, the twin of
 *  the app's src/lib/sanitize-translation-tags.ts; #5644) — then hold the result to the closed
 *  tag vocabulary (validateTranslationTags). */
export function sanitizeTranslationTags(text) {
  if (!text) return text;
  const closed = text
    .replace(/<(margin|gloss|insert|unclear|term|heading|footnote|caption)>([^<]*?)$/gm,
      (_, tag, content) => `<${tag}>${content}</${tag}>`)
    .replace(/<\/(margin|gloss|insert|unclear|term|heading|footnote|caption)>\s*<\/\1>/g,
      (_, tag) => `</${tag}>`);
  return validateTranslationTags(repairAnnotationTags(closed)).text;
}

// ────────────────────────────────────────────────────────────────────────────
// Write-time tag validation — page-error taxonomy class D1 (#5159).
// The reader knows a closed set of tags: the annotation and metadata tags the prompts ask
// for (src/lib/validateTranslation.ts VALID_XML_TAGS, NotesRenderer.extractMetadata) and the
// HTML NotesRenderer allows (NOTES_ALLOWED_ELEMENTS). Anything else the model writes reaches
// every surface that does NOT run the renderer — search, snippets, quotes, /text and PDF
// exports, embeddings — as raw markup, and pseudo-HTML footnote keys (<a>, <b>) collide with
// real elements. So, before any write: a paired unknown tag is unwrapped (its TEXT kept); a
// LONE unknown opening tag keeps its word as ⟨word⟩ — critical editions print editorial
// supplements as <et>, and a footnote key <a> reads the same way, so dropping it would delete
// a word; a closing tag with no opener is dropped; an empty annotation (<margin></margin>) is
// dropped — unless an orphan close follows it, which is the split annotation (rejoined). Known
// tags are never touched — this is a vocabulary gate, not a re-formatter.
// ────────────────────────────────────────────────────────────────────────────
export const TRANSLATION_TAG_VOCABULARY = new Set([
  // annotations rendered in the reading text
  'note', 'margin', 'gloss', 'insert', 'unclear', 'term', 'image-desc', 'interp', 'lacuna',
  'heading', 'footnote', 'caption',
  // metadata the renderer moves to the metadata panel
  'meta', 'lang', 'language', 'page-num', 'folio', 'sig', 'header', 'warning', 'abbrev',
  'vocab', 'summary', 'keywords', 'page-type', 'script', 'columns', 'scan-quality',
  // structural markers (self-closing) and the batch response wrapper
  'column-break', 'leaf-break', 'translation',
  // HTML NotesRenderer allows (NOTES_ALLOWED_ELEMENTS)
  'p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'ul', 'ol', 'li', 'blockquote', 'code', 'pre',
  'em', 'strong', 'del', 'hr', 'br', 'a', 'img', 'table', 'thead', 'tbody', 'tr', 'th', 'td',
  'span', 'div', 'sup', 'sub',
]);
const VOID_TAGS = new Set(['br', 'hr', 'img', 'column-break', 'leaf-break']);
const EMPTY_DROPPABLE = new Set(['note', 'margin', 'gloss', 'insert', 'unclear', 'term', 'image-desc', 'interp', 'meta']);
const TAG_RE = /<(\/?)([a-zA-Z][a-zA-Z0-9-]*)(\s[^<>]*?)?\s*(\/?)>/g;

/**
 * Hold a translation to TRANSLATION_TAG_VOCABULARY. Returns { text, changes } where changes
 * lists what was done ({ op: 'unwrap'|'bracket'|'rejoin'|'drop-orphan'|'drop-empty', tag }). Pure; text
 * outside tags is never altered, so a page with only known, balanced tags comes back
 * byte-identical.
 */
export function validateTranslationTags(text) {
  if (!text) return { text, changes: [] };
  const src = String(text);
  const toks = [];
  for (const m of src.matchAll(TAG_RE)) {
    toks.push({ start: m.index, end: m.index + m[0].length, close: m[1] === '/', raw: m[2], name: m[2].toLowerCase(), attrs: (m[3] || '').trim(), self: m[4] === '/' });
  }
  if (!toks.length) return { text: src, changes: [] };
  // Pair opens and closes per tag name (a stack per name tolerates interleaving the model
  // sometimes writes; sanitizeTranslationTags already repaired the common mis-closes).
  const stacks = new Map();
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i];
    if (t.self || VOID_TAGS.has(t.name)) continue;
    const st = stacks.get(t.name) || [];
    if (!t.close) { st.push(i); stacks.set(t.name, st); continue; }
    if (st.length) { const o = st.pop(); toks[o].pair = i; t.pair = o; }
  }
  const changes = [];
  const edits = []; // [start, end, replacement]
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i];
    const known = TRANSLATION_TAG_VOCABULARY.has(t.name);
    if (known) {
      if (t.close && t.pair === undefined && !t.rejoined && !VOID_TAGS.has(t.name)) { edits.push([t.start, t.end, '']); changes.push({ op: 'drop-orphan', tag: t.name }); continue; }
      if (!t.close && t.pair !== undefined && EMPTY_DROPPABLE.has(t.name) && !src.slice(t.end, toks[t.pair].start).trim()) {
        // The split annotation of D1: "<margin></margin> Colossians 3. </margin>" means
        // "<margin>Colossians 3.</margin>" — when the next same-name tag is an orphan close,
        // keep the opener and that close (rejoin); otherwise the empty pair is dropped.
        let k = t.pair + 1;
        while (k < toks.length && toks[k].name !== t.name) k++;
        if (k < toks.length && toks[k].close && toks[k].pair === undefined) {
          edits.push([t.end, toks[t.pair].end, '']); changes.push({ op: 'rejoin', tag: t.name });
          toks[k].rejoined = true;
        } else {
          edits.push([t.start, toks[t.pair].end, '']); changes.push({ op: 'drop-empty', tag: t.name });
        }
        i = t.pair; // skip what lay between (nothing but whitespace)
        continue;
      }
      if (t.rejoined) continue;
      // A lone opening <a> with no attributes is a footnote key or a supplied word, not a link.
      else if (t.name === 'a' && !t.close && t.pair === undefined && !t.attrs) { edits.push([t.start, t.end, `⟨${t.raw}⟩`]); changes.push({ op: 'bracket', tag: 'a' }); }
      continue;
    }
    if (!t.close && t.pair === undefined && !t.attrs && !t.self) { edits.push([t.start, t.end, `⟨${t.raw}⟩`]); changes.push({ op: 'bracket', tag: t.name }); continue; }
    edits.push([t.start, t.end, '']);
    if (!t.close) changes.push({ op: 'unwrap', tag: t.name });
  }
  if (!edits.length) return { text: src, changes };
  edits.sort((a, b) => a[0] - b[0]);
  let out = '', at = 0;
  for (const [s, e, r] of edits) { if (s < at) continue; out += src.slice(at, s) + r; at = e; }
  out += src.slice(at);
  return { text: out, changes };
}

// The content hash now lives with the rest of the provenance vocabulary (#4613);
// re-exported so the many importers of translate-core keep working.
import { contentHash, geminiEngine, translationInput, translationProvenance, isNotRecorded, codeVersion, host } from './write-provenance.mjs';
import { translationLayers, writePageAnnotations } from './translation-text.mjs'; // #5942: text + annotations beside data
export { contentHash };

/**
 * The hash of a page's stored English as a reader saw it (#8550). A reader records it in each read's meta as
 * `translation_hash_at_read`; the writer refuses a read whose page's English has changed since, so a second lane
 * that read the same page cannot overwrite English another lane wrote minutes earlier. No English hashes as ''.
 */
export const translationHashAtRead = (page) => contentHash(page?.translation?.data || '');

// ────────────────────────────────────────────────────────────────────────────
// Semantic health (issue #3756): collapse / runaway detection at the door.
// Extracted verbatim from scripts/maintenance/retranslate-pages.mjs (which
// mirrored detect-translation-collapse.mjs) so every writer can ask "is this
// translation plausibly real?" instead of only the repair script knowing.
// ────────────────────────────────────────────────────────────────────────────

/**
 * Editorial wrapper tags stripped before measuring the translation BODY.
 * A page whose output is only <summary>/<keywords>/<note> wrappers has no
 * actual translation, however long the raw string is.
 */
export const BLOCK_TAGS = ['meta','image-desc','vocab','summary','keywords','warning','note',
  'scan-quality','language','page-type','page-num','header','sig','insert','columns','script'];
const blockRe = new RegExp(`<(${BLOCK_TAGS.join('|')})\\b[^>]*>[\\s\\S]*?</\\1>`, 'gi');
const looseRe = new RegExp(`</?(${BLOCK_TAGS.join('|')})\\b[^>]*>`, 'gi');

/** Length of the prose body after stripping wrappers, tags, and whitespace. */
/**
 * HTML whitespace entities, collapsed to a space before anything is measured.
 *
 * `&nbsp;` is six characters that carry no text, and OCR of a blank or lightly
 * ruled leaf is often made almost entirely of them. Until 2026-09-21 every length
 * check here counted them: page 170 of Kircher's *Iter extaticum II* measured
 * **18,561 characters of body** and, once decoded, held **nine** — a folio number.
 * `isBlankFromOcr`, `isDegenerateSource` and `isTranslatablePage` all passed it, the
 * page went to the translator as a substantial source, and the model filled the
 * vacuum with a fabricated 2011 nephrology journal table of contents that shipped to
 * readers and was one deposit away from a permanent DOI (#4960).
 *
 * The loop guard cannot catch this: `&nbsp;` padding was explicitly tuned OUT of the
 * repeat metric as a false positive (164 of 181 cases). Stripping apparatus so a
 * metric is not fooled by it, and then never asking whether anything REMAINS, is the
 * gap this closes.
 */
const WS_ENTITY = /&(?:nbsp|ensp|emsp|thinsp|hairsp|#0*160|#[xX]0*a0|#8194|#8195|#8201);/g;

/** Decode the few entities that are text, so they count as one character, not six. */
const TEXT_ENTITIES = [[/&amp;/g, '&'], [/&lt;/g, '<'], [/&gt;/g, '>'], [/&quot;/g, '"'], [/&#0*39;|&apos;/g, "'"]];

/**
 * Leader dots and rules: an index or table page can be mostly `....................`,
 * which is typography, not words. Four or more of the same punctuation mark in a row
 * collapse to one — four rather than three so a normal ellipsis survives untouched.
 * Same apparatus class as the entities above: strip it before measuring, then ask
 * whether anything is left.
 */
const LEADER_RUN = /([.\u00b7\u2022\u2024\u2027_\-–—=~*])\1{3,}/g;

export function bodyLen(text) {
  if (!text) return 0;
  let out = String(text).replace(blockRe, ' ').replace(looseRe, ' ')
    // Centring markers go BEFORE the tag strip, and a tag must start with a letter:
    // otherwise the `<` of a closing `<-` opens a "tag" that runs to the next `>` and
    // deletes everything between (#5105; the same bug on title pages was #4815).
    .replace(/->|<-/g, ' ').replace(/<\/?[a-zA-Z][^<>]*>/g, ' ')
    .replace(WS_ENTITY, ' ')
    .replace(LEADER_RUN, ' ');
  for (const [re, ch] of TEXT_ENTITIES) out = out.replace(re, ch);
  return out.replace(/\s+/g, ' ').trim().length;
}

/**
 * Characters of real body below which a page has nothing to translate.
 *
 * Deliberately low. The asymmetry decides it: refusing a genuinely short page costs
 * an untranslated chapter heading, which is visible and recoverable; translating an
 * empty one costs a fabrication that is fluent, plausible and indistinguishable
 * downstream from a real translation. Missing is recoverable; invented is not.
 */
export const MIN_TRANSLATABLE_BODY = 24;

/**
 * Length of an illustration description the page carries instead of text.
 *
 * `<image-desc>` is in BLOCK_TAGS, so `bodyLen` strips it — which is right for asking
 * "how much transcription is here" and wrong for asking "is there anything to work
 * from". An illustration leaf has no words on it by definition, and the translate lane
 * legitimately turns its description into the `<note>` a reader sees:
 *
 *   "An engraving within a rectangular border depicts two men in 17th-century attire
 *    engaged in a wrestling match…"
 *
 * A no-body gate that ignored this would have silently stopped image descriptions
 * across the corpus — found by sampling real pages before shipping the gate, not by
 * reasoning about it.
 */
export function imageDescLen(text) {
  if (!text) return 0;
  let total = 0;
  for (const m of String(text).matchAll(/<image-desc\b[^>]*>([\s\S]*?)<\/image-desc>/gi)) {
    total += stripMarkupTags(m[1]).replace(/\s+/g, ' ').trim().length;
  }
  return total;
}

/** Page types whose content is a picture, not words. */
const PICTORIAL_TYPES = new Set(['illustration', 'diagram', 'plate', 'map', 'frontispiece', 'portrait']);

/**
 * Has this page ANYTHING a translator can work from — words, or a picture described?
 * The vacuum is the absence of both.
 */
export function hasTranslatableSource(page) {
  const ocr = typeof page === 'string' ? page : page?.ocr?.data;
  if (bodyLen(ocr) >= MIN_TRANSLATABLE_BODY) return true;
  if (imageDescLen(ocr) >= MIN_TRANSLATABLE_BODY) return true;
  const type = typeof page === 'string' ? null : page?.page_type;
  // A pictorial page with a real description already returned true above; one with
  // neither words nor a description has nothing, whatever its type claims.
  if (type && PICTORIAL_TYPES.has(type) && imageDescLen(ocr) > 0) return true;
  return false;
}

/**
 * Collapse = the translation BODY is genuinely short in absolute terms (empty
 * or a sliver). The absolute cap is essential: dense pages and pages with
 * huge/artifact-inflated OCR have a low body RATIO but a perfectly adequate
 * translation — they are NOT collapses. (Verified 2026-06-16: ratio-only
 * flagged ~20% false positives from oversized OCR denominators.)
 */
export const COLLAPSE_ABS_CAP = 800;
/**
 * The continuity marker as the model writes it. The prompt asks for "continues from previous
 * page"; older output says "continued from". The collapse check matched only the second, so its
 * marker clause never fired on anything the current prompt produces (#5363).
 */
export const CONTINUITY_MARKER_RE = /continue[sd]?\s+from\s+(?:the\s+)?previous\s+page/i;
/**
 * The `<detected-images>` block is the picture detector's JSON (bboxes, gallery scores, a museum
 * rationale), not words printed on the leaf. Counted as source it made a marbled endpaper's OCR
 * "446 characters", so a correct one-note English read as a collapse, and it lifted picture leaves
 * over RECITED_SOURCE_MAX so a plate carrying its neighbour's English was not seen as recited
 * (#5274: the context-bleed pages are mostly such leaves).
 */
const DETECTED_IMAGES_RE = /<detected-images\b[^>]*>[\s\S]*?<\/detected-images>/gi;
export const withoutDetectedImages = (ocr) => String(ocr || '').replace(DETECTED_IMAGES_RE, ' ');
export const isCollapsed = (ocr, tr) => {
  const ob = bodyLen(withoutDetectedImages(ocr)), tb = bodyLen(tr);
  if (ob < 400) return false;
  if (tb >= COLLAPSE_ABS_CAP) return false;
  return tb / ob < 0.3 || (CONTINUITY_MARKER_RE.test(tr || '') && tb < 60);
};

/**
 * Runaway / repetition loop: translation body far longer than its own OCR
 * body. Body-based to avoid false positives on low-OCR pages (headers,
 * image-only). Real loops need a repetition metric; this only catches the
 * gross ones (#2532 found length-ratio runaway flags were ~97% false
 * positives on CJK).
 *
 * The ratio is per script. 3× clears alphabetic sources. It does NOT clear
 * Han: on 314 dense, healthy, already-translated Chinese pages (120 books,
 * OCR body ≥ 300, Han ≥ 60% of it; measured 2026-10-01, #5566) English ran
 * p50 6.6×, p99 10.5×, max 12.75× the source, and 98.7% of pages exceeded 3×
 * — so the Batch lane, which refuses an unhealthy page at the door, wrote 2 of
 * 34 classical-Chinese pages and stamped the rest `runaway`. A Han-dominant
 * source (≥ HAN_DOMINANT of its body) gets CJK_EXCESS_RATIO instead.
 *
 * The 20,000-character cap (EXCESS_ABS_CAP) is a stand-in for "this English is a loop or
 * padding", and length alone cannot tell those from a DENSE page (#739). It refused every
 * page whose source ran past ~6,700 characters, where 3x first exceeds 20,000: on 2026-11-25,
 * 446 of the 3,260 pages stamped `runaway` (144 books, ~15 scripts: Ge'ez, Latin, Greek,
 * Georgian, Korean, Hebrew, Armenian, Pali, Sanskrit, ...) had such a source. Ein Yaakov p23,
 * p32 and p53 (11-13K characters of Hebrew with commentaries, English at about 2x) were checked
 * zone by zone by an Opus reader and are complete. So past the cap the page is refused only on
 * what the characters ARE: no source to measure against, mostly filler (a table cell padded to
 * the output cap, Plotinus p706), or a repeat in the English or in the source it was made from
 * (loopVerdict, the OCR door's own rule, #4850). A dense page that is none of these goes on to
 * the per-script ratio like any other.
 */
export const EXCESS_RATIO = 3;
export const CJK_EXCESS_RATIO = 16;
export const HAN_DOMINANT = 0.5;
export const EXCESS_ABS_CAP = 20000;
const HAN_CHAR = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu;
export const isExcess = (ocr, tr) => {
  const ob = bodyLen(ocr), tb = bodyLen(tr);
  if ((tr || '').length > EXCESS_ABS_CAP) {
    if (ob < 300) return true;                                  // nothing to measure a dense page against
    if (tb < 0.5 * (tr || '').length) return true;              // mostly filler, not prose
    if (loopVerdict(tr).refuse || loopVerdict(ocr).refuse) return true;
  }
  if (ob < 300) return false;
  // Counted on the same body bodyLen measures: metadata blocks (<vocab>, <warning>, …) list Han
  // terms on Latin pages too, and must not tip a Latin page into the Han ratio.
  const body = String(ocr || '').replace(blockRe, ' ').replace(looseRe, ' ').replace(/<\/?[a-zA-Z][^<>]*>/g, ' ');
  const han = (body.match(HAN_CHAR) || []).length;
  return tb > ob * (han / ob >= HAN_DOMINANT ? CJK_EXCESS_RATIO : EXCESS_RATIO);
};

/**
 * Recited page: a SHORT source with a LONG English body (#6297). A Derge Tengyur title leaf is one
 * framed line ("{D4049}༄༅། །ཆོས་མངོན་པ་ཀུན་ལས་བཏུས་པ་བཞུགས་སོ། །", 49 characters); the model wrote the
 * title and then 2,286 characters of the work's first chapter from memory. `isExcess` cannot see
 * it: it does not judge a source under 300 characters, because a ratio over a tiny denominator
 * flags every heading.
 *
 * So the source is measured generously and the English strictly. `sourceWeight` keeps everything
 * the transcription holds — metadata blocks, picture descriptions, vocab — except the picture
 * detector's `<detected-images>` JSON (#5274), and only removes the tags themselves, so a page whose `bodyLen` is 0 because of a mis-closed tag, or whose words are
 * a described picture, is not read as empty; a Han, kana or Hangul character counts 16, the
 * CJK_EXCESS_RATIO over the alphabetic one. The English is `bodyLen`: notes, summaries and keywords
 * are not counted, so a title with a paragraph of apparatus is not a recitation (11 of the 14
 * pages the raw-length signal named on #6297 were that, read from image 2026-10-13).
 *
 * Measured 2026-10-13 (scripts/eval/experiments/2026-10-13-recited-short-source-6297.md): on 208
 * short-source pages in a random draw of 34,335 translated pages the rule fired on 5, and on all 5
 * the English was not the page's text; it fires on all 7 Tengyur title leaves withheld by eye.
 */
export const RECITED_SOURCE_MAX = 300;
export const RECITED_BODY_FLOOR = 600;
export const RECITED_RATIO = 3;
export function sourceWeight(ocr) {
  const t = withoutDetectedImages(ocr).replace(/->|<-/g, ' ').replace(/<\/?[a-zA-Z][^<>]*>/g, ' ')
    .replace(WS_ENTITY, ' ').replace(LEADER_RUN, ' ').replace(/\s+/g, ' ').trim();
  return t.length + (CJK_EXCESS_RATIO - 1) * (t.match(HAN_CHAR) || []).length;
}
export const isRecited = (ocr, tr) => {
  const w = sourceWeight(ocr);
  // No source in hand (a caller judging the translation alone): not judged, never guessed.
  if (!w || w >= RECITED_SOURCE_MAX) return false;
  return bodyLen(tr) > Math.max(RECITED_BODY_FLOOR, RECITED_RATIO * w);
};
export const RECITED_REASON = 'recited';

/**
 * THE semantic health check for a freshly generated translation.
 *
 * `recited` (#6297) is the short-source twin of `runaway`: see `isRecited` above.
 *
 * Four refusals. `hidden-meta` needs only the translation: the page's text is inside the
 * continuity <meta>, which no reader surface shows (`hidesPageInMeta`, #5376). It is asked first
 * so the refused text is filed under the reason that says it is recoverable — the words are
 * there, in the wrong tag. `collapsed` and `runaway` need only the two texts. `echo` — the "translation"
 * is the source reproduced (#5103 round 4: flash-lite completed an oath from the next page and
 * then handed page 68's Latin back as its translation; the 2026-08 batch-lane repair echoed a
 * garbled index page) — needs the BOOK's language, because an English source is modernised, not
 * translated, and shares runs with its "translation" by design. Pass `{ lang }` to arm that tier;
 * without it the echo tier is skipped, never guessed (page-integrity `echoedSource`, wholePage:
 * the shared run is at least half the translation's prose).
 *
 * Two more refusals apply only to a source carrying `<leaf-break/>` (#5260): `leaf-seam`
 * — the translation does not carry the same number of markers (a bridged seam comes back as one
 * block; a dropped leaf as fewer) — and, on a page whose seams did come back, the echo and drift
 * guards run PER LEAF (`leaf-drift` = the translation of one leaf absorbed the next leaf's
 * opening). A page without the marker takes exactly the path it took before.
 *
 * `reasoning-leak` (#6117) also needs only the translation: the text is the model talking about its job
 * ("Wait, the prompt says…", "Please provide the OCR transcription…"), by the same rule the corpus count
 * and the withhold use (page-integrity `refusableReasoningLeak`).
 *
 * @returns {{healthy: boolean, reason: 'hidden-meta'|'reasoning-leak'|'collapsed'|'runaway'|'recited'|'stray-script'|'echo'|'leaf-seam'|'leaf-drift'|null}}
 */
export function assessTranslationHealth(ocrText, translationText, { lang } = {}) {
  if (hidesPageInMeta(translationText)) return { healthy: false, reason: HIDDEN_META_REASON };
  // #6117: the model's scratchpad or a chat reply in the page body. Asked before the length tiers so a
  // 33,000-character scratchpad is filed as what it is, not as a runaway.
  if (refusableReasoningLeak(translationText)) return { healthy: false, reason: REASONING_LEAK_REASON };
  if (isCollapsed(ocrText, translationText)) return { healthy: false, reason: 'collapsed' };
  if (isExcess(ocrText, translationText)) return { healthy: false, reason: 'runaway' };
  // #6297: a title leaf given a chapter. After `runaway`, which keeps the 20,000-character cap's name.
  if (isRecited(ocrText, translationText)) return { healthy: false, reason: RECITED_REASON };
  // #5734: a script in the English that is in neither the source nor the book's language, outside
  // the tags that carry original-script words (Korean 그 for "that" in the Tibetan run). Judged only
  // with the source in hand — without it a Greek quotation in a Latin page would read as stray.
  if (ocrText && guardStray(translationText, { ocr: ocrText, language: lang }).length) return { healthy: false, reason: STRAY_SCRIPT_REASON };
  if (lang && !echoExempt(ocrText, lang)) {
    const e = echoedSource({ ocr: ocrText, tr: translationText, lang });
    if (e.judged && e.wholePage) return { healthy: false, reason: 'echo' };
  }
  if (countLeafBreaks(ocrText)) {
    const leaves = leafUnitsHealth(ocrText, translationText, { lang: lang && !echoExempt(ocrText, lang) ? lang : undefined });
    if (!leaves.healthy) return { healthy: false, reason: leaves.reason };
  }
  return { healthy: true, reason: null };
}

/**
 * Pages the echo tier does not judge — sized on the local mirror before shipping (1,000 books,
 * 225,583 judged pages, 229 whole-page flags, 20 hand-read one per book; EXPERIMENTS.md
 * "2026-09-25 (round 4, guards)"): 12 of the 20 flags were pages a translator RIGHTLY hands back
 * verbatim, in three shapes. (1) The book is English in any form — "English", "Middle English",
 * "Middle English-English" — and its pages are modernised, not translated. (2) The PAGE is in
 * English inside a non-English book (a bookplate, a modern editor's title page, an appendix of
 * selling agents): the OCR's own `<language>` tag says so. (3) A structural page whose content
 * is names, numbers or symbols — a title page, index, table of contents, colophon, diagram or
 * table — where the "translation" is the same table with its headings rendered. Together these
 * took the flags from 229 to 166 and the hand-read precision from 8/20 to 8/11.
 */
export const ECHO_EXEMPT_PAGE_TYPES = new Set(['title-page', 'toc', 'index', 'colophon', 'diagram', 'table', 'cover', 'errata']);
export function echoExempt(ocrText, lang) {
  if (/english/i.test(String(lang || ''))) return true;
  const o = String(ocrText || '');
  const pageLang = o.match(/<language>([^<]*)<\/language>/i)?.[1] || '';
  if (/english/i.test(pageLang)) return true;
  const pageType = (o.match(/<page-type>([^<]*)<\/page-type>/i)?.[1] || '').trim().toLowerCase();
  return ECHO_EXEMPT_PAGE_TYPES.has(pageType);
}

/**
 * Parse a block response (`<translation page="N">…</translation>` per page) as the worker does —
 * moved here from translate-worker.mjs (2026-09-25) so the shape can be tested and the
 * Batch-lane harness stops carrying its own copy.
 *
 * The block-shift guard (#5103 round 4): a block that comes back with FEWER entries than pages
 * sent is discarded whole. Measured on a real block (pp. 6–13 of the Apologia, EXPERIMENTS.md
 * "2026-09-25 (round 4)"): the model dropped page 13 and labelled page 9's text
 * `<translation page="8">`, and so on down the block — seven correctly-formed entries, every
 * one on the wrong page. Labels on a short block cannot be trusted, and the caller's
 * missing-from-batch path re-translates every page single-page. Production logs 2026-09-11 →
 * 09-25: ~5% of blocks came back short (473 of ~9,400, the drift drops aside).
 *
 * The mirror case (#5426): a block with MORE entries than pages is discarded too. Measured on the
 * chained lane (book 69b6307b…, block pp. 16–23): nine entries for eight pages, labels one page
 * off, so p17–20 each got the previous page's translation and p16 none. Labels on an over-full
 * block cannot be trusted either, and its count rules out the positional fallback. 3 of 2,593
 * chained blocks (0.12%) came back over-full; their pages go single-page, as a short block's do.
 *
 * @returns {{ translations: Map<number,string>, returned: number, discarded: null|'short-block'|'over-block' }}
 */
export function parseBlockTranslations(responseText, pages, { lang } = {}) {
  const translations = new Map();
  const regex = /<translation\s+page="(\d+)">([\s\S]*?)<\/translation>/g;
  const ocrOf = (p) => (typeof p.ocr === 'string' ? p.ocr : p.ocr?.data) || '';
  // A translation under 15% of its OCR is a truncation (a stray closing tag) — the page falls back.
  const tooShort = (p, text) => p && ocrOf(p).length > 100 && text.length < ocrOf(p).length * 0.15;
  // #5055: the write guard, asked of the entry AS RETURNED — sanitizeTranslationTags would close a cut tail tag. A
  // truncated entry is left out, so the page falls back to a single-page request: its one re-read.
  const truncated = [];
  const cut = (p, raw) => {
    if (!p) return false;
    const g = checkWrittenText(raw, { kind: 'translation', source: ocrOf(p), lang, type: p.page_type });
    if (g.verdict !== 'truncated') return false;
    truncated.push({ page_number: p.page_number, reasons: g.reasons });
    return true;
  };
  const entries = []; // in order, for the positional fallback
  const raws = [];
  // #5021: a block prompt that carried block-page-guard.mjs anchorRule gets an anchor at the head of each section;
  // it is taken off here, before sanitizeTranslationTags would unwrap it into the English, and returned.
  const anchors = new Map();
  const anchorList = [];
  let match;
  while ((match = regex.exec(responseText || '')) !== null) {
    const pageNum = parseInt(match[1], 10);
    const { text: raw, anchor } = stripAnchor(match[2]);
    anchors.set(pageNum, anchor);
    anchorList.push(anchor);
    const text = sanitizeTranslationTags(raw);
    entries.push(text);
    raws.push(raw);
    const p = pages.find((x) => x.page_number === pageNum);
    if (tooShort(p, text)) continue;
    if (cut(p, raw)) continue;
    translations.set(pageNum, text);
  }
  if (entries.length < pages.length) return { translations: new Map(), returned: entries.length, discarded: 'short-block', truncated: [] };
  if (entries.length > pages.length) return { translations: new Map(), returned: entries.length, discarded: 'over-block', truncated: [] };
  // Positional fallback: the model renumbered the pages (1–8 for 491–498); the count matches, so
  // the order is trusted and each entry is checked against its own page's length.
  if (entries.length === pages.length && pages.filter((p) => translations.has(p.page_number) || truncated.some((t) => t.page_number === p.page_number)).length < pages.length) {
    translations.clear();
    truncated.length = 0;
    pages.forEach((p, i) => { if (!tooShort(p, entries[i]) && !cut(p, raws[i])) translations.set(p.page_number, entries[i]); });
    anchors.clear();
    pages.forEach((p, i) => anchors.set(p.page_number, anchorList[i]));
  }
  return { translations, returned: entries.length, discarded: null, truncated, anchors };
}

// Refused output is stored truncated — a 350K-char loop is evidence of a loop,
// not 350K chars of evidence. Original length is recorded alongside.
const REFUSED_TEXT_CAP = 50000;

/**
 * Persist health-gate-refused output to page_revisions as evidence (#3826).
 *
 * The 2026-08-08 incident refused 5,352 generations and kept none of them:
 * each cost real money (runaways bill 10-40× a normal page) and was reduced
 * to a boolean flag. Keeping the text costs ~nothing and buys loop-detector
 * tuning data, salvageable prefixes, and honest accounting. The row carries
 * `source: 'health-gate-refused'` — page_revisions is ALWAYS segmented by
 * source before measurement (data-provenance doc), so these rows can never
 * contaminate the OCR-agreement corpus.
 *
 * Never throws; evidence loss must not block the refusal itself.
 */
export async function persistRefusedTranslation(db, page, text, reason, { jobId, model } = {}) {
  try {
    const raw = text || '';
    await db.collection('page_revisions').insertOne({
      id: randomBytes(6).toString('hex'),
      page_id: page.id,
      book_id: page.book_id,
      field: 'translation',
      data: raw.slice(0, REFUSED_TEXT_CAP),
      source: 'health-gate-refused',
      reason,
      original_length: raw.length,
      truncated: raw.length > REFUSED_TEXT_CAP,
      model,
      job_id: jobId,
      created_at: new Date(),
    });
  } catch (e) {
    console.error(`[health-gate] Failed to persist refused output for ${page?.id}: ${e.message?.slice(0, 80)}`);
  }
}

// ────────────────────────────────────────────────────────────────────────────
// Edge cases (issue #3734): one definition of "is this page translatable",
// replacing ~10 forked skip-lists across writers, and the blank-from-OCR
// detection that previously lived only inside translate-worker.
// ────────────────────────────────────────────────────────────────────────────

/**
 * Page types that no translation lane should translate. Union of the forks
 * this replaced: defaults.ts had [blank, exlibris, bookplate]; translate-worker
 * had [blank, digitizer-notice]. Kept equal to the TS canonical
 * SKIP_TRANSLATION_PAGE_TYPES in src/lib/types/prompts/defaults.ts — pinned by
 * tests/unit/translate-edge-cases.test.ts.
 *
 * `digitizer-insert` added #4685/#4507: this lane should stop attempting pages the
 * meter (page-counts.mjs NEVER_TRANSLATED_PAGE_TYPES) no longer counts as translatable.
 */
export const SKIP_TRANSLATION_PAGE_TYPES = ['blank', 'exlibris', 'bookplate', 'digitizer-notice', 'digitizer-insert'];

/**
 * Old OCR outputs (pre-pipeline) can describe a blank page without the page
 * ever getting page_type: 'blank'. Detect them from the OCR text itself so
 * every lane skips them (previously only translate-worker knew this pattern).
 */
export function isBlankFromOcr(ocrText) {
  const t = ocrText || '';
  return /<lang>\s*None\s*<\/lang>/i.test(t) && /blank\s+page/i.test(t);
}

/**
 * Is this page's SOURCE TEXT a degeneration loop (#4850)?
 *
 * The reason this belongs on the translation side as well as the OCR side: every
 * fabrication the blind judge found in the #4759 read came from a looping input
 * (#4765). Handed a page of one syllable repeated 3,000 times, the model does not
 * decline — it writes fluent connected prose with no basis in the page, and the
 * result is indistinguishable downstream from a real translation. The OCR gate stops
 * NEW loops being stored; this stops the 69,223 already in the corpus (measured
 * 2026-09-15) from being turned into prose.
 *
 * Pre-flight, so the call is never billed.
 */
export function isDegenerateSource(ocrText) {
  return loopVerdict(ocrText || '').refuse;
}

/**
 * Record a translation the write guard called truncated (#5055) instead of storing it. Like the empty answer, a
 * failure marker and not a refusal, so the page is asked for once more: `translation.fail_reason` =
 * `write-guard:truncated:…`, `failed_at`, `fail_count` + 1. When the page's previous failure was the guard's too, this is
 * the second cut read and `health_blocked: 'truncated'` takes it out of the selectors (a person, or the #5055 repair
 * lane, picks it up). A page that holds a translation is never stamped — the cut read was a retry, and the stored
 * English stands. The text is kept as evidence either way (page_revisions, source 'health-gate-refused'). Never throws.
 */
export const TRUNCATED_REASON = 'truncated';
export async function recordTruncatedTranslation(db, page, text, verdict, { jobId, model } = {}) {
  const reason = writeGuardReason(verdict);
  try {
    const now = new Date();
    await db.collection('pages').updateOne({ id: page.id, translation: null }, { $set: { translation: {} } });
    await db.collection('pages').updateOne(
      { id: page.id, 'translation.data': { $not: /\S/ } },
      [{ $set: {
        'translation.health_blocked': { $cond: [{ $eq: [{ $substrCP: [{ $ifNull: ['$translation.fail_reason', ''] }, 0, 12] }, 'write-guard:'] }, TRUNCATED_REASON, { $ifNull: ['$translation.health_blocked', '$$REMOVE'] }] },
        'translation.fail_reason': reason,
        'translation.failed_at': now,
        'translation.fail_count': { $add: [{ $ifNull: ['$translation.fail_count', 0] }, 1] },
        updated_at: now,
      } }]
    );
  } catch (e) {
    console.error(`[write-guard] Failed to stamp ${page?.id}: ${e.message?.slice(0, 80)}`);
  }
  await persistRefusedTranslation(db, page, text, reason, { jobId, model });
  return reason;
}

/**
 * Record a refused translation on the page and keep its text — the two steps every health-gate
 * refusal takes, for a writer that does not go through `writePageTranslation`. The stamp
 * (`translation.health_blocked` + `_at`) is the recorded skip: the page stays untranslated and
 * says why. The text goes to page_revisions (`persistRefusedTranslation`). Never throws.
 */
export async function recordRefusedTranslation(db, page, text, reason, { jobId, model } = {}) {
  try {
    const now = new Date();
    // A dotted $set cannot descend into `translation: null`.
    await db.collection('pages').updateOne({ id: page.id, translation: null }, { $set: { translation: {} } });
    await db.collection('pages').updateOne(
      { id: page.id },
      { $set: { 'translation.health_blocked': reason, 'translation.health_blocked_at': now, updated_at: now } }
    );
  } catch (e) {
    console.error(`[health-gate] Failed to stamp ${page?.id}: ${e.message?.slice(0, 80)}`);
  }
  await persistRefusedTranslation(db, page, text, reason, { jobId, model });
}

/** The value recorded in `translation.fail_reason` when the model answered with nothing (#4685). */
export const EMPTY_RESPONSE_REASON = 'empty_response';

/** Is this model answer empty, or only whitespace? Such an answer is never stored as a translation (#4685). */
export function isEmptyTranslation(text) {
  return typeof text !== 'string' || !/\S/.test(text);
}

/**
 * The fields `recordEmptyTranslation` stamps. A writer that $sets the whole `translation` object
 * clears them by construction; a writer that $sets dotted `translation.*` paths must $unset these
 * on a real write, so a page that later translates does not keep saying it failed.
 */
export const CLEAR_EMPTY_RESPONSE_UNSET = Object.freeze({ 'translation.fail_reason': '', 'translation.failed_at': '', 'translation.fail_count': '' });

/**
 * Record an empty model answer on the page instead of storing it (#4685). An empty answer used to
 * be written as `translation.data: ''`: on a page that had English it replaced it with a blank page,
 * and on one that had none it looked done and was never tried again (the collapse check that would
 * catch it only fires on a long source).
 *
 * Not a refusal: `health_blocked` takes a page out of every selector, and an empty answer is
 * usually one bad call. So it is a failure marker, the shape the OCR side uses (`ocr.fail_count`,
 * `fail_reason`, #4674): `translation.fail_reason: 'empty_response'`, `failed_at`, `fail_count`.
 * `translation.data` is never touched, and a page that already holds a translation is left alone
 * entirely (the filter): the empty answer was a retry, and the real text stands. Never throws.
 */
export async function recordEmptyTranslation(db, page) {
  try {
    const now = new Date();
    // A dotted $set cannot descend into `translation: null`.
    await db.collection('pages').updateOne({ id: page.id, translation: null }, { $set: { translation: {} } });
    await db.collection('pages').updateOne(
      { id: page.id, 'translation.data': { $not: /\S/ } },
      {
        $set: { 'translation.fail_reason': EMPTY_RESPONSE_REASON, 'translation.failed_at': now, updated_at: now },
        $inc: { 'translation.fail_count': 1 },
      }
    );
  } catch (e) {
    console.error(`[empty-response] Failed to stamp ${page?.id}: ${e.message?.slice(0, 80)}`);
  }
}

/**
 * The stray-script gate for a writer that does not go through `writePageTranslation` (the batch
 * collectors, #5734). Repairs the measured Korean 그-for-"that"; refuses (stamp + evidence, via
 * `recordRefusedTranslation`) an English translation that still has a script belonging to neither
 * the page's OCR nor the book's language outside the carrier tags. A page whose text has no
 * non-Latin letter outside those tags costs nothing; otherwise the OCR is read from the page when
 * the caller does not hold it. With no OCR at all the gate does not judge.
 * @returns {Promise<{ text: string, refused: boolean, reason?: string }>}
 */
export { guardTranslationText };

export async function strayScriptGate(db, page, text, { ocr, language, jobId, model, dryRun = false } = {}) {
  if (!text || !guardStray(text).length) return { text, refused: false };
  let source = ocr ?? page?.ocr?.data;
  if (source == null && page?.id) source = (await db.collection('pages').findOne({ id: page.id }, { projection: { 'ocr.data': 1 } }))?.ocr?.data;
  const v = strayScriptVerdict(text, { ocr: source, language });
  if (!v.refuse) return { text: v.text, refused: false };
  if (!dryRun) await recordRefusedTranslation(db, page, v.text, STRAY_SCRIPT_REASON, { jobId, model });
  return { text: v.text, refused: true, reason: STRAY_SCRIPT_REASON };
}

/**
 * The neighbour gate (#5026), for every writer of model translation text, the door included: refuses (stamp +
 * evidence, via `recordRefusedTranslation`) a page's English that is its neighbour's — 'neighbour-leak' or
 * 'absorbs-neighbour' (scripts/lib/neighbour-guard.mjs). Reads the page's number, type and OCR when `page` lacks them,
 * then n-1, n+1 and the book's K. `neighbours` (page_number → English) are the other pages of the same reply when a
 * block is written together: they stand in for the stored English, so a block is judged against itself. Fail-open.
 * @returns {Promise<{ refused: boolean, reason?: string, detail?: string, page_number?: number }>} `page_number` (when
 *   read) lets a collector keep the job's accepted English for the next page's `neighbours`.
 */
export async function neighbourGate(db, page, text, { ocr, neighbours = null, jobId, model, dryRun = false } = {}) {
  if (!text || !page?.id) return { refused: false };
  let p = page;
  if (p.page_number == null || p.book_id == null || (ocr ?? p.ocr?.data) == null) {
    try {
      const doc = await db.collection('pages').findOne({ id: p.id }, { projection: { _id: 0, book_id: 1, page_number: 1, page_type: 1, 'ocr.data': 1 } });
      if (doc) p = { ...doc, ...Object.fromEntries(Object.entries(p).filter(([, v]) => v != null)) };
    } catch { return { refused: false }; }
  }
  const v = await checkNeighbours(db, { page: p, text, ocr: ocr ?? p.ocr?.data ?? '', bookId: p.book_id, neighbours });
  if (!v.refuse) return { refused: false, page_number: p.page_number };
  console.warn(`[neighbour-guard] ${p.id} p${p.page_number}: ${v.reason} — ${v.detail}${dryRun ? ' (dry run)' : ''}`);
  if (!dryRun) await recordRefusedTranslation(db, { id: p.id, book_id: p.book_id }, text, v.reason, { jobId, model });
  return { refused: true, reason: v.reason, detail: v.detail };
}

/** The reason value stamped on `translation.health_blocked` for a looping source. */
export const SOURCE_LOOP_REASON = 'source_loop';

/**
 * THE translatability check. Returns { ok, reason } so callers can count and
 * log why pages were excluded rather than silently dropping them.
 *
 * Reasons: 'soft-hidden' (page_number <= 0 — never renders, #3293; a staged split leaf is not, #7605),
 * 'skip-type', 'no-ocr', 'ocr-unreadable', 'blank-ocr', 'no-body', 'ocr-loop',
 * 'illegible-source' (only with the #5305 gate on), 'recitation-blocked', 'safety-blocked'.
 *
 * opts.extraSkipTypes extends (never replaces) the canonical list — e.g.
 * retranslate-stale deliberately also skips illustrations and title pages.
 * opts.illegibleGate (default: TRANSLATE_ILLEGIBLE_GATE=1 in the environment, i.e. OFF) refuses a
 * page whose OCR has no legible body or reports itself illegible (#5305) — see
 * illegible-source-gate.mjs. The verdict object rides along as `illegible` so a caller can stamp
 * the contract's `<warning>Illegible: …</warning>`.
 */
export function isTranslatablePage(page, { extraSkipTypes = [], illegibleGate = illegibleGateEnabled() } = {}) {
  // A staged split leaf (#7605) is hidden only until its book's swap, which waits for this English: it is read.
  if ((page?.page_number ?? 0) <= 0 && !isStagedLeaf(page)) return { ok: false, reason: 'soft-hidden' };
  const skip = new Set([...SKIP_TRANSLATION_PAGE_TYPES, ...extraSkipTypes]);
  if (page?.page_type && skip.has(page.page_type)) return { ok: false, reason: 'skip-type' };
  const ocr = page?.ocr?.data;
  if (typeof ocr !== 'string' || ocr === '') return { ok: false, reason: 'no-ocr' };
  // `ocr.unreadable` keeps `data` for provenance but the page has no transcription we trust
  // (#4523); translating it only makes work for the stale-translation sweep, which withholds
  // the result an hour later. Same rule as page-counts.hasOcr.
  if (page?.ocr?.unreadable === true) return { ok: false, reason: 'ocr-unreadable' };
  if (isBlankFromOcr(ocr)) return { ok: false, reason: 'blank-ocr' };
  // Nothing to translate once the apparatus is discounted. A model handed an empty
  // source does not decline — it invents (#4960), and the invention reads exactly
  // like a translation. Checked BEFORE the loop test because a page of `&nbsp;` is
  // not a loop; it is a vacuum.
  if (!hasTranslatableSource(page)) return { ok: false, reason: 'no-body' };
  // A looping transcription is not a text to translate — it is the input that
  // produces a fabricated translation (#4765/#4850).
  if (isDegenerateSource(ocr)) return { ok: false, reason: 'ocr-loop' };
  // An illegible page (#5305): the OCR read nothing, or says it could not read the page. Checked
  // after no-body because the no-body gate lets a described picture through, and a papyrus with
  // "[...]" and a described library stamp is not a picture — it is an unread page.
  if (illegibleGate) {
    const illegible = illegibleSourceVerdict(ocr, { pageType: page?.page_type });
    if (illegible.illegible) return { ok: false, reason: 'illegible-source', illegible };
  }
  if (page?.translation?.recitation_blocked) return { ok: false, reason: 'recitation-blocked' };
  if (page?.translation?.safety_blocked) return { ok: false, reason: 'safety-blocked' };
  return { ok: true };
}

/**
 * Mongo match fragment expressing the same rule for selection queries (the
 * blank-from-OCR regex is intentionally not expressible here — apply
 * isTranslatablePage to fetched docs for that final filter).
 */
export function translatablePageFilter({ extraSkipTypes = [] } = {}) {
  return {
    ...VISIBLE_PAGE_MATCH,
    'ocr.data': { $exists: true, $nin: [null, ''] },
    'ocr.unreadable': { $ne: true },
    page_type: { $nin: [...SKIP_TRANSLATION_PAGE_TYPES, ...extraSkipTypes] },
    'translation.recitation_blocked': { $ne: true },
    'translation.safety_blocked': { $ne: true },
  };
}

/**
 * The box-wide switch for the write-time seam guard (#7118): a file holding `dry` or `apply`. One file reaches every
 * lane that writes a translation on the box (scheduler workers, cron lanes, cli-translate inside jobs) without editing
 * each launch line. SEAM_GUARD in the environment wins over it (`off` turns the guard off for one process).
 */
export const SEAM_GUARD_FILE = '/etc/sourcelibrary/seam-guard';
// Under a test runner the box file is ignored: a test that drives writePageTranslation with a mock db would otherwise run
// the guard (and could call Claude) on any box that has the file (#7118, 2026-10-24: a vitest run logged a guard check).
export const seamGuardOn = (env = process.env, file = SEAM_GUARD_FILE) => (env.SEAM_GUARD ? env.SEAM_GUARD !== 'off' : !env.VITEST && existsSync(file));

/**
 * Snapshot the page's current translation into page_revisions, then write the
 * new one with full provenance. Promise 3 lives here so no caller can forget
 * it. Non-fatal revision failure is logged, never blocks the write (matching
 * the production worker's long-standing behavior).
 *
 * @param {object} args
 * @param {object} args.page       page doc with at least { id, book_id }
 * @param {object} args.book      book doc (for model routing when model omitted)
 * @param {string} args.text      the new translation text (already sanitized or not — we sanitize again, idempotent)
 * @param {object} args.promptRef  { id, name, version, content_hash } from loadTranslationPrompts
 * @param {string} [args.model]   override; defaults to getTranslateModelForBook(book)
 * @param {string} [args.jobId]   job identifier for the revision row
 * @param {string} [args.note]    revision reason (e.g. 'anomaly-fix', 'retranslate_stale')
 * @param {object} [args.extraSet] extra top-level page fields to $set in the same write
 *                                (e.g. detected_terms) — never translation.* keys
 * @param {boolean} [args.overwriteHuman=false] bypass the human-edit guard
 * @param {boolean} [args.refuseUnhealthy=false] OPT-IN semantic health gate:
 *   assess the new text against the page's OCR (assessTranslationHealth) and
 *   refuse to write a collapsed/runaway result, returning
 *   {written:false, unhealthy:true, reason}. Deliberately NOT default-on —
 *   the production worker's behavior must not change silently (#3756).
 *   One refusal is NOT opt-in: a page hidden in its continuity <meta>
 *   (`hidesPageInMeta`, reason 'hidden-meta') is refused for every caller,
 *   stamped `translation.health_blocked` and kept in page_revisions (#5376).
 *   An empty or whitespace-only `text` is never stored either (#4685): the page is stamped
 *   `translation.fail_reason: 'empty_response'` (recordEmptyTranslation) and the result carries
 *   {written:false, emptyResponse:true, reason:'empty_response'}, `text` = the existing translation.
 *   Nor a page that carries its neighbour's English (#5026, neighbour-guard.mjs): reasons 'neighbour-leak' and
 *   'absorbs-neighbour', judged against the stored English of n-1 and n+1, stamped and kept like 'hidden-meta'.
 * @param {Object<number,string>} [args.neighbours] page_number → English, for pages of the same reply written
 *   together: overrides the stored English of n-1 / n+1 in the neighbour check.
 * @returns {{written: boolean, protected: boolean, unhealthy?: boolean, emptyResponse?: boolean, reason?: string, text: string}}
 *   — when protected, `text` is the EXISTING human translation (use it for
 *   previous-page continuity); when written, it is the sanitized new text.
 */
export async function writePageTranslation(db, { page, book, text, promptRef, model, jobId, note, extraSet, overwriteHuman = false, refuseUnhealthy = false, call, engine, finishReason, partial, writeGuard = true, neighbours = null }) {
  // What produced this text (#4613) — required, one of:
  //   call:   { call_site, api?, model?, promptText, generationConfig, run?, context?, response?,
  //             prompt_sent_hash?, prompt_sent_chars? } — the door builds the engine block here,
  //             with input = the OCR text on `page` (its content hash is what a later re-OCR
  //             is compared against).
  //   engine: a block already built by geminiEngine()/engineFromBatchJob(), or
  //           notRecorded(reason) for a RESTORE of text whose origin is not on record.
  // Neither → refuse. A door that sometimes stamps provenance is worse than one that never
  // does, because the stamped rows are believed.
  if (!call && !engine) {
    throw new Error('writePageTranslation: pass `call` (what produced this text) or `engine` — every translation writer records its provenance (#4613)');
  }
  const resolvedModel = model || getTranslateModelForBook(book);
  const engineBlock = engine || geminiEngine({
    call_site: call.call_site,
    api: call.api || 'realtime',
    model: call.model || resolvedModel,
    prompt: { id: promptRef?.id, name: promptRef?.name, version: promptRef?.version, hash: promptRef?.content_hash, text: call.promptText, sent_hash: call.prompt_sent_hash, sent_chars: call.prompt_sent_chars },
    generationConfig: call.generationConfig,
    run: { code_version: await codeVersion(), host: host(), ...(jobId ? { job_id: jobId } : {}), ...(call.run || {}) },
    input: translationInput({ ocrText: page?.ocr?.data ?? '', ocrUpdatedAt: page?.ocr?.updated_at, context: call.context }),
    response: call.response,
  });
  // #5055: the write guard, on the text as the caller holds it — before sanitizeTranslationTags closes a cut tail tag.
  // Always on (writeGuard: false only for a restore of text whose shape is not this run's): a tag left open at the tail,
  // a text ending inside a tag, the provider's MAX_TOKENS, the CLI's partial flag. Its length rule is part of the
  // opt-in health gate below, after the refusals that name a defect more exactly (collapsed, reasoning-leak, …).
  if (writeGuard) {
    const g = checkWrittenText(text, { kind: 'translation', finishReason, partial });
    if (g.verdict === 'truncated') {
      const reason = await recordTruncatedTranslation(db, page, text, g, { jobId, model: resolvedModel });
      return { written: false, protected: false, unhealthy: true, truncated: true, reason, text };
    }
  }
  // T3 (#5148): a translation the model wrapped whole in <meta>/<note> renders as an empty page.
  // #5902: the model's definitions inside or bracketed after a <term> are stored as <note>s.
  let clean = unwrapHiddenTranslation({ ocr: page?.ocr?.data, tr: guardTranslationText(sanitizeTranslationTags(text)), type: page?.page_type }).text;
  // #5734: the measured Korean 그-for-"that" is repaired here; any other stray script is refused below.
  const stray = strayScriptVerdict(clean, { ocr: page?.ocr?.data, language: book?.language });
  clean = stray.text;

  // Opt-in semantic health gate (#3756): never persist an obviously collapsed
  // or runaway translation to pages. The refused text IS kept as evidence in
  // page_revisions (source: 'health-gate-refused', #3826) — it cost real money
  // and tunes the detector; only the reader-facing write is refused.
  if (refuseUnhealthy) {
    const health = assessTranslationHealth(page?.ocr?.data, clean, { lang: book?.language });
    if (!health.healthy) {
      await persistRefusedTranslation(db, page, clean, health.reason, { jobId, model });
      return { written: false, protected: false, unhealthy: true, reason: health.reason, text: clean };
    }
    // #5055: English under 0.35× its source, in a language whose census allows that rule — a cut page, asked for again.
    const short = writeGuard ? checkWrittenText(clean, { kind: 'translation', source: page?.ocr?.data, lang: book?.language, type: page?.page_type }) : null;
    if (short?.verdict === 'truncated') {
      const reason = await recordTruncatedTranslation(db, page, clean, short, { jobId, model: resolvedModel });
      return { written: false, protected: false, unhealthy: true, truncated: true, reason, text: clean };
    }
  }

  // Human-edit guard (#3734): a translation a person wrote or corrected by
  // hand (source: 'manual', or edited_by set) must never be silently replaced
  // by AI output — no automated heuristic outranks a human. Refuse by default;
  // a caller that REALLY means it passes { overwriteHuman: true }.
  const current = await db.collection('pages').findOne(
    { id: page.id },
    { projection: { book_id: 1, page_number: 1, page_type: 1, 'ocr.data': 1, 'translation.source': 1, 'translation.edited_by': 1, 'translation.data': 1 } }
  );
  const existing = current?.translation;
  const isHumanEdited = !!existing && (existing.source === 'manual' || !!existing.edited_by);
  if (isHumanEdited && !overwriteHuman) {
    return { written: false, protected: true, text: existing.data };
  }

  // Always on (#4685): an empty answer is never stored, so it can neither blank a page that has
  // English nor make one without it look done. Recorded as a failure; `text` is the page's
  // existing translation, for continuity.
  if (isEmptyTranslation(clean)) {
    await recordEmptyTranslation(db, page);
    return { written: false, protected: false, emptyResponse: true, reason: EMPTY_RESPONSE_REASON, text: existing?.data || '' };
  }

  // Always on, unlike the opt-in gate above (#5376): a translation whose continuity <meta> holds
  // the page is never stored, whoever the caller is — the reader would be shown an empty page.
  // The refusal is recorded on the page and the text kept, so the words can be put back in the
  // body later without a second model call.
  if (hidesPageInMeta(clean)) {
    await recordRefusedTranslation(db, page, clean, HIDDEN_META_REASON, { jobId, model: resolvedModel });
    return { written: false, protected: false, unhealthy: true, reason: HIDDEN_META_REASON, text: clean };
  }

  // Always on too (#6117): the model's reasoning or a chat reply is never stored as a page's English,
  // whoever the caller is. Stamped and kept like the two refusals around it.
  if (refusableReasoningLeak(clean)) {
    await recordRefusedTranslation(db, page, clean, REASONING_LEAK_REASON, { jobId, model: resolvedModel });
    return { written: false, protected: false, unhealthy: true, reason: REASONING_LEAK_REASON, text: clean };
  }

  // Always on too (#5734): an English translation with a script that belongs to neither the source
  // nor the book's language, in running text, is refused, stamped and kept, like the hidden page.
  if (stray.refuse) {
    await recordRefusedTranslation(db, page, clean, STRAY_SCRIPT_REASON, { jobId, model: resolvedModel });
    return { written: false, protected: false, unhealthy: true, reason: STRAY_SCRIPT_REASON, text: clean };
  }

  // Always on too (#5026): a page's English that is its neighbour's (a shared run with the stored English of n-1 or
  // n+1 the sources do not share, or a length that is this page's source plus a neighbour's) is refused, stamped and
  // kept. Not on a restore (writeGuard: false, or a notRecorded engine), whose text is not this run's.
  if (writeGuard && !isNotRecorded(engineBlock)) {
    const at = { id: page.id, book_id: page.book_id ?? current?.book_id ?? book?.id, page_number: page.page_number ?? current?.page_number, page_type: page.page_type ?? current?.page_type };
    const nb = await neighbourGate(db, at, clean, { ocr: page?.ocr?.data ?? current?.ocr?.data ?? '', neighbours, jobId, model: resolvedModel });
    if (nb.refused) return { written: false, protected: false, unhealthy: true, reason: nb.reason, text: clean };
  }

  // Promise 3 delegates to the blessed revision helper (scripts/lib/
  // page-revisions.mjs): marker-text skip, reason field, never throws.
  await saveRevisionBeforeOverwrite(db, page.id, 'translation', { jobId, reason: note });

  // #5942: the book's words and the notes, stored beside `data` (which is never rewritten for them).
  const layers = translationLayers(clean, { promptVersion: promptRef?.version });
  await db.collection('pages').updateOne(
    { id: page.id },
    {
      $set: {
        translation: {
          data: clean,
          text: layers.text,
          text_from: layers.text_from,
          language: 'English',
          model: resolvedModel,
          updated_at: new Date(),
          source: 'ai',
          prompt_version: String(promptRef?.version ?? ''),
          prompt_id: promptRef?.id,
          prompt_hash: promptRef?.content_hash,
          prompt_name: promptRef?.name,
          // content_hash + engine (#4613); the marker form only on a restore.
          ...(isNotRecorded(engineBlock) ? { content_hash: contentHash(clean), engine: engineBlock } : translationProvenance(clean, engineBlock)),
        },
        ...(extraSet || {}),
        updated_at: new Date(),
      },
      // A new translation is the exit from the stale marker (#4927).
      $unset: CLEAR_STALE_UNSET,
    }
  );
  await writePageAnnotations(db, [{ page_id: page.id, book_id: page.book_id ?? current?.book_id ?? book?.id, run_id: jobId, layers }]);
  // The write-time seam guard (#6742): OFF unless SEAM_GUARD=dry|apply (or the box's SEAM_GUARD_FILE says so). It runs
  // after the commit, is bounded and fail-open, and skips its own writes; loaded only when on, so this door does not
  // depend on it otherwise.
  if (seamGuardOn()) {
    try {
      const { runSeamGuard } = await import('../maintenance/seam-repair-6742/guard.mjs');
      await runSeamGuard(db, { page, book, note, jobId });
    } catch { /* never the translation write's failure */ }
  }
  return { written: true, protected: false, text: clean };
}

/**
 * Bulk form of the human-edit guard, for batch collectors that write many
 * pages at once: which of these pages have a human-edited `field`
 * ('translation' | 'ocr')? Returns the Set of protected page ids — batch
 * results for those pages must be skipped, not written. Same predicate as
 * writePageTranslation's guard (source 'manual' or edited_by set); manual
 * edits stamp the identical convention on both fields (/api/pages/[id]).
 * TS twin: findHumanEditedPageIds in src/lib/translate-write.ts.
 */
export async function findHumanEditedPageIds(db, pageIds, field = 'translation') {
  if (!pageIds || pageIds.length === 0) return new Set();
  const docs = await db.collection('pages').find(
    {
      id: { $in: pageIds },
      $or: [
        { [`${field}.source`]: 'manual' },
        { [`${field}.edited_by`]: { $exists: true, $nin: [null, ''] } },
      ],
    },
    { projection: { id: 1 } }
  ).toArray();
  return new Set(docs.map(d => d.id));
}

/**
 * Recount the book after a translation write. Delegates to recountBook(), the one
 * writer of the six counters, which also restamps `translation_state` — so a book
 * this job carried past 90% is `readable` on every collection grid at the next
 * catalog sync, not after sync-worker's next pass (#6824; Taillevent, #6780). It
 * bumps updated_at (which the catalog sync keys on) when a counter or rung moved.
 * Extra fields (e.g. a status transition) are written after, with updated_at.
 * Returns recountBook()'s result.
 */
export async function syncBookTranslationCounters(db, bookId, extraSet = {}) {
  const result = await recountBook(db, bookId, { reason: 'translate-core:syncBookTranslationCounters' });
  if (Object.keys(extraSet).length) {
    await db.collection('books').updateOne({ id: bookId }, { $set: { ...extraSet, updated_at: new Date() } });
  }
  return result;
}
