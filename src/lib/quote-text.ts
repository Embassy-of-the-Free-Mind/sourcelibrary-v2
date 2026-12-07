/**
 * Which text on a page is the quotable one? (#3939)
 *
 * The quote API used to answer this with `page.translation.data` or a 404. That
 * makes an ENGLISH-ORIGINAL page unquotable *by construction*: there is nothing
 * to translate, so `pages_translated` stays 0 forever and every call to the tool
 * whose description says "ALWAYS use before putting text in quotation marks"
 * returns `no_translation`. Dee's *Mathematicall Praeface* — findable by search,
 * one of the most-cited texts in the history of Renaissance mathematics — could
 * be located and never cited.
 *
 * So: translation when there is one, else the OCR transcription when the leaf is
 * already in the reader's language, else nothing. The `source` discriminator is
 * not decoration — a caller must be able to tell "this is our translation" from
 * "this is the page's own words, transcribed", because a quote is a claim about
 * who wrote the words (the same reason `translation_note` exists for translated
 * editions, `.claude/docs/invariants/quote-and-snippet-integrity.md`).
 *
 * A FOREIGN page with no translation still returns null here when English was
 * asked for. Serving Latin under a field a caller reaches for when it wants
 * quotable English is how a translator's words get attributed to an author;
 * those callers keep the `no_translation` answer. But a caller that asks for
 * the page IN ITS OWN LANGUAGE (`lang=de` on a German leaf) is asking for the
 * transcription, and gets it (#7458): search serves those pages as `ocr`
 * snippets and tells the caller to check them with get_quote, which then
 * refused every untranslated page of Simmel and du Bois-Reymond.
 */
import type { Page } from '@/lib/types';
import { stripEditorialWrappers } from '@/lib/strip-editorial-wrappers';
import { markForExport } from '@/lib/provenance';
import { isEnglishOriginalPage } from '@/lib/english-page-language';
import { getTranslation } from '@/lib/page-translations';
import { serveEnglishOriginalPage } from '@/lib/english-original-text';
import { declaredPageLanguage } from '@/lib/english-page-language';
import { sameLanguage } from '@/lib/language-normalize';
import { parseTranslationLayers, type AnnotationType } from '@/lib/translation-layers';
import { APPARATUS_HEAD } from '@/lib/term-definitions';

export type QuoteTextSource = 'translation' | 'ocr_original' | 'source_column';

export interface QuotableText {
  /** Wrapper-stripped, verbatim, ready to be put inside quotation marks. */
  text: string;
  source: QuoteTextSource;
  /**
   * The ISO code of the language `text` is actually IN — not the one that was
   * asked for. A caller that requested `es` and received `en` must be able to
   * see that it happened; a quote is a claim about words, and a silent
   * substitution makes the caller assert something it never checked (#4095).
   */
  lang: string;
  /**
   * The translator model's own commentary, taken OUT of `text` (#8567): explanatory
   * `<note>`s, the definitions it wrote after a `<term>`, image descriptions, and
   * the original-language phrases it kept in a note. None of it is the page's
   * words in translation, so none of it belongs inside quotation marks; it is
   * returned here, labelled, so nothing is lost. Absent when there is none.
   */
  editorial?: EditorialAnnotation[];
  /**
   * What stands on the leaf beside the running text, taken OUT of `text` (v3#594): marginal
   * notes, running heads, page and folio numbers, signature marks, catchwords, footnotes. Also
   * the uncertain readings and insertions that stay in `text`, flagged `in_text`. Absent when
   * the page has none, or when its mark-up could not be read exactly (then `text` keeps its tags).
   */
  pageMarks?: PageMark[];
}

export type PageMarkKind =
  | 'margin' | 'header' | 'page_number' | 'folio' | 'signature' | 'catchword' | 'footnote'
  | 'unclear' | 'insert';

export interface PageMark {
  kind: PageMarkKind;
  /** The mark's own words, in the language of the quotable text. */
  text: string;
  /** The last words of the running text before it on its line, or null when it opened the line. */
  after: string | null;
  /** Set when the words are still in the quotable text (an uncertain reading, an insertion). */
  in_text?: true;
}

/** Told to every caller that receives `page_marks`. Agents act on these sentences. */
export const PAGE_MARKS_NOTE =
  'page_marks lists what stands on this leaf beside the running text: marginal notes, running heads, '
  + 'page and folio numbers, signature marks, catchwords and footnotes. Their words are taken out of the '
  + 'quotable text so that a sentence is not broken by them, and each is given with its kind and the '
  + 'words it stood after. They are on the page, so they can be quoted, as what they are: "marginal '
  + 'note", "running head", "footnote". Do not join them into a sentence of the body text. A mark with '
  + 'in_text is still in the quotable text (without it, it stands inside another mark listed here): "unclear" is a reading the transcriber was not sure of, so '
  + 'say so if the quotation turns on it; "insert" is a word added above the line or in the margin. A '
  + '<gloss>…</gloss> left in the text is a gloss whose writer cannot be told from the transcription, '
  + 'the page or the translator: leave it out of a quotation unless you have seen it on the page image. '
  + 'page_marks covers the cited page only; a context page is served as running text without them.';

export interface EditorialAnnotation {
  /** note | definition | gloss-model | image | original (translation-layers.ts). */
  type: AnnotationType;
  /** The words in `text` it is attached to, or null when it stood alone. */
  anchor: string | null;
  body: string;
}

/** Told to every caller that receives `editorial_notes`. Agents act on these sentences. */
export const EDITORIAL_NOTES_NOTE =
  'editorial_notes holds the translator model\'s own commentary on this page (explanations, '
  + 'definitions of terms, descriptions of images, and original-language phrases it kept), taken out '
  + 'of the quotable text because none of it is printed on the page. Do not put it inside quotation '
  + 'marks or attribute it to the author. Type "original" is a phrase from the source language that the '
  + 'translator preserved; quote it only as the original wording of the anchor phrase.';

/**
 * Split a stored translation into the words to quote and the model's commentary.
 * Uses the same split the reader's notes toggle uses (translation-layers.ts, #5942).
 * When that parser cannot place every annotation exactly it reports `exact: false`;
 * then the text is served as stored, tags and all, rather than losing commentary
 * that a caller could otherwise still see and recognise.
 */
function separateCommentary(text: string): Pick<QuotableText, 'text' | 'editorial' | 'pageMarks'> {
  const layers = parseTranslationLayers(text);
  // The parser could not place every annotation: its commentary stays where it was stored.
  if (!layers.exact) return separatePageMarks(text);
  const placed = layers.annotations.map((a) => ({ at: a.layout.at, type: a.type, anchor: a.anchor.phrase, body: a.body.trim() }));
  const glosses = liftModelGlosses(layers.text);
  // Page order: the parser's annotations by where they stood, a lifted gloss by where it was cut.
  const editorial = [...placed, ...glosses.lifted]
    .sort((a, b) => a.at - b.at)
    .map(({ type, anchor, body }) => ({ type, anchor, body }));
  if (!tidy(glosses.text)) return separatePageMarks(text);
  // Judged on the STORED text: the parser repairs unpaired tags on its way (it drops a stray
  // closer), and a repaired margin note reads as body text. Such a page keeps its tags.
  const plain = liftPageMarks(text) ? separatePageMarks(glosses.text) : { text: tidy(glosses.text) };
  return editorial.length ? { ...plain, editorial } : plain;
}

/**
 * `(?<![ \t])` in these patterns: a run of spaces is tried once, from its first character. Without
 * it the engine retries from every character of the run, and a page with a 30,000-space run (a
 * transcribed table, a runaway line) took seconds per pattern. Lookbehind is safe here because
 * this module only runs on the server; `notes-off.ts`, which the reader ships, needs another cure.
 */
const tidy = (text: string) => text.replace(/(?<![ \t])[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();

/**
 * The running words of a page, and beside them what else stands on the leaf (v3#594).
 * A page that is nothing but marks (a map's labels, a title in a running head) or whose
 * mark-up does not pair up is served as stored: see `liftPageMarks`.
 */
function separatePageMarks(text: string): Pick<QuotableText, 'text' | 'pageMarks'> {
  const lifted = liftPageMarks(text);
  // A column or page seam carries no words. In running text it is a paragraph break, as
  // `<leaf-break/>` already is (strip-editorial-wrappers.ts): a sentence often runs across one.
  const words = lifted ? tidy(lifted.text.replace(/(?<![ \t])[ \t]*<(?:column|page)-break\s*\/?>[ \t]*/gi, '\n\n')) : '';
  if (!lifted || !words) return { text: tidy(text) || text };
  return lifted.marks.length ? { text: words, pageMarks: lifted.marks } : { text: words };
}

/**
 * The running text of a stored TRANSCRIPTION (or one block of it), as the quote door serves a
 * leaf's own words: editorial wrappers out, running heads, margins, folio and signature marks
 * lifted out. For callers that set the original beside a translation (the book front page's
 * passages, #96) and must read the original the same way this module reads it.
 */
export function transcriptRunningText(raw: string | null | undefined): string {
  const own = raw ? stripEditorialWrappers(raw).trim() : '';
  return own ? separatePageMarks(own).text : '';
}

/** Tags whose words leave the running text for `page_marks`. */
const LIFTED_MARKS: Record<string, PageMarkKind> = {
  margin: 'margin', header: 'header', 'page-num': 'page_number', folio: 'folio',
  sig: 'signature', catchword: 'catchword', footnote: 'footnote',
};
/** Tags whose words stay in the running text. `term` is our own highlight and is not reported. */
const INLINE_MARKS: Record<string, PageMarkKind | null> = { term: null, unclear: 'unclear', insert: 'insert' };
const MARK_TAG = new RegExp(`<(/?)(${[...Object.keys(LIFTED_MARKS), ...Object.keys(INLINE_MARKS)].join('|')})(?:\\s[^>]*)?>`, 'gi');

/**
 * Take the page's marks out of its running text (v3#594).
 *
 * `get_quote` text is what a caller is told to copy verbatim, and on 82% of translated pages it
 * carried tags (3,609 pages, 2026-11-20), some of them mid-sentence: Seneca scan 82 read "shatter
 * the <margin>35</margin> solid bodies". Every client had to know to drop them, and to know that
 * a running head or a line number between two words is not part of the sentence.
 *
 * So the words of a marginal note, running head, printed page or folio number, signature mark,
 * catchword and footnote move to a list, each with its kind and the words it stood after. Nothing
 * is deleted: page furniture is labelled, never dropped. An uncertain reading (`<unclear>`) and a
 * scribal insertion (`<insert>`) belong to the sentence, so their words stay and the list only
 * records that they are there. `<term>` is our highlight and is unwrapped. `<gloss>`, `<note>`
 * and `<image-desc>` are not touched here: see `liftModelGlosses` for why a gloss cannot be moved
 * by rule.
 *
 * One pass, a stack, no backtracking. Stored mark-up is not always well-formed (#3698: a margin
 * closed before its note, a tag never closed). When these tags do not pair up exactly the answer
 * is null and the caller serves the text as stored, where a reader can still see the tags.
 */
function liftPageMarks(text: string): { text: string; marks: PageMark[] } | null {
  const marks: PageMark[] = [];
  // The running text so far, in pieces. A mark's words are cut back out by piece, so the cost
  // keeps step with the page's length: one growing string is copied again at every mark, and a
  // million-character page (a runaway transcription) then took seven seconds.
  const out: string[] = [];
  const open: Array<{ tag: string; piece: number; marksAt: number }> = [];
  let last = 0;
  for (const m of text.matchAll(MARK_TAG)) {
    const at = m.index ?? 0;
    if (at > last) out.push(text.slice(last, at));
    last = at + m[0].length;
    const tag = m[2].toLowerCase();
    if (!m[1]) {
      if (m[0].endsWith('/>')) continue;
      open.push({ tag, piece: out.length, marksAt: marks.length });
      continue;
    }
    const frame = open.pop();
    if (!frame || frame.tag !== tag) return null;
    const inner = out.splice(frame.piece).join('');
    // Inside a mark that is still open, `after` and the trim below stay within that mark's words.
    const floor = open.length ? open[open.length - 1].piece : 0;
    const words = inner.replace(/\s+/g, ' ').trim();
    if (tag in INLINE_MARKS) {
      const kind = INLINE_MARKS[tag];
      if (kind && words) marks.push({ kind, text: words, after: wordsBefore(lineSoFar(out, floor)), in_text: true });
      if (inner) out.push(inner);
      continue;
    }
    // A reading marked inside this mark left the text with it.
    for (const within of marks.slice(frame.marksAt)) delete within.in_text;
    if (words) marks.push({ kind: LIFTED_MARKS[tag], text: words, after: wordsBefore(lineSoFar(out, floor)) });
    // The mark takes one side's space with it, and leaves one where two words would meet.
    const next = text[last];
    const tail = out.length ? out[out.length - 1] : '';
    if (next === undefined || /[\s,.;:!?)\]]/.test(next)) trimEnd(out, floor);
    else if (tail && !/\s/.test(tail[tail.length - 1])) out.push(' ');
    if (!out.length || out[out.length - 1].endsWith('\n')) while (text[last] === ' ' || text[last] === '\t') last++;
  }
  if (open.length) return null;
  if (last < text.length) out.push(text.slice(last));
  return { text: out.join(''), marks };
}

/** Drop spaces and tabs from the end of the pieces, never reaching below piece `floor`. */
function trimEnd(pieces: string[], floor: number): void {
  while (pieces.length > floor) {
    const piece = pieces[pieces.length - 1];
    let end = piece.length;
    while (end > 0 && (piece[end - 1] === ' ' || piece[end - 1] === '\t')) end--;
    if (end === piece.length) return;
    if (end > 0) { pieces[pieces.length - 1] = piece.slice(0, end); return; }
    pieces.pop();
  }
}

/** The end of the text so far, back to the start of its line or to piece `floor` (or far enough to hold three words). */
function lineSoFar(pieces: string[], floor: number): string {
  let line = '';
  for (let i = pieces.length - 1; i >= floor && line.length < 400; i--) {
    const cut = pieces[i].lastIndexOf('\n');
    if (cut >= 0) return pieces[i].slice(cut + 1) + line;
    line = pieces[i] + line;
  }
  return line;
}

const GLOSS_SPAN = '<gloss(?:\\s[^>]*)?>([^<]*)<\\/gloss>';
/** A gloss inside a term chip: `<term>spirit<gloss>Latin: spiritus.</gloss></term>`. */
const TERM_WITH_GLOSS = /<term>((?:[^<]|<gloss(?:\s[^>]*)?>[^<]*<\/gloss>)*)<\/term>/gi;
/** A gloss anywhere else, with the spaces before it. */
const GLOSS_ALONE = new RegExp(`(?<![ \\t])([ \\t]*)${GLOSS_SPAN}`, 'gi');

/** Does a gloss open with the model's own label (`original: …`, `Latin: …`, `original Hebrew: …`)? */
function hasModelLabel(body: string): boolean {
  const label = body.match(/^\s*([^:\n]{1,24}):\s/);
  return !!label && APPARATUS_HEAD.test(label[1].trim());
}

const glossType = (body: string): AnnotationType => (/^\s*original\b[^:\n]{0,20}:/i.test(body) ? 'original' : 'gloss-model');

/** The words a gloss follows on its own line, never across a tag: at most three. */
function wordsBefore(text: string, at: number = text.length): string | null {
  const line = text.slice(text.lastIndexOf('\n', at - 1) + 1, at);
  const run = line.slice(line.lastIndexOf('>') + 1).replace(/(?<![\s,;:.!?"'’”)\]])[\s,;:.!?"'’”)\]]+$/, '');
  const words = run.split(/\s+/).filter(Boolean);
  return words.length ? words.slice(-3).join(' ') : null;
}

/**
 * The translator model's glosses that `parseTranslationLayers` leaves in the text (v3#594).
 *
 * `<gloss>` is the page-mark tag for a gloss printed or written on the leaf, so the parser keeps
 * it. The model also uses the tag for its own explanations, and the parser recognises that only
 * straight after a `<term>`. Two more shapes are the model's by their form alone:
 *
 *   1. a gloss INSIDE a term chip: `the <term>spirit<gloss>Latin: spiritus.</gloss></term>`;
 *   2. a gloss that opens with the model's own label: `שמע <gloss>original Hebrew: Shema,
 *      meaning "Hear"</gloss>`.
 *
 * Every other gloss stays in the text. Most of those are the model's too (`Lyaeus
 * <gloss>Bacchus</gloss>`), but a dictionary page uses the same tag for the definitions it
 * prints, and nothing in the markup tells the two apart (measured on v3#594). Each lifted gloss is
 * returned with where it stood, so nothing is lost.
 */
function liftModelGlosses(text: string): { text: string; lifted: Array<EditorialAnnotation & { at: number }> } {
  const lifted: Array<EditorialAnnotation & { at: number }> = [];
  if (!/<gloss[\s>]/i.test(text)) return { text, lifted };

  // `at` is a position in the text handed in, the same measure the parser's annotations use, so
  // the two lists sort together. The second pass reads the first pass's output; `cuts` maps back.
  const cuts: Array<{ end: number; length: number }> = [];
  let shrunk = 0;
  let out = text.replace(TERM_WITH_GLOSS, (whole: string, inner: string, offset: number) => {
    const bodies: string[] = [];
    const words = inner.replace(GLOSS_ALONE, (_gloss: string, _lead: string, body: string) => { bodies.push(body); return ''; });
    // A chip that holds nothing but the gloss is left to the label rule below.
    if (!bodies.length || !words.trim()) return whole;
    for (const body of bodies) lifted.push({ at: offset, type: glossType(body), anchor: words.trim(), body: body.trim() });
    const chip = `<term>${words}</term>`;
    shrunk += whole.length - chip.length;
    cuts.push({ end: offset + whole.length - shrunk, length: whole.length - chip.length });
    return chip;
  });

  out = out.replace(GLOSS_ALONE, (whole: string, lead: string, body: string, offset: number, src: string) => {
    if (!hasModelLabel(body)) return whole;
    const before = src.slice(Math.max(0, offset - 300), offset);
    const chip = before.match(/<(term|unclear|margin|insert)>([^<]*)<\/\1>$/i);
    const at = offset + cuts.reduce((sum, cut) => (cut.end <= offset ? sum + cut.length : sum), 0);
    lifted.push({ at, type: glossType(body), anchor: chip?.[2].trim() || wordsBefore(src, offset), body: body.trim() });
    // As a note does: the gloss takes its leading space with it when punctuation, a space or the
    // line's end follows, so `שמע <gloss>original Hebrew: …</gloss>, that is` reads `שמע, that is`.
    const next = src[offset + whole.length];
    return next === undefined || /[ \t\n,.;:!?)\]]/.test(next) ? '' : lead;
  });
  return { text: out, lifted };
}

/**
 * What a caller has to be told when the quote is the page's own English rather
 * than a translation of it. Spelled out because agents act on these sentences.
 */
export const OCR_ORIGINAL_NOTE =
  'This page needs no translation: the text printed on the leaf is already English, so the quotable '
  + 'text is the transcription, never a translation (any English-to-English "translation" this book may '
  + 'still count in pages_translated is a machine rewording and is not served — #7100). The quotable text is served as `original` '
  + '(text_source: "ocr_original") — an AI transcription of the scan, uncorrected, preserving period '
  + 'spelling, long-s forms and printer marks, and any passage the page itself quotes in another '
  + 'language exactly as printed. Quote it as the source\'s own words and never describe it as a '
  + 'translation. Where the exact wording carries weight, check it against the leaf with '
  + 'include_image.';

/**
 * The same, for a leaf transcribed in its own non-English language and served
 * because the caller asked for that language (#7458). There is no translation
 * of this page; nothing here is ours but the transcription.
 */
export const ORIGINAL_LANGUAGE_NOTE =
  'This page has no translation yet. You asked for it in its own language, so the quotable text is the '
  + 'transcription of the leaf, served as `original` (text_source: "ocr_original"): an AI transcription '
  + 'of the scan, uncorrected, preserving period spelling, abbreviations and printer marks. Quote it as '
  + 'the source\'s own words in the original language. Any English rendering of it is yours, not the '
  + 'library\'s: do not put one in quotation marks as if it were. Where the exact wording carries '
  + 'weight, check it against the leaf with include_image.';

/**
 * Is this leaf in `lang`? The page's own `<language>` declaration decides when
 * there is one (a German volume can hold Latin leaves); the book's edition
 * language only when the page declared nothing. Errs toward false: without
 * the book and without a declaration there is no claim to serve under.
 */
export function pageIsInLanguage(
  ocrData: string | null | undefined,
  lang: string,
  book?: { language?: unknown } | null,
): boolean {
  const declared = declaredPageLanguage(ocrData);
  if (declared) {
    return declared.split(/[,;/]|\band\b/).map((p) => p.trim()).filter(Boolean)
      .some((p) => sameLanguage(p, lang));
  }
  const bookLanguage = typeof book?.language === 'string' ? book.language : null;
  return !!bookLanguage && sameLanguage(bookLanguage, lang);
}

/**
 * What a caller has to be told when the localized text is the leaf's OWN column
 * rather than a translation we made.
 *
 * A parallel-text manuscript carries two languages side by side, and where one
 * of them is the language asked for, the honest answer is that column — not a
 * machine pivot standing in front of it. But the two are indistinguishable once
 * they are in the same field, and the difference is the whole citation: these
 * words are Ximénez's of 1701 and Sahagún's of 1577, and their period spelling
 * ("ensuberbescas", "baxa la cabeça") is theirs, not OCR error to be tidied
 * away. Spelled out because agents act on these sentences.
 */
export const SOURCE_COLUMN_NOTE =
  'This text is not our translation. It is the column of the leaf that is already written in this '
  + 'language — a bilingual manuscript with the languages in parallel columns — transcribed from the '
  + 'scan by AI, uncorrected, preserving period spelling and scribal abbreviation. Attribute the '
  + 'wording to the historical translator or scribe named in the book record, never to Source '
  + 'Library, and do not modernise it when quoting. Where the exact wording carries weight, check it '
  + 'against the leaf with include_image.';

/**
 * `pages.translations.<iso>.source` written by
 * `scripts/maintenance/extract-source-columns.mjs`. Twin of
 * `SOURCE_COLUMN_PROVENANCE` in `scripts/lib/source-column.mjs` — a plain string
 * on both sides; the writer is a node script and cannot import this module.
 */
export const SOURCE_COLUMN_PROVENANCE = 'source-column';

/**
 * Does this quotable text contain marginalia? (#4362)
 *
 * `<margin>` is a real page mark, not an editorial wrapper — its content stays
 * in quotable text (quote-and-snippet-integrity.md) in two forms: the tag the
 * OCR prompts emit, and the `[[margin: …]]` bracket form NotesRenderer also
 * normalizes. The tag does NOT say who wrote the note. The OCR prompts
 * (src/lib/types/prompt.ts) use it for everything in the margin: an edition's
 * printed side notes, chapter summaries, critical apparatus and line or
 * section numbers, as well as a reader's handwritten annotations. Only the
 * handwritten kind is copy-specific (it exists in one physical copy and needs
 * the copy clause, citation.copy, #4360); printed marginalia belong to the
 * edition and are in every copy. Telling callers that every <margin> is a
 * reader's note made a researcher's assistant report Burton's printed notes
 * and Burnet's apparatus as copy annotations (member report, 2026-11-07).
 */
export function containsMarginalia(text: string): boolean {
  return /<margin[\s>]/.test(text) || /\[\[margin:/.test(text);
}

/**
 * What a caller has to be told when the quoted page carries marginal text.
 * Spelled out because agents act on these sentences.
 */
export const MARGINALIA_NOTE =
  'This page carries marginal text (kind "margin" in page_marks; marked <margin>…</margin> or '
  + '[[margin: …]] in `original` and in any text served with its mark-up). The mark records '
  + 'only WHERE the text stands, not who wrote it. In printed books it is usually part of the edition: '
  + 'printed side notes, chapter summaries, critical apparatus, line or section numbers. Those are in '
  + 'every copy and are cited like the body text, as the edition\'s marginal note. Only a handwritten '
  + 'note is COPY-SPECIFIC: it exists in the one physical copy that was scanned, may be in a different '
  + 'hand, language or century, and should be called a "marginal annotation" and cited with the holding '
  + 'library named in citation.copy when present. Before calling a note handwritten or printed, look at '
  + 'the page image; if you cannot see it, say which you could not tell.';

/**
 * The quotable text of a page, or null when the page holds nothing citable.
 *
 * Emptiness is measured AFTER wrapper stripping on purpose: a page whose
 * `translation.data` is nothing but a `<meta>` block has no verbatim text in it,
 * and serving an empty string as a quote is worse than saying so.
 */
export function resolveQuoteText(
  page: Page,
  bookId: string,
  lang: string = 'en',
  // `mark: false` for text that is not leaving the building as an export — the
  // Librarian's model context (#5867). The watermark belongs on what a caller
  // copies out, not on what a model reads and paraphrases.
  // `book`: the book's language fields (ENGLISH_ORIGINAL_BOOK_PROJECTION).
  // On an English edition, a stored translation of an English leaf is a model's
  // rewording, not the author's words, and is never quotable (#7100). Every
  // caller that has the book must pass it.
  { mark = true, book }: { mark?: boolean; book?: object | null } = {},
): QuotableText | null {
  page = serveEnglishOriginalPage(page, book, { modernized: false });
  const stamp = (text: string) => (mark ? markForExport(text, bookId) : text);
  // A non-English edition is tried FIRST and falls back to English, reporting
  // which one it served. Never the other way round, and never silently: the
  // Spanish edition covers 103 books out of 22,000, so the fallback is the
  // common case and a caller that cannot see it has no way to know whether the
  // words it is about to quote are the ones a Spanish reader sees.
  if (lang && lang !== 'en') {
    const localized = getTranslation(page, lang);
    const cleaned = localized?.data ? stripEditorialWrappers(localized.data).trim() : '';
    if (cleaned) {
      // Same field, two different claims about authorship. `source-column` means
      // the words are the leaf's own — see SOURCE_COLUMN_NOTE.
      const source: QuoteTextSource =
        localized?.source === SOURCE_COLUMN_PROVENANCE ? 'source_column' : 'translation';
      const split = source === 'source_column' ? separatePageMarks(cleaned) : separateCommentary(cleaned);
      return { ...split, text: stamp(split.text), source, lang };
    }
    // The leaf's own words, asked for in their own language (#7458). Before the
    // English fallback: a reader who asked for the German page of a German book
    // wants Simmel, not our rendering of him.
    const ownRaw = page.ocr?.data || '';
    const own = ownRaw ? stripEditorialWrappers(ownRaw).trim() : '';
    if (own && pageIsInLanguage(ownRaw, lang, book as { language?: unknown } | null | undefined)) {
      return { ...separatePageMarks(own), source: 'ocr_original', lang };
    }
  }

  const translation = page.translation?.data
    ? stripEditorialWrappers(page.translation.data).trim()
    : '';
  if (translation) {
    const split = separateCommentary(translation);
    return { ...split, text: stamp(split.text), source: 'translation', lang: 'en' };
  }

  const ocrRaw = page.ocr?.data || '';
  const ocr = ocrRaw ? stripEditorialWrappers(ocrRaw).trim() : '';
  // The leaf's own English. Its language is a property of the page, not of the
  // request — asking for Spanish cannot make a 1570 English leaf Spanish.
  if (ocr && isEnglishOriginalPage(ocrRaw)) return { ...separatePageMarks(ocr), source: 'ocr_original', lang: 'en' };

  return null;
}
