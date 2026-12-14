// PRIOR ART: scripts/eval/plain-6728/prompts.mjs held PLAIN_EDITS / plainPrompt / plainSeed, the PLAIN prompt measured in
// v2#6728 and v2#7499 (in-memory edits of the live v13 text, each anchor found exactly once); they are MOVED here byte for
// byte and that file re-exports them. scripts/maintenance/translation-prompt-v21-life-words.mjs buildV21 stacks v21's
// block and is imported, not restated. scripts/lib/translate-core.mjs loadTranslationPrompts loads the DB default only;
// scripts/lib/translation-routing-table.json picks the engine, never the prompt. Looked in: scripts/lib (git grep
// "plainPrompt", "prompt_variant", "loadTranslationPrompts"), scripts/maintenance/translation-prompt-*.mjs.
/**
 * The PLAIN translation prompt in production (#1434 step 3, v2#7965 step 4, v2#7499).
 *
 * WHO IT SERVES: a reader of a newly translated page. PLAIN asks for the translation only: no notes, terms, summary,
 * keywords or meta. On v2#7499's benchmark it was about 0.25 more faithful than the house prompt on every engine and
 * halved the pages that omit text. Its notes come from the notes step (scripts/lib/notes-step.mjs), which runs on the
 * same lane right after the write.
 *
 * THE PROMPT: `Plain Translation` v22 in the prompts collection = buildV21(plainPrompt(v13)): PLAIN as measured, with
 * v21's life-words block stacked the way v21 stacks it (the adopted decision: "PLAIN, rebuilt on v21"). Seeded
 * NON-default by scripts/maintenance/translation-prompt-v22-plain.mjs: the DB default stays v21, so every path that
 * loads the default (the realtime and site paths, the retired paid lanes) keeps writing inline notes.
 *
 * WHERE IT IS USED (promptArmFor): every translation model, by default. A model is kept on the inline-notes default
 * only where a measurement says PLAIN fails on it (PLAIN_OPT_OUTS, each with its evidence). The readers that send it
 * (`cli-translate.mjs` and `claude-translate.mjs` read) are written by `cli-translate.mjs apply`, where the notes step
 * runs. The rule is by capability, not a model-name allowlist: an allowlist of `^gemini-3.8-flash` silently put the
 * live agy lanes back on inline notes when the bulk model became gemini-4-hydrogen-low on 2026-12-01 (#2166 gap 2).
 * Measurement: scripts/eval/experiments/2026-10-27-prompt-bench-7499.md (PLAIN passed at the pool level on all three
 * engines it ran, lite, 3.8 Flash and Opus, +0.24 to +0.26; omission pages halved); shipped by #1442.
 * TRANSLATION_PROMPT_ARM=default turns PLAIN off for a run (rollback without a deploy).
 *
 * A PLAIN read also gets the previous page's English through plainSeed (its notes, summary and keywords out), as the
 * benchmark sent it, and the reader's call wrapper loses its asks for a summary and keywords (plainWrapper).
 */
import crypto from 'node:crypto';
import { buildV21 } from '../maintenance/translation-prompt-v21-life-words.mjs';
import { NOTES_FREE_PROMPT_NAMES } from './notes-step.mjs';

const md5 = (s) => crypto.createHash('md5').update(String(s)).digest('hex');

// Each [find, replace] must match exactly once in the live v13 text.
export const PLAIN_EDITS = [
  // Output contract: remarks went to <meta>; plain has no remark channel but the untranslatable-page <warning>.
  ['- If you need to remark on anything — the source language differing from what was expected, OCR quality, uncertainty — put the remark INSIDE <meta>…</meta> or <warning>…</warning>. Any text outside tags is treated as part of the translation and corrupts the edition.\n',
   '- Do not remark on anything — the source language, OCR quality, your uncertainty. Any text you write is treated as part of the translation.\n'],
  ['Your response must begin either with a tag (e.g. <meta>) or with the first translated words of the page.',
   'Your response must begin with the first translated words of the page.'],
  // Inline annotations: no <note>, no <term>, <gloss> only for a gloss printed on the page.
  ['**Inline annotations (XML tags — toggleable by reader):**\n- <note>X</note> — interpretive notes, interpolated clarifications\n- <term>X</term> — technical/foreign terms kept in transliteration\n- <gloss>X</gloss> — definition immediately after a <term> tag; also translate interlinear annotations\n',
   '**Tags that mark what is on the page:**\n- <gloss>X</gloss> — ONLY an interlinear gloss printed in the source: translate it. Never a definition of your own.\n'],
  // Metadata tags section goes.
  ['**Metadata tags (hidden from readers):**\n- <meta>X</meta> for translator notes that should be hidden (e.g., continuity with previous page)\n\n', ''],
  // Do NOT use: the <meta>/<note> routes go; the bracket ban stays.
  ['  - Context from previous page → <meta>continues from previous page: ...</meta>\n  - Interpolated clarifications → <note>...</note>\n', '  - Context from previous page → leave it out; begin with this page\'s words\n'],
  ['- Bare (parenthetical glosses) after terms — use <term>word</term> <gloss>meaning</gloss> instead\n',
   '- Notes, definitions, glosses or explanations of your own, in any form: no tags, no (parentheses), no [brackets]\n'],
  // Embedded phrases: translate, no "original:" note.
  ['Use <note>original: "..."</note> to preserve important original phrases for scholars, but the main text must be fully readable in English without knowing other languages.',
   'The main text must be fully readable in English without knowing other languages.'],
  // Image descriptions: keep the OCR's own tag, translated literally (as #5919).
  ['If the OCR contains <image-desc>...</image-desc>, translate the description and wrap the ENTIRE paragraph in <note>...</note>. Image descriptions are editorial content, not original text — they must be toggleable. Do NOT leave image description prose untagged. Example:\n  OCR: <image-desc>A woodcut of a pelican feeding her young</image-desc>\n  Translation: <note>A woodcut depicts a pelican feeding her young from her own breast, a symbol of self-sacrifice in alchemical tradition.</note>\n',
   'If the OCR contains <image-desc>...</image-desc>, keep the tag and translate the description literally inside it. Add no interpretation. Example:\n  OCR: <image-desc>Ein Holzschnitt: ein Pelikan füttert seine Jungen</image-desc>\n  Translation: <image-desc>A woodcut: a pelican feeding her young</image-desc>\n'],
  // Instructions 1, 4, 5 lose their annotation half; the examples, 6, 7, 8 (museum label), the second 8 and 9 go.
  ['1. If the page continues a sentence from the previous page, start with <meta>continues from previous page</meta> then begin the translation mid-sentence naturally (no brackets, no ellipsis). Just write the continued text.\n',
   '1. If the page continues a sentence from the previous page, begin the translation mid-sentence naturally (no brackets, no ellipsis). Just write the continued text.\n'],
  ['4. Translate embedded Latin/Greek/Hebrew phrases to English, noting originals when significant.\n5. For foreign terms kept in transliteration: <term>Chesed</term> <gloss>Mercy/Loving-kindness</gloss>\n',
   '4. Translate embedded Latin/Greek/Hebrew phrases to English.\n5. A foreign term you keep in transliteration is written as plain text, undefined.\n'],
  ['\n**Examples of annotated translation:**\n- "He composed a very worthy book On the World and Religion <note>original: "De Seculo, & Religione"</note>; one On Fate and Fortune <note>original: "De Fato, & Fortuna"</note>; and another On Law and Medicine <note>original: "Della Legge, e della Medicina"</note>."\n- "The <term>prima materia</term> <gloss>first matter</gloss> must be purified through <term>calcination</term> <gloss>heating to powder</gloss> before the <term>opus</term> <gloss>the Great Work</gloss> can proceed."\n- "According to the <term>Sefer Yetzirah</term> <gloss>Book of Formation</gloss>, the ten <term>sefirot</term> <gloss>divine emanations</gloss> correspond to the paths of wisdom."\n6. For interpolated clarifications: <note>from the aspect of the secret</note>\n7. Add <note>...</note> inline to explain historical references or difficult phrases.\n8. Style: warm museum label - explain rather than assume knowledge.\n9. Preserve the voice and spirit of the original.\n8. Wrap ALL image/illustration descriptions in <note>...</note> — readers can toggle these off.\n9. END with <summary>...</summary> and <keywords>...</keywords> for indexing.\n',
   '6. Do not write notes, definitions, glosses, summaries, keywords or explanations of any kind. Another step writes those; your output is the translation only.\n7. Preserve the voice and spirit of the original.\n'],
  // The style section is about summaries and notes only.
  ['\n**Writing style for summaries and notes:**\n- Never use em-dashes (—). Use commas, colons, semicolons, or separate sentences.\n- Avoid: "delves into", "rich tapestry", "fascinating exploration", "sheds light on", "comprehensive", "intricate", "nuanced", "multifaceted", "offers a window into".\n- Use short, direct sentences. Scholarly but accessible.\n', ''],
  // Final output format: the translation alone.
  ['Translated text here (no wrapper brackets).\n\n<summary>1-2 sentence summary of this page\'s main content and significance</summary>\n<keywords>key concepts, names, themes in English, for indexing</keywords>',
   'Translated text here (no wrapper brackets), and nothing else.'],
];

export function plainPrompt(current) {
  let t = current;
  for (const [find, rep] of PLAIN_EDITS) {
    if (t.split(find).length !== 2) throw new Error(`PLAIN anchor not found exactly once: ${find.slice(0, 70)}`);
    t = t.replace(find, () => rep);
  }
  for (const tag of ['note', 'term', 'summary', 'keywords', 'meta']) if (new RegExp(`<\\/?${tag}\\b`).test(t)) throw new Error(`PLAIN still names <${tag}>`);
  return t;
}

/** The previous page's stored English as a PLAIN pipeline would hold it: interpretive blocks out, <term> unwrapped. */
export function plainSeed(text) {
  if (!text) return text;
  return String(text)
    .replace(/<(note|summary|keywords|gloss|meta|vocab)(?:\s[^>]*)?>[\s\S]*?<\/\1>/gi, '')
    .replace(/<\/?term(?:\s[^>]*)?>/gi, '')
    .replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

// ── the production prompt ─────────────────────────────────────────────────────────────────────────────────────────
export const PLAIN_PROMPT_NAME = 'Plain Translation';
export const PLAIN_PROMPT_VERSION = 22;
if (!NOTES_FREE_PROMPT_NAMES.has(PLAIN_PROMPT_NAME)) throw new Error('plain-translation: the notes step does not select PLAIN pages');
/** The v13 text PLAIN_EDITS are anchored on (translation-prompt-v21-life-words.mjs V13_HASH). */
export const V13_HASH = '516510147237b6a79d9d3f6e797bba7f';

/** v13's text → the PLAIN v22 text: PLAIN as measured, then v21's one block. */
export function buildPlainV22(v13Text) {
  if (md5(v13Text) !== V13_HASH) throw new Error(`plain-translation: the base is not v13 ${V13_HASH.slice(0, 8)} (${md5(v13Text).slice(0, 8)})`);
  return buildV21(plainPrompt(v13Text));
}

/**
 * The seeded PLAIN row as translate-core's prompt shape { text, ref }, or null when it is missing or its stored hash
 * does not match its text (the readers then use the default and say so).
 */
export async function loadPlainPrompt(db) {
  const doc = await db.collection('prompts').findOne({ type: 'translation', name: PLAIN_PROMPT_NAME, version: PLAIN_PROMPT_VERSION });
  if (!doc?.content) return null;
  const hash = md5(doc.content);
  if (doc.content_hash !== hash) return null;
  return { text: doc.content, ref: { id: doc._id?.toString(), name: doc.name, version: doc.version, content_hash: hash } };
}

const firstLanguage = (book) => String(book?.language || '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().split(/[;,/(]/)[0].trim();

/**
 * Where a measurement says PLAIN must not run. Each entry: which models (a test on the lower-cased model id), which
 * books (a test on the book's first language, or null for every book), and the evidence. Add an entry only with a
 * measurement behind it; an unmeasured model gets PLAIN, because every reader that sends it runs the notes step.
 */
export const PLAIN_OPT_OUTS = Object.freeze([
  Object.freeze({
    id: 'flash-lite',
    model: (m) => /flash-lite/.test(m),
    language: null,
    why: 'Flash-Lite: lite Greek failed the reversal guard (13 -> 18 of 69 pages), and no lite lane runs the notes step (v2#7499, 2026-10-27-prompt-bench-7499.md)',
  }),
  Object.freeze({
    id: 'opus-sanskrit-pali',
    model: (m) => /opus/.test(m),
    language: (l) => /\b(?:sanskrit|pali)\b/.test(l),
    why: 'Opus Sanskrit/Pali: reversal pages 0 -> 2, test-next (v2#7499, 2026-10-27-prompt-bench-7499.md)',
  }),
]);

/**
 * 'plain' or 'default' for one book on one engine, with the reason. PLAIN unless an opt-out with a measurement fits.
 * @param {{ model: string, book: object, env?: object }} p
 */
export function promptArmFor({ model, book, env = process.env }) {
  if (env.TRANSLATION_PROMPT_ARM === 'default') return { arm: 'default', why: 'TRANSLATION_PROMPT_ARM=default' };
  const lang = firstLanguage(book);
  if (lang === 'english') return { arm: 'default', why: 'English book (modernized, not translated)' };
  const m = String(model || '').toLowerCase().trim();
  if (!m) return { arm: 'default', why: 'no model named' };
  const out = PLAIN_OPT_OUTS.find((o) => o.model(m) && (!o.language || o.language(lang)));
  if (out) return { arm: 'default', why: out.why, opt_out: out.id };
  return { arm: 'plain', why: `${model}: PLAIN is the default for every translation model (v2#7499 pool pass; #2166)` };
}

/** The prompts a reader passes to translate-core for this book: PLAIN in place of the translation prompt, or as loaded. */
export function translationPromptsFor({ prompts, plain, model, book }) {
  return plain && promptArmFor({ model, book }).arm === 'plain' ? { ...prompts, translation: plain } : prompts;
}

/** True when a built prompt ref is the PLAIN row (a prompt that writes no notes). */
export const isPlainRef = (ref) => NOTES_FREE_PROMPT_NAMES.has(String(ref?.name ?? ''));

/**
 * The readers' call wrappers (the block and folio-marker rules, the reply suffixes) ask for a <summary> and <keywords>.
 * Under PLAIN those asks contradict the prompt; each is cut where it stands. Applied to the whole SENT prompt.
 */
export const PLAIN_WRAPPER_CUTS = [
  ['\n- After </translation>, give ONE <summary> and ONE <keywords> for the whole block.', ''],
  ['\n</translation>\n<summary>...</summary>\n<keywords>...</keywords>\n```', '\n</translation>\n```'],
  [', then the one <summary> and the one <keywords>,', ','],
  [" Each page's own <summary> and <keywords> go INSIDE that page's <translation> tag, just before its </translation>; never one summary for the whole reply.", ''],
  [' (its own <summary> and <keywords> included)', ''],
];
export function plainWrapper(sent) {
  let s = String(sent);
  for (const [find, rep] of PLAIN_WRAPPER_CUTS) s = s.split(find).join(rep);
  return s;
}
