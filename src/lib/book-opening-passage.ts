/**
 * The book's own words for its front page: up to three passages of the English translation, each
 * with the same passage in the original under it, each linked to its page (#103, #96).
 *
 * PRIOR ART: src/lib/quote-text.ts resolveQuoteText — decides WHICH text of a page is quotable and
 * takes the translator model's commentary out; this module calls it, and its twin for the
 * transcription (transcriptRunningText), and adds what they do not do: choose pages, choose whole
 * prose paragraphs on them, and pair each English paragraph with the original paragraph it
 * translates. src/lib/page-json-ld.ts — the reader's `text` excerpt is the first 500 characters of a
 * page, headings and running heads included, which is fine as structured data and wrong as a
 * quotation set in front of a reader. The parked picker of 2026-11-13 (branch
 * wip/parked-1113/book-passages) took a page's first lines and cut them at a clause or a word when no
 * sentence ended in reach, and set the original's first lines beside them without checking that they
 * were the same words; this module keeps its spread of passages through the sample and its book rules
 * (members-only early access, facing-page editions) and takes neither of those two steps.
 *
 * WHY. A front page carried a summary, a guide and a contents list, all written ABOUT the book, and
 * not one sentence OF it (measured 2026-11-12 on five books: 0 bytes). A person who searched for what
 * an author said, and a crawler that fetches a couple of hundred of our pages a day without running
 * JavaScript, both met our description and never the source. A phone reader stays about 20 seconds
 * and sees the top fifth of the page, so the passages sit high on it (#96).
 *
 * WHAT MAY BE SHOWN. Only text a signed-out reader is already given at the page's own URL:
 *  - a page inside the opening range (openingRangeMaxPage in src/lib/free-preview.ts: the first 20%,
 *    which was the free sample until 2026-11-30); past the 10-page free sample its link asks for a sign-in;
 *  - a page the reader lists (src/lib/reader-pages.ts);
 *  - the stored English translation as the quote door serves it (so a withheld translation, or an
 *    English leaf's machine rewording, yields nothing), and the stored transcription as the quote
 *    door serves a leaf's own words;
 *  - never a page marked unreadable, never a page a stored check has a warning on, never a book the
 *    pipeline holds (containment-on-finding.md), one still served as unsplit spreads, one in
 *    members-only early access, or a facing-page edition (its English is a published translator's,
 *    set leaf by leaf, not ours to pair).
 * A passage is one or more WHOLE paragraphs of one page, never cut: a paragraph that runs on to the
 * next page, or is too long to quote whole, is not used (but see the English-only fallback below: its
 * leading whole sentences; a sentence is never cut). Nothing is reworded, joined across pages,
 * or modernised.
 *
 * THE ORIGINAL BESIDE THE ENGLISH. The translation keeps the page's paragraphs, so each English
 * paragraph has the original paragraph it translates. That is checked, not assumed (`pairBlocks`):
 * every long paragraph of either text must pair with one of the other, in order, and each pair's
 * length must keep to the page's own proportion of original to English. A page that fails shows no
 * passage (fail closed): a wrong original under an English passage would be a misquotation.
 * One exception keeps what readers had before (#164): a book none of whose loaded pages pairs, but
 * which has a whole English passage under every other rule, gets that one passage, English only, with
 * no original set under it (an original block that cannot be shown to be the same words is not shown).
 * As in #164, that passage may be the leading whole sentences of a longer paragraph (`leadingSentences`).
 *
 * A BOOK PRINTED IN ENGLISH (`isEnglishOriginalBook`) is quoted from its transcription, the leaf's
 * own words as the quote door serves them, with no original under it and no translation label: our
 * stored "translation" of an English leaf is a model's rewording and is never quoted (#7100). The
 * same whole-paragraph rules apply; only the printed line ends are joined (`ownEnglishParagraph`).
 *
 * EVIDENCED PASSAGES FIRST (#1187). A page readers reached from a search engine, a page an article or
 * a shared citation already quotes, or a page printing a Wikiquote quotation (seen on the image) is
 * listed in `book_highlights` (src/lib/book-highlights.ts). Those pages are tried first, strongest
 * evidence first, under every rule above; positional passages fill what is left. A highlight page
 * past the free sample is not quoted unless it is already free to every reader (`seo_indexable`): the
 * link under a passage never lands on a sign-in wall, and no page is made free for the card.
 *
 * SOMEONE ELSE'S FRONT MATTER LAST (#1187). A preface or introduction by an editor, a translator or a
 * digitizer is not the book's opening passage when the author's own text is in the free sample: a
 * reader who came for Epictetus should meet Epictetus, not George Long. Such a page is known from the
 * stored record only (`frontMatterOf`): a chapter titled as front matter ("Introduction", "Translator's
 * Preface", "Vorrede") or a page typed `preface` / `dedication`, in a book whose record names someone
 * besides its author (a translator or editor who is not the author, or a role such as "ed." in the author
 * field; co-authors do not count), or whose title for the section names them. A preface in a book that
 * names no one else is taken to be the author's, and keeps its place. Someone else's front matter may
 * still be quoted, after the author's own passages, never before them.
 *
 * A book that yields nothing shows nothing. That is the common, correct outcome for a book whose free
 * sample is front matter.
 */
import type { Db } from 'mongodb';
import type { Page } from '@/lib/types';
import { resolveQuoteText, transcriptRunningText } from '@/lib/quote-text';
import { stripEditorialWrappers } from '@/lib/strip-editorial-wrappers';
import { readerPageListFilter, isReaderListedPage } from '@/lib/reader-pages';
import { openingRangeMaxPage } from '@/lib/free-preview';
import { englishFraction, isEnglishOriginalPage, ENGLISH_SOURCE_THRESHOLD } from '@/lib/english-page-language';
import { NEVER_TRANSLATED_PAGE_TYPES } from '@/lib/page-counts';
import { facingTranslationOf } from '@/lib/facing-translation';
import { isEnglishOriginalBook } from '@/lib/english-original-text';
import { scriptsOfLanguage } from '@/lib/stray-script';
import type { HighlightEvidence, ModelPickRef } from '@/lib/book-highlights';

/** One paragraph of a passage: the English, and the original paragraph it translates. */
export interface PassageParagraph {
  /** Verbatim from the page's translation, emphasis marks removed, lines joined. */
  en: string;
  /** Verbatim from the page's transcription, emphasis marks removed, lines joined. Null only in the
   *  English-only fallback (see the file comment): the page's paragraphs could not be paired. */
  original: string | null;
}

export interface BookPassage {
  paragraphs: PassageParagraph[];
  pageId: string;
  pageNumber: number;
  /** The page it came from, for the provenance line (isUnreviewedMachineTranslation, textProducedAt). */
  page: Pick<Page, 'ocr' | 'translation' | 'split_from'>;
  /** English-only fallback: the paragraph goes on past the passage (its leading whole sentences only). */
  truncated?: boolean;
  /** Why this page comes first: the evidence that readers look for it or that it is quoted (#1187). */
  evidence?: HighlightEvidence;
  /** Index of the English prose block the passage starts at (`pagePassage`'s startBlock, #1196). It counts
   *  every block `proseBlocks` keeps, short ones included, so it is a key into the page, not a paragraph number.
   *  A stored model pick names it. */
  block?: number;
  /** A model picked this passage from the book's candidates (#1196). Not evidence: no note is shown for it. */
  picked?: boolean;
}

/** A chapter as the book record stores it, for telling the author's text from someone else's front matter. */
export interface PassageChapter {
  title?: unknown;
  titleEn?: unknown;
  pageNumber?: unknown;
}

export interface OpeningPassageBook {
  id: string;
  pages_count?: number | null;
  pages_translated?: number | null;
  language?: unknown;
  needs_splitting?: boolean;
  split_completed?: boolean;
  members_only_until?: unknown;
  facing_translation?: unknown;
  /** `english_original`: the book is printed in English, so its passages are its own words (#103). */
  translation_state?: { english_original?: boolean | null } | null;
  /** Who else the record names, for front matter by someone other than the author (#1187). */
  title?: unknown;
  display_title?: unknown;
  author?: unknown;
  translator?: unknown;
  editor?: unknown;
  contributors?: unknown;
  original_language?: unknown;
}

/** A section title that is front matter, in the languages our books print it in (English title preferred). */
const FRONT_MATTER_TITLE_RE = /^\s*(?:the\s+|an?\s+)?(?:(?:translator|editor|publisher|printer|compiler)s?['’]?s?\b|pre-?face|prefatory|introduction|introductory|foreword|fore-word|advertisement|biographical|life\s+of\s+the\s+author|memoir|prolegomena|editorial|note\s+on\b|notes\s+on\s+the\b|(?:epistle\s+)?dedicat|pr(?:ae|æ|e)fatio|prefazione|pr[ée]face|avant-propos|vorrede|vorwort|einleitung|einf[üu]hrung|inleiding|voorrede|typographus|lectori\b|ad\s+lectorem)/i;
/** A section title that names someone other than the author ("Translator's Preface", "Introduction by …"). */
const NAMES_OTHER_RE = /translat|editor|publisher|printer|compiler|typograph|herausgeber|[üu]bersetzer|traduct/i;
/** "Introduction by Max Müller": a capitalised name after "by" (so not "by the Author"; no `i` flag). */
const BY_NAME_RE = /\bby\s+(?!(?:the|The|its|his|her)\b)\p{Lu}/u;
const namesOther = (title: string) => NAMES_OTHER_RE.test(title) || BY_NAME_RE.test(title);

const named = (v: unknown): boolean =>
  Array.isArray(v) ? v.some(named) : typeof v === 'string' ? v.trim() !== '' : !!v && typeof v === 'object' && Object.keys(v).length > 0;
/** The words of a name longer than two letters, accents folded ("Waite, Arthur Edward" ~ "A. E. Waite"). */
const nameWords = (v: string): Set<string> =>
  new Set(v.toLowerCase().normalize('NFKD').replace(/\p{M}/gu, '').split(/[^\p{L}]+/u).filter(w => w.length > 2));
/** A translator / editor / contributor field naming someone other than the author (Waite's record names Waite as editor). */
function namesSomeoneElse(v: unknown, author: string): boolean {
  if (Array.isArray(v)) return v.some(x => namesSomeoneElse(x, author));
  if (typeof v !== 'string') return named(v);
  if (!v.trim()) return false;
  const mine = nameWords(author);
  const theirs = [...nameWords(v)];
  return theirs.length === 0 || mine.size === 0 || !theirs.some(w => mine.has(w));
}

/**
 * Does the book record name someone besides the author, who may have written its front matter? A
 * translator, editor or contributor; an author field listing several people or marking a role
 * ("trans.", "ed."); or a title saying it is a translation, or a book printed in English whose stored
 * original language is another one.
 */
export function bookNamesOthers(book: OpeningPassageBook): boolean {
  const author = typeof book.author === 'string' ? book.author : '';
  if ([book.translator, book.editor, book.contributors].some(v => namesSomeoneElse(v, author))) return true;
  // Co-authors ("Binet and Féré", "Kingsford and Maitland") wrote their own preface: only a role marks
  // someone else (#1187: 3 of 5 wrong demotions in 30 by eye were co-authors or the author as editor).
  if (/\b(?:trans|tr|ed|eds|translator|translated|editor|edited|introd)\b\.?|\(.*(?:translat|editor|ed\.).*\)/i.test(author)) return true;
  const titles = [book.title, book.display_title].filter((t): t is string => typeof t === 'string').join(' ');
  if (/translat|\btrans\.|\bedited\b|\bwith (?:an )?introduction\b/i.test(titles)) return true;
  const orig = typeof book.original_language === 'string' ? book.original_language : '';
  return isEnglishOriginalBook(book) && !!orig && !/english/i.test(orig);
}

/**
 * Which pages are someone else's front matter (see the file comment): a predicate on a page number
 * and, when loaded, the page's stored type. Chapters run to the next chapter of any level (a stored
 * `endPage` may span a whole book: Pargiter's "Introduction" claims 10–778).
 */
export function frontMatterOf(book: OpeningPassageBook, chapters: readonly PassageChapter[] = []): (pageNumber: number, pageType?: unknown) => boolean {
  const others = bookNamesOthers(book);
  const starts = chapters
    .map(c => ({ n: c?.pageNumber, title: typeof c?.titleEn === 'string' && c.titleEn ? c.titleEn : c?.title }))
    .filter((c): c is { n: number; title: unknown } => typeof c.n === 'number' && Number.isInteger(c.n) && c.n >= 1)
    .sort((a, b) => a.n - b.n);
  const ranges: [number, number][] = [];
  for (let i = 0; i < starts.length; i++) {
    const title = typeof starts[i].title === 'string' ? (starts[i].title as string) : '';
    if (!FRONT_MATTER_TITLE_RE.test(title)) continue;
    // The author's own preface ("Advertisement by the Author", "To the Reader") keeps its place.
    if (/\bby\s+the\s+author\b/i.test(title) || (!others && !namesOther(title))) continue;
    const next = starts.find(c => c.n > starts[i].n);
    ranges.push([starts[i].n, next ? next.n - 1 : Infinity]);
  }
  return (n, pageType) => {
    if (others && (pageType === 'preface' || pageType === 'dedication')) return true;
    return ranges.some(([a, b]) => n >= a && n <= b);
  };
}

/**
 * Where the passages start looking: the first chapter that is not someone else's front matter, when it
 * lies inside the free sample. When the author's own text starts past the sample, the first chapter as
 * before (the front matter is then all a signed-out reader is given, and it may be quoted). Undefined
 * when the book has no chapters.
 */
export function authorTextChapterPage(book: OpeningPassageBook, chapters: readonly PassageChapter[] = []): number | undefined {
  const isFront = frontMatterOf(book, chapters);
  const pages = chapters
    .map(c => c?.pageNumber)
    .filter((n): n is number => typeof n === 'number' && Number.isInteger(n) && n >= 1)
    .sort((a, b) => a - b);
  const own = pages.find(n => !isFront(n));
  return own !== undefined && own <= openingRangeMaxPage(book.pages_count || 0) ? own : pages[0];
}

/** Pages a passage is never taken from: apparatus and front matter, where the first prose is not the work's. */
export const PASSAGE_SKIP_PAGE_TYPES: ReadonlySet<string> = new Set([
  ...NEVER_TRANSLATED_PAGE_TYPES,
  'cover', 'title-page', 'half-title', 'frontispiece', 'toc', 'table_of_contents', 'index', 'errata',
  'colophon', 'illustration', 'plate', 'map', 'diagram', 'table', 'advertisement', 'imprimatur', 'privilege',
  'archived-spread',
]);

/** Passages on one front page. */
export const MAX_PASSAGES = 3;
/** A paragraph shorter than this is a caption, a heading run on, or a fragment. */
export const PASSAGE_MIN_CHARS = 150;
export const PASSAGE_MIN_WORDS = 25;
/** A paragraph inside a run may be one short sentence; the run as a whole must reach the floor. */
const SHORT_MIN_CHARS = 20;
const SHORT_MIN_WORDS = 4;
/** Words of English one passage aims at, and never exceeds; a passage under the floor is not shown. */
export const PASSAGE_TARGET_WORDS = 80;
export const PASSAGE_MAX_WORDS = 200;
export const PASSAGE_FLOOR_WORDS = 50;
/** Two passages are from different places when this many pages lie between them. */
export const PASSAGE_MIN_GAP = 2;
/** The opening range: how far past the starting page the loader looks, and how many pages it loads. */
const SCAN_SPAN_PAGES = 40;
const SCAN_LIMIT = 8;
/** Pages loaded later in the sample (chapter openings and fixed points), at most. */
const LATER_LIMIT = 10;

export const OPENING_PASSAGE_PAGE_PROJECTION = {
  _id: 0, id: 1, book_id: 1, page_number: 1, page_type: 1, printed_page: 1, repeat_of: 1, split_from: 1,
  seo_indexable: 1, translation: 1, 'ocr.data': 1, 'ocr.unreadable': 1, 'ocr.model': 1, 'ocr.source': 1,
} as const;

/** The first page worth looking at: the first chapter when it is inside the free sample, else page 1. */
export function passageStartPage(pagesCount: number, firstChapterPage?: number | null): number {
  const max = openingRangeMaxPage(pagesCount);
  return typeof firstChapterPage === 'number' && firstChapterPage >= 1 && firstChapterPage <= max ? firstChapterPage : 1;
}

const TERM_TAG_RE = /<\/?term>/gi;
// Layout marks the translation carries: `->centred<-` lines.
const CENTRED_RE = /^\s*->[\s\S]*<-\s*$/;

/**
 * One paragraph, ready to show, or null when it is not running prose in English.
 * `short`: the paragraph belongs to a run whose words are judged together (pagePassage), so it may be
 * a single short sentence ("And why contrary?"); whether the run is English is then asked of the run.
 */
export function passageParagraph(raw: string, { short = false }: { short?: boolean } = {}): string | null {
  if (CENTRED_RE.test(raw)) return null;
  let p = raw.replace(TERM_TAG_RE, '');
  // Anything still marked up is apparatus, a table, a heading, a note the layer split left in place,
  // or a bracketed editorial remark: not the author's running words.
  // Square brackets are the translator's supplements and doubts: a passage that needs them is not
  // one to set in front of a first-time reader.
  if (/[<>|[\]]|^\s*(#|[-*+]\s|\d+[.)]\s|\(\d+\))/m.test(p)) return null;
  // Three or more lines in one paragraph is verse or a list; joined into one line it would read as prose.
  if (p.trim().split(/\n/).length >= 3) return null;
  // A footnote call ("errors. 1) But"), or an argument line ("The return. — First meeting. — ...").
  if (/\s\d+\)\s/.test(p) || (p.match(/[.!?]\s*—\s/g) || []).length >= 2) return null;
  if (/\.{4,}|(?:\. ){4,}|…{2,}/.test(p)) return null; // dot leaders: a contents line
  // Emphasis marks only; the words between them stay.
  p = p.replace(/\*{1,3}([^*\n]+)\*{1,3}/g, '$1').replace(/(^|[\s(“"'])_([^_\n]+)_(?=$|[\s).,;:!?”"'])/g, '$1$2');
  if (/[*_`\\]/.test(p)) return null;
  p = p.replace(/\s*\n\s*/g, ' ').replace(/[ \t]{2,}/g, ' ').trim();
  if (p.length < (short ? SHORT_MIN_CHARS : PASSAGE_MIN_CHARS)) return null;
  const words = p.toLowerCase().match(/[a-z']+/g) || [];
  if (words.length < (short ? SHORT_MIN_WORDS : PASSAGE_MIN_WORDS)) return null;
  // Mostly letters: a run of figures, sigla or untranslated script is not a readable passage.
  const letters = (p.match(/[A-Za-z]/g) || []).length;
  if (letters / p.length < 0.7) return null;
  // A dedication's address or a title set in capitals.
  if ((p.match(/[A-Z]/g) || []).length / letters > 0.12 || /&c\./.test(p)) return null;
  if (!short) {
    const frac = englishFraction(p, PASSAGE_MIN_WORDS);
    if (frac === null || frac < ENGLISH_SOURCE_THRESHOLD) return null;
    // A list of names or a litany repeats few words, or none: prose sits between.
    if (new Set(words).size / words.length < 0.3) return null;
  }
  // Must read as sentences: start with a capital or an opening quote, hold a full stop.
  // ("CHere begins": a pilcrow or initial read as a letter.)
  if (!/^[“"'‘(]?[A-Z]/.test(p) || /^[A-Z]{2}[a-z]/.test(p) || !/[.!?]/.test(p)) return null;
  return p;
}

/**
 * Cut at the last sentence end at or before `max`; the whole paragraph when it fits. #164's cut, kept
 * unchanged for the chapter pages (src/lib/chapter-pages.ts, #1096), which quote an excerpt of each
 * chapter with it; the front page's passages use `leadingSentences` below.
 */
export function cutAtSentence(p: string, max = 600): { text: string; truncated: boolean } | null {
  if (p.length <= max) {
    // A paragraph that stops mid-sentence continues on the next page: keep its complete sentences.
    if (/[.!?]["”'’)]?$/.test(p)) return { text: p, truncated: false };
  }
  const head = p.slice(0, max + 1);
  let cut = -1;
  const re = /[.!?]["”'’)]?(?=\s+["“'‘(]?[A-Z])/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(head))) {
    const end = m.index + m[0].length;
    // "St. Paul", "c. 1500", "i. e.": a full stop after a one- or two-letter word is not a sentence end.
    if (/(?:^|\s)[A-Za-z]{1,2}\.$/.test(head.slice(0, end)) || /\b(?:viz|etc|cf|vol|chap|cap|lib|fol|Mr|Dr|St|Mrs)\.$/i.test(head.slice(0, end))) continue;
    if (end <= max) cut = end;
  }
  if (cut < PASSAGE_MIN_CHARS) return null;
  return { text: p.slice(0, cut), truncated: true };
}

/**
 * A paragraph that ends a sentence: one that runs on to the next page does not. An ellipsis is the
 * translator's mark that the sentence runs on ("certain of the correctness of..."), not an end.
 */
const ENDS_SENTENCE_RE = /(?<![.…])[.!?]["”'’)]?$/;

/**
 * The paragraph's leading whole sentences: the shortest run of them reaching PASSAGE_TARGET_WORDS,
 * else the longest within PASSAGE_MAX_WORDS; null when no sentence end lies within
 * PASSAGE_FLOOR_WORDS..PASSAGE_MAX_WORDS. For the English-only fallback (a long paragraph, or one that
 * runs on to the next page): the cut falls only at a sentence end, never in a sentence. The sentence
 * test is #164's (cutAtSentence): a full stop after a one- or two-letter word or a common
 * abbreviation ("St.", "c.", "i. e.", "cf.") is not an end.
 */
export function leadingSentences(p: string): string | null {
  const re = /(?<![.…])[.!?]["”'’)]?(?=\s+["“'‘(]?[A-Z]|$)/g;
  let best: string | null = null;
  let m: RegExpExecArray | null;
  while ((m = re.exec(p))) {
    const head = p.slice(0, m.index + m[0].length);
    if (/(?:^|\s)[A-Za-z]{1,2}\.$/.test(head) || /\b(?:viz|etc|cf|vol|chap|cap|lib|fol|Mr|Dr|St|Mrs)\.$/i.test(head)) continue;
    const w = enWords(head);
    if (w > PASSAGE_MAX_WORDS) break;
    if (w >= PASSAGE_FLOOR_WORDS) best = head;
    if (w >= PASSAGE_TARGET_WORDS) break;
  }
  return best;
}

/** The original paragraph, ready to show (its line breaks kept), or null when it is not running text. Any script. */
export function originalParagraph(raw: string): string | null {
  if (CENTRED_RE.test(raw)) return null;
  let p = raw.replace(TERM_TAG_RE, '');
  // Mark-up left in place (a note, a table, a heading) is not the author's running words.
  if (/[<>|]|^\s*#/m.test(p)) return null;
  p = p.replace(/\*{1,3}([^*\n]+)\*{1,3}/g, '$1').replace(/(^|[\s(“"'«])_([^_\n]+)_(?=$|[\s).,;:!?”"'»])/g, '$1$2');
  if (/[*_`\\]/.test(p)) return null;
  // Lines stay as the transcription has them: a printed line that ends in a hyphen ("ζωγραφοῦ-" /
  // "σι") is shown as it stands on the leaf, neither joined into one word nor run together with a
  // space. The component keeps the breaks (white-space: pre-line).
  const lines = p.split('\n').map(line => line.replace(/[ \t]{2,}/g, ' ').trim()).filter(Boolean);
  // Han and kana are written without spaces: a line end there is the printer's column, not a word
  // break, and the lines are read as one run.
  const dense = (p.match(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/gu)?.length ?? 0) > (p.match(/\p{L}/gu)?.length ?? 0) / 2;
  p = lines.join(dense ? '' : '\n');
  const letters = p.match(/\p{L}/gu)?.length ?? 0;
  if (letters < 12 || letters / p.length < 0.5) return null;
  // The English starts a sentence, so the original must too: in a script with case, a paragraph that
  // opens on a small letter is the end of the one before, and the pairing is off.
  const first = p.match(/\p{L}/u)?.[0] ?? '';
  if (/\p{Ll}/u.test(first)) return null;
  return p;
}

/**
 * Is this original written in the script of the book's language? A page can carry two texts (the
 * 1551 Horapollo prints the Greek and a Latin version of it, and the English translates both), and
 * the section labels the original with the book's language. An original in another script would
 * then be labelled wrongly, so it is not used. A label naming several languages accepts the scripts
 * of each; a language the script table does not know (the Latin-alphabet ones) counts as Latin.
 */
export function inBookScript(text: string, language: unknown): boolean {
  const label = typeof language === 'string' ? language : '';
  const allowed = new Set<string>();
  for (const part of label.split(/[,;/]|\band\b/).map(x => x.trim()).filter(Boolean)) {
    const scripts = scriptsOfLanguage(part);
    if (scripts.size === 0) allowed.add('Latin');
    for (const sc of scripts) allowed.add(sc);
  }
  if (allowed.size === 0) allowed.add('Latin');
  const letters = text.match(/\p{L}/gu) ?? [];
  if (letters.length === 0) return false;
  const scriptRes = [...allowed].map(sc => new RegExp(`\\p{Script=${sc}}`, 'u'));
  const inScript = letters.filter(ch => scriptRes.some(re => re.test(ch))).length;
  return inScript / letters.length >= 0.5;
}

const IMAGE_DESC_RE = /<image-desc\b[^>]*>[\s\S]*?<\/image-desc>/gi;
/**
 * What is on a leaf beside its running words, or what a model wrote about it: a block of nothing but
 * these is not a paragraph of the text. The two sides carry them unevenly (a running head transcribed
 * and not translated, a model's note on a seal), so they are taken out before the paragraphs are
 * counted.
 */
const NOT_RUNNING_TEXT_RE = /<(header|sig|page-num|folio|catchword|margin|footnote|note|gloss|meta|vocab|summary|keywords)\b[^>]*>[\s\S]*?<\/\1>|<(?:column|page|leaf)-break\s*\/?>/gi;

interface ProseBlock {
  text: string;
  /** A heading or a centred line stands between this block and the one before it on the page (or the page top). */
  afterHeading: boolean;
}

/**
 * The page's prose paragraphs, in order, cleaned by `clean`: headings, centred lines, tables, picture
 * descriptions and blocks of page marks alone (a running head, a margin note) are not prose and are
 * left out on both sides alike, so that the k-th prose block of the translation and of the
 * transcription stand for the same paragraph of the leaf.
 */
function proseBlocks(stored: string, clean: (block: string) => string): ProseBlock[] {
  const out: ProseBlock[] = [];
  let heading = false;
  for (const block of stripEditorialWrappers(stored).split(/\n[ \t]*\n/)) {
    const raw = block.replace(IMAGE_DESC_RE, '').trim();
    if (/^#/.test(raw) || CENTRED_RE.test(raw)) { heading = true; continue; }
    if (!raw || /^\|/.test(raw)) continue;
    if (!/\p{L}/u.test(raw.replace(NOT_RUNNING_TEXT_RE, ''))) continue;
    const text = clean(raw).trim();
    // An editor's bracket alone ("[Blank]", "[Woodcut]") is not the leaf's words.
    if (!text || /^\[[^\]]*\]$/.test(text)) continue;
    out.push({ text, afterHeading: heading });
    heading = false;
  }
  return out;
}

const letterCount = (s: string) => s.match(/\p{L}/gu)?.length ?? 0;
/** Fewer letters than this (of English; scaled for a denser script) is a heading, a running head, a caption. */
const SHORT_BLOCK_LETTERS = 60;

/**
 * Which original block each English block translates: an array as long as `en`, holding the index of
 * its original block or null. Null for the page when the two texts do not line up.
 *
 * The translation keeps the leaf's paragraphs, but the two texts do not carry the same small pieces:
 * a running head is tagged in one and plain in the other, a heading is transcribed and not
 * translated. So the pairing is a monotone alignment in which only SHORT blocks may go unpaired; every
 * long block on either side must pair, and each pair must keep to the page's own proportion of
 * original to English (a language says the same thing in more or fewer letters, but evenly down a
 * page). Exported for the tests.
 */
export function pairBlocks(en: readonly string[], original: readonly string[]): (number | null)[] | null {
  const n = en.length;
  const m = original.length;
  if (n === 0 || m === 0) return null;
  const e = en.map(letterCount);
  const o = original.map(letterCount);
  const enTotal = e.reduce((a, b) => a + b, 0);
  const orTotal = o.reduce((a, b) => a + b, 0);
  if (enTotal === 0 || orTotal === 0) return null;
  const pageRatio = orTotal / enTotal;
  // Han, kana or hangul: about a third of the letters of English; an alphabet: about as many.
  if (pageRatio < 0.12 || pageRatio > 3) return null;
  const shortEn = (i: number) => e[i] < SHORT_BLOCK_LETTERS;
  const shortOr = (j: number) => o[j] < SHORT_BLOCK_LETTERS * Math.min(1, pageRatio);
  const matchCost = (i: number, j: number) => {
    if (e[i] === 0 || o[j] === 0) return Infinity;
    const rel = (o[j] / e[i]) / pageRatio;
    // Short blocks (a line or two) vary more; long ones must keep close to the page's proportion.
    const [lo, hi] = shortEn(i) || shortOr(j) ? [0.3, 3.3] : [0.55, 1.8];
    return rel < lo || rel > hi ? Infinity : Math.abs(Math.log(rel));
  };
  const SKIP = 1;
  // cost[i][j]: best alignment of en[0..i) with original[0..j).
  const cost = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(Infinity));
  const move = Array.from({ length: n + 1 }, () => new Array<0 | 1 | 2>(m + 1).fill(0));
  cost[0][0] = 0;
  for (let i = 0; i <= n; i++) {
    for (let j = 0; j <= m; j++) {
      const here = cost[i][j];
      if (here === Infinity) continue;
      if (i < n && j < m) {
        const c = here + matchCost(i, j);
        if (c < cost[i + 1][j + 1]) { cost[i + 1][j + 1] = c; move[i + 1][j + 1] = 0; }
      }
      if (i < n && shortEn(i) && here + SKIP < cost[i + 1][j]) { cost[i + 1][j] = here + SKIP; move[i + 1][j] = 1; }
      if (j < m && shortOr(j) && here + SKIP < cost[i][j + 1]) { cost[i][j + 1] = here + SKIP; move[i][j + 1] = 2; }
    }
  }
  if (cost[n][m] === Infinity) return null;
  const pairOf: (number | null)[] = new Array(n).fill(null);
  for (let i = n, j = m; i > 0 || j > 0;) {
    const mv = move[i][j];
    if (mv === 0) { pairOf[i - 1] = j - 1; i--; j--; } else if (mv === 1) i--; else j--;
  }
  return pairOf;
}

const enWords = (s: string) => s.match(/[A-Za-z']+/g)?.length ?? 0;

/** The page's English prose blocks, each read as the quote door reads a page: the model's notes and page marks out. */
function englishProse(page: Page, book: OpeningPassageBook): ProseBlock[] {
  const translation = page.translation?.data;
  if (!translation) return [];
  return proseBlocks(translation, (block) => {
    const q = resolveQuoteText({ ...page, translation: { ...page.translation, data: block } } as Page, book.id, 'en', { mark: false, book });
    return q && q.source === 'translation' ? q.text : '';
  });
}

/**
 * One block of an English leaf's transcription as running text. The transcription keeps the
 * printed line ends ("pos-\nsess"); a reader of the passage reads the paragraph, so a word broken
 * at a line end is joined and the other line ends become spaces. Emphasis asterisks and footnote
 * reference marks (the footnote itself is not shown) come out. Nothing else is changed: old
 * spellings, spacing before a semicolon, capitals stay as printed.
 */
export function ownEnglishParagraph(raw: string): string {
  return transcriptRunningText(raw)
    .replace(/&nbsp;/g, ' ')
    .replace(/\*\*([^*\n]+)\*\*/g, '$1')
    .replace(/\*([^*\n]+)\*/g, '$1')
    .replace(/(?<=\S)[*†‡]+/g, '')
    .replace(/(\p{Ll})-[ \t]*\n[ \t]*(?=\p{Ll})/gu, '$1')
    // A transcription that already ran the lines together keeps the break as "sup- pose".
    .replace(/(\p{Ll})- (?!(?:and|or|to|nor)\b)(?=\p{Ll})/gu, '$1')
    .replace(/[ \t]*\n[ \t]*/g, ' ')
    .replace(/ {2,}/g, ' ')
    .trim();
}

/** Short words a printed line may begin with. Any other one to three lowercase letters is a cut word. */
const SHORT_WORDS = new Set(('a i o an as at be by do go he if in is it me my no of on or so to up us we ye '
  + 'all and any are but can did for had has her him his how its may nor not now one our out own see she '
  + 'the too two was way who why yet you thy thee hee wee doe ere let saw say set sun use men man day').split(' '));

/**
 * Does this transcription read like a column cut by the scan's edge ("ed by so many Sci-", "nd by so
 * many Au-", "s thereof")? A translated book has a translator between the clipped leaf and the
 * reader; an English one does not, so its passage is the transcription as it stands and this is
 * asked of it (found on a real page: Agrippa, The vanity of arts and sciences, p. 17).
 */
export function looksClipped(ocr: string): boolean {
  const lines = transcriptRunningText(ocr).split('\n').map(l => l.trim()).filter(l => /\p{L}/u.test(l));
  let cut = 0;
  for (let i = 0; i < lines.length; i++) {
    if (i > 0 && /-$/.test(lines[i - 1])) continue; // the rest of a word broken at the line end
    const first = lines[i].match(/^[a-z]+/)?.[0];
    if (first && first.length <= 3 && !SHORT_WORDS.has(first)) cut++;
  }
  return cut >= 3 && cut / lines.length >= 0.1;
}

const DIGITIZER_NOTICE_RE = /\bJSTOR\b|This is a digital copy of a book|Digitized by (?:Google|the Internet Archive|Microsoft)/i;

/** An English book's own prose blocks: the transcription, read as the quote door serves a leaf's own words. */
function ownEnglishProse(page: Page, book: OpeningPassageBook): ProseBlock[] {
  const ocr = page.ocr?.data;
  // A digitizer's notice bound in as page 1 (JSTOR's Early Journal Content cover) is not the book's words.
  if (!ocr || looksClipped(ocr) || DIGITIZER_NOTICE_RE.test(ocr)) return [];
  const quotable = resolveQuoteText(page, book.id, 'en', { mark: false, book });
  if (!quotable || quotable.source !== 'ocr_original' || quotable.lang !== 'en') return [];
  return proseBlocks(ocr, ownEnglishParagraph);
}

/** The page's English, as this book's passages read it: its own words, or our translation. */
function pageEnglish(page: Page, book: OpeningPassageBook): ProseBlock[] {
  return isEnglishOriginalBook(book) ? ownEnglishProse(page, book) : englishProse(page, book);
}

/** Does this page's English end on a sentence end? False when it cannot be told (no English, no prose). */
export function pageEndsSentence(page: Page | undefined, book: OpeningPassageBook): boolean {
  if (!page) return false;
  const en = pageEnglish(page, book);
  const last = en[en.length - 1]?.text.trim();
  return !!last && ENDS_SENTENCE_RE.test(last);
}

/**
 * The passage this page gives, or null. The page must already be allowed (free, listed, not warned:
 * see `pickBookPassages`). The first run of whole paragraphs that are prose in both texts, from
 * PASSAGE_FLOOR_WORDS up to PASSAGE_MAX_WORDS of English, stopping once it reaches
 * PASSAGE_TARGET_WORDS.
 */
export function pagePassage(
  page: Page,
  book: OpeningPassageBook,
  opts: {
    previousEndsSentence?: boolean;
    /** The fallback: English paragraphs alone, no original, no pairing (see the file comment). */
    englishOnly?: boolean;
    /** Only the run that starts at this English prose block (one candidate, #1196). */
    startBlock?: number;
  } = {},
): BookPassage | null {
  return pageRuns(page, book, opts, true)[0] ?? null;
}

/**
 * Every passage this page gives, not only its first (#1196): runs that do not overlap, each starting
 * where the one before ended (or at the next block that can start one). The candidates a model picks
 * from; each is exactly what `pagePassage` returns with that `startBlock`.
 */
export function pageCandidatePassages(page: Page, book: OpeningPassageBook, { previousEndsSentence = false }: { previousEndsSentence?: boolean } = {}): BookPassage[] {
  return pageRuns(page, book, { previousEndsSentence }, false);
}

function pageRuns(
  page: Page,
  book: OpeningPassageBook,
  { previousEndsSentence = false, englishOnly = false, startBlock }: { previousEndsSentence?: boolean; englishOnly?: boolean; startBlock?: number },
  firstOnly: boolean,
): BookPassage[] {
  const none: BookPassage[] = [];
  // A book printed in English: the passage is the leaf's own words, so there is no original to set
  // under it and nothing to pair (#103: 5,256 English books showed no passage at all).
  const own = isEnglishOriginalBook(book);
  const ocr = page.ocr?.data;
  let en: ProseBlock[];
  if (own) {
    en = ownEnglishProse(page, book);
  } else {
    const quotable = resolveQuoteText(page, book.id, 'en', { mark: false, book });
    if (!quotable || quotable.source !== 'translation' || quotable.lang !== 'en') return none;
    if (!page.translation?.data || (!ocr && !englishOnly)) return none;
    en = englishProse(page, book);
  }
  if (en.length === 0) return none;
  const unpaired = englishOnly || own;
  const original = unpaired ? [] : proseBlocks(ocr!, transcriptRunningText);
  const pairOf = unpaired ? en.map(() => null) : pairBlocks(en.map(b => b.text), original.map(b => b.text));
  if (!pairOf) return none;

  // The page's first paragraph may be the end of a sentence begun on the page before. A translator
  // often starts it with a capital all the same, and a script without case cannot show it, so it is
  // used only when a heading stands above it or the page before is known to end a sentence.
  const firstUsable = en[0]?.afterHeading || previousEndsSentence;
  const from = firstUsable ? 0 : 1;
  if (startBlock !== undefined && (!Number.isInteger(startBlock) || startBlock < from || startBlock >= en.length)) return none;
  const out: BookPassage[] = [];
  for (let i = startBlock ?? from; i < en.length; i++) {
    const run: PassageParagraph[] = [];
    let words = 0;
    let truncated = false;
    for (let j = i; j < en.length && words < PASSAGE_TARGET_WORDS; j++) {
      const k = pairOf[j];
      let e = passageParagraph(en[j].text, { short: true });
      // English only: a long or run-on paragraph may give its leading whole sentences, and ends the run.
      if (englishOnly && e && run.length === 0 && (!ENDS_SENTENCE_RE.test(e) || enWords(e) > PASSAGE_MAX_WORDS)) {
        e = leadingSentences(e);
        truncated = !!e;
        if (e) { run.push({ en: e, original: null }); words += enWords(e); }
        break;
      }
      if (!e || !ENDS_SENTENCE_RE.test(e)) break;
      let o: string | null = null;
      if (!unpaired) {
        // Consecutive on both sides: a run never steps over an original block left unpaired.
        if (k === null || (run.length > 0 && k !== (pairOf[j - 1] ?? -2) + 1)) break;
        o = originalParagraph(original[k].text);
        if (!o || !inBookScript(o, book.language)) break;
      }
      const w = enWords(e);
      if (words + w > PASSAGE_MAX_WORDS) break;
      run.push({ en: e, original: o });
      words += w;
    }
    // The checks a short paragraph was spared are asked of the run: English, and prose, not a list.
    const joined = run.map(r => r.en).join(' ');
    const all = joined.toLowerCase().match(/[a-z']+/g) || [];
    const frac = englishFraction(joined, PASSAGE_MIN_WORDS);
    if (words >= PASSAGE_FLOOR_WORDS && frac !== null && frac >= ENGLISH_SOURCE_THRESHOLD && new Set(all).size / all.length >= 0.3) {
      out.push({
        paragraphs: run,
        pageId: page.id,
        pageNumber: page.page_number,
        block: i,
        // An English book's passage is not our translation, so it carries no translation provenance line.
        page: own ? { ocr: page.ocr, split_from: page.split_from } : { ocr: page.ocr, translation: page.translation, split_from: page.split_from },
        ...(truncated ? { truncated: true } : {}),
      });
      if (firstOnly) return out;
      // The next candidate starts after this run: candidates never share a paragraph.
      i += run.length - 1;
    }
    if (startBlock !== undefined) return out;
  }
  return out;
}

/** FNV-1a of a passage's English: pins the exact text a model or a judge read (#1196). Pure, no node:crypto. */
export function passageTextHash(p: Pick<BookPassage, 'paragraphs'>): string {
  let h = 0x811c9dc5;
  const s = p.paragraphs.map(x => x.en).join('\n');
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return h.toString(16).padStart(8, '0');
}

/** Why a book gives no passage, before any page is read; null when it may. */
export function bookPassageExclusion(book: OpeningPassageBook, now: Date = new Date()): string | null {
  if (!book.pages_count || book.pages_count <= 0) return 'no-pages';
  if (!isEnglishOriginalBook(book) && !(book.pages_translated && book.pages_translated > 0)) return 'no-translation';
  if (book.needs_splitting === true && book.split_completed !== true) return 'unsplit-spreads';
  if (facingTranslationOf(book)) return 'facing-edition';
  if (book.members_only_until) {
    const until = new Date(book.members_only_until as string);
    if (!Number.isFinite(until.getTime()) || until > now) return 'members-early-access';
  }
  return null;
}

/** May this page be quoted at all? Read on what the page record says, never on what was loaded. */
function pageAllowed(
  page: Page, book: OpeningPassageBook, warnedPages?: Readonly<Record<number, unknown>>, evidenced = false,
): boolean {
  if (!page?.id || typeof page.page_number !== 'number' || page.page_number < 1) return false;
  if (!isReaderListedPage(page)) return false;
  // The opening-range rule by page NUMBER: positional passages keep to the first 20% (openingRangeMaxPage).
  // An evidenced page past the range that is already free to every reader (`seo_indexable`, the same
  // test the reader's gate applies) may be quoted: its link opens without a sign-in. Nothing here
  // makes a page free (#1187).
  const free = page.page_number <= openingRangeMaxPage(book.pages_count || 0)
    || (evidenced && page.seo_indexable === true);
  if (!free) return false;
  if (page.page_type && PASSAGE_SKIP_PAGE_TYPES.has(page.page_type)) return false;
  if (page.ocr?.unreadable) return false;
  if (warnedPages && warnedPages[page.page_number]) return false;
  // A leaf already printed in English (an editor's preface in a Welsh or Pali edition): its stored
  // "translation" is a model's rewording of English, not a translation (#7100).
  // On a book printed in English that leaf is the point: its transcription is quoted (pagePassage).
  if (!isEnglishOriginalBook(book) && isEnglishOriginalPage(page.ocr?.data)) return false;
  return true;
}

/** `count` items spread evenly through a list, the first and the last among them. */
function spread<T>(list: readonly T[], count: number): T[] {
  if (list.length <= count) return [...list];
  if (count <= 0) return [];
  if (count === 1) return [list[0]];
  const picked = new Set<number>();
  for (let i = 0; i < count; i++) picked.add(Math.round((i * (list.length - 1)) / (count - 1)));
  return [...picked].sort((a, b) => a - b).map(i => list[i]);
}

/**
 * The passages for this book from the pages given, in page order. Pure: the same pages give the same
 * passages. The first is the opening: the first page from the start of the text that gives one. The
 * others come from later in the free sample, chapter openings first, spread out and at least
 * PASSAGE_MIN_GAP pages apart. Every rule in the file comment is enforced here, on the read side,
 * so a page loaded that should not have been still cannot be quoted.
 * `warnedPages`: page numbers a stored check has a current warning on (getQualityWarnings().pages).
 * `bookWarned`: the book as a whole carries such a warning; then there are no passages.
 * `chapterPages`: page numbers where the book record says a chapter starts.
 */
export function pickBookPassages(
  pages: readonly Page[],
  book: OpeningPassageBook,
  { bookWarned, warnedPages, chapterPages, chapters, highlights, picks, max = MAX_PASSAGES }: {
    /** A stored check found serious errors in this book (getQualityWarnings().book): nothing is quoted. */
    bookWarned?: boolean;
    warnedPages?: Readonly<Record<number, unknown>>;
    chapterPages?: readonly number[];
    /** The book's chapters with their titles: someone else's front matter goes last (#1187). */
    chapters?: readonly PassageChapter[];
    /** Evidenced pages, strongest first (rankHighlights): tried before any positional page (#1187). */
    highlights?: readonly { pageNumber: number; evidence: HighlightEvidence }[];
    /** A model's picks from the book's candidates, best first (rankModelPicks, #1196): after the evidenced
     *  passages, before position. Inside the free sample only, never someone else's front matter, and only
     *  while the passage at the stored block still has the text the pick was made on. */
    picks?: readonly ModelPickRef[];
    max?: number;
  } = {},
): BookPassage[] {
  if (bookWarned || bookPassageExclusion(book) || max <= 0) return [];
  const byNumber = new Map<number, Page>();
  // Every loaded page, allowed or not, can say whether the page after it starts a new sentence.
  const loaded = new Map<number, Page>();
  for (const p of pages) if (typeof p?.page_number === 'number' && !loaded.has(p.page_number)) loaded.set(p.page_number, p);
  const evidencedNumbers = new Set((highlights ?? []).map(h => h.pageNumber));
  for (const p of pages) {
    if (pageAllowed(p, book, warnedPages, evidencedNumbers.has(p.page_number)) && !byNumber.has(p.page_number)) byNumber.set(p.page_number, p);
  }
  // Positional passages come from the free sample only; an evidenced page past it is tried as evidence.
  const sampleMax = openingRangeMaxPage(book.pages_count || 0);
  const ordered = [...byNumber.values()].filter(p => p.page_number <= sampleMax).sort((a, b) => a.page_number - b.page_number);
  const found = new Map<number, BookPassage | null>();
  const passageAt = (p: Page) => {
    if (!found.has(p.page_number)) {
      const previousEndsSentence = pageEndsSentence(loaded.get(p.page_number - 1), book);
      found.set(p.page_number, pagePassage(p, book, { previousEndsSentence }));
    }
    return found.get(p.page_number) ?? null;
  };

  // Someone else's preface or introduction goes after the author's own pages (see the file comment).
  const isFront = frontMatterOf(book, chapters ?? []);
  const front = (p: Page) => isFront(p.page_number, p.page_type);
  const authorFirst = [...ordered.filter(p => !front(p)), ...ordered.filter(front)];

  // Evidenced pages first, strongest evidence first, each under every rule above (#1187).
  const evidenced: BookPassage[] = [];
  const farFrom = (list: BookPassage[], n: number) => list.every(c => Math.abs(c.pageNumber - n) > PASSAGE_MIN_GAP);
  for (const h of highlights ?? []) {
    if (evidenced.length >= max) break;
    const p = byNumber.get(h.pageNumber);
    // Someone else's front matter stays last even when readers land on it.
    const found = p && !front(p) && farFrom(evidenced, p.page_number) ? passageAt(p) : null;
    if (found) evidenced.push({ ...found, evidence: h.evidence });
  }

  // A model's picks next (#1196). Not evidence: `evidenced` passages stay first and keep their notes.
  const picked: BookPassage[] = [];
  for (const k of picks ?? []) {
    if (evidenced.length + picked.length >= max) break;
    const p = byNumber.get(k.pageNumber);
    // byNumber may hold an evidenced page past the sample (seo_indexable); a pick never opens one.
    if (!p || p.page_number > sampleMax || front(p) || !farFrom([...evidenced, ...picked], p.page_number)) continue;
    const at = pagePassage(p, book, { previousEndsSentence: pageEndsSentence(loaded.get(p.page_number - 1), book), startBlock: k.block });
    if (at && passageTextHash(at) === k.hash) picked.push({ ...at, picked: true });
  }

  let opening: BookPassage | null = null;
  for (const p of authorFirst) if ((opening = passageAt(p))) break;
  if (!opening && evidenced.length === 0 && picked.length === 0) {
    // No page pairs: the one English-only passage readers were given before (#164), same rules else.
    // An evidenced page is tried first here too.
    const evidencePages = (highlights ?? []).map(h => byNumber.get(h.pageNumber)).filter((p): p is Page => !!p);
    for (const p of [...evidencePages, ...authorFirst]) {
      const only = pagePassage(p, book, { previousEndsSentence: pageEndsSentence(loaded.get(p.page_number - 1), book), englishOnly: true });
      if (only) {
        const h = (highlights ?? []).find(x => x.pageNumber === p.page_number);
        return [h ? { ...only, evidence: h.evidence } : only];
      }
    }
    return [];
  }
  const chosen: BookPassage[] = [...evidenced, ...picked];
  const ranked = chosen.length;
  if (opening && chosen.length < max && farFrom(chosen, opening.pageNumber)) chosen.push(opening);
  const farEnough = (n: number) => farFrom(chosen, n);
  const after = opening ? opening.pageNumber + PASSAGE_MIN_GAP : 0;
  const later = authorFirst.filter(p => p.page_number > after && !front(p));
  const chapterSet = new Set(chapterPages ?? []);
  // Spread through what is there: the pool's first and last, then the rest in order as gaps allow.
  const fill = (pool: Page[]) => {
    for (const p of [...spread(pool, max - chosen.length), ...pool]) {
      if (chosen.length >= max) return;
      if (farEnough(p.page_number)) chosen.push(passageAt(p)!);
    }
  };
  // Chapter openings first, then any later page; someone else's front matter only if nothing else.
  fill(later.filter(p => chapterSet.has(p.page_number) && passageAt(p)));
  fill(later.filter(p => passageAt(p)));
  fill(authorFirst.filter(p => front(p) && passageAt(p)));
  // Evidenced passages first, in the order of their evidence, then the model's picks in their order;
  // the positional ones after, in page order,
  // someone else's front matter after the author's own whatever its page (it is a fallback, not an opening).
  const frontLast = (b: BookPassage) => (isFront(b.pageNumber, byNumber.get(b.pageNumber)?.page_type) ? 1 : 0);
  return [
    ...chosen.slice(0, ranked),
    ...chosen.slice(ranked).sort((a, b) => frontLast(a) - frontLast(b) || a.pageNumber - b.pageNumber),
  ];
}

/**
 * Every passage of the free sample a model may pick from (#1196): each page allowed under the rules
 * above, someone else's front matter left out (a pick is meant to be the author's voice), every run of
 * whole paragraphs the page gives (`pageCandidatePassages`), in page order. `pages` must hold the whole
 * sample, so each page's predecessor is there to say whether it ends a sentence. The picker's own
 * rules, not a second set: whatever is listed here, `pickBookPassages` shows from a stored pick.
 */
export function bookCandidatePassages(
  pages: readonly Page[],
  book: OpeningPassageBook,
  { bookWarned, warnedPages, chapters }: {
    bookWarned?: boolean;
    warnedPages?: Readonly<Record<number, unknown>>;
    chapters?: readonly PassageChapter[];
  } = {},
): BookPassage[] {
  if (bookWarned || bookPassageExclusion(book)) return [];
  const loaded = new Map<number, Page>();
  for (const p of pages) if (typeof p?.page_number === 'number' && !loaded.has(p.page_number)) loaded.set(p.page_number, p);
  const isFront = frontMatterOf(book, chapters ?? []);
  const sampleMax = openingRangeMaxPage(book.pages_count || 0);
  const out: BookPassage[] = [];
  for (const p of [...loaded.values()].sort((a, b) => a.page_number - b.page_number)) {
    if (p.page_number > sampleMax || !pageAllowed(p, book, warnedPages) || isFront(p.page_number, p.page_type)) continue;
    out.push(...pageCandidatePassages(p, book, { previousEndsSentence: pageEndsSentence(loaded.get(p.page_number - 1), book) }));
  }
  return out;
}

/**
 * Page numbers later in the free sample worth loading for the second and third passages: chapter
 * openings past the opening range, spread out, and fixed points at about a third, a half and two
 * thirds of the sample, each with the page after it. At most LATER_LIMIT; all inside the sample.
 */
export function laterCandidateNumbers(pagesCount: number, start: number, chapterPages: readonly number[] = []): number[] {
  const max = openingRangeMaxPage(pagesCount);
  const after = start + SCAN_LIMIT;
  if (max <= after) return [];
  const chapters = [...new Set(chapterPages)]
    .filter(n => Number.isInteger(n) && n > after && n <= max)
    .sort((a, b) => a - b);
  const fixed = [0.35, 0.5, 0.7]
    .map(f => Math.round(max * f))
    .flatMap(n => [n, n + 1])
    .filter(n => n > after && n <= max);
  const out = new Set<number>(spread(chapters, 4));
  for (const n of fixed) { if (out.size >= LATER_LIMIT) break; out.add(n); }
  return [...out].sort((a, b) => a - b).slice(0, LATER_LIMIT);
}

/**
 * The page filter for a leaf the card can quote: an English book is quoted from its transcription,
 * a translated one from its translation. A presence check only; the words are read elsewhere.
 */
export function quotableTextFilter(book: Parameters<typeof isEnglishOriginalBook>[0]): Record<string, unknown> {
  return isEnglishOriginalBook(book)
    ? { 'ocr.data': { $exists: true, $ne: '' } }
    : { 'translation.data': { $exists: true, $ne: '' } };
}

/**
 * The candidate pages for `pickBookPassages`: up to SCAN_LIMIT translated pages from the start of the
 * work, and up to LATER_LIMIT named pages later in the free sample. Two indexed reads on
 * {book_id, page_number} and one book lookup by `id` for the hold marker (the book page's own
 * projection leaves `pipeline_auto` out), all at once. Returns [] for a held, excluded or
 * untranslated book. Throws on a failed read: the caller decides what a failure shows.
 */
export async function loadOpeningPassageCandidates(
  db: Db,
  book: OpeningPassageBook,
  chapterPages: readonly number[] = [],
  { startChapterPage, highlightPages = [], pickPages = [] }: {
    /** Where the author's own text starts (authorTextChapterPage); the first chapter when not given. */
    startChapterPage?: number;
    /** Evidenced pages (#1187), at most MAX_PASSAGES + 2; past the free sample only an indexable one is quoted. */
    highlightPages?: readonly number[];
    /** Pages of a model's picks (#1196), at most MAX_PASSAGES, each loaded with the page before it (does it end a sentence?). */
    pickPages?: readonly number[];
  } = {},
): Promise<Page[]> {
  if (bookPassageExclusion(book)) return [];
  const pagesCount = book.pages_count || 0;
  const start = passageStartPage(pagesCount, startChapterPage ?? chapterPages[0]);
  const end = Math.min(openingRangeMaxPage(pagesCount), start + SCAN_SPAN_PAGES);
  // When the start moved past someone else's front matter, its first pages are still loaded: they are
  // quoted last, when the author's own pages in the sample give nothing.
  const firstChapter = passageStartPage(pagesCount, chapterPages[0]);
  const frontFallback = firstChapter < start
    ? [...new Set(chapterPages.filter(n => n >= firstChapter && n < start))].sort((a, b) => a - b).slice(0, 2).flatMap(n => [n, n + 1])
      .filter(n => n < start)
    : [];
  const later = [...new Set([
    ...frontFallback,
    ...laterCandidateNumbers(pagesCount, start, chapterPages),
    ...highlightPages.filter(n => Number.isInteger(n) && n >= 1 && n <= pagesCount).slice(0, MAX_PASSAGES + 2),
    ...pickPages.filter(n => Number.isInteger(n) && n >= 1 && n <= openingRangeMaxPage(pagesCount)).slice(0, MAX_PASSAGES).flatMap(n => [n - 1, n]),
  ])].filter(n => n >= 1);
  const translated = quotableTextFilter(book);
  const [held, opening, rest] = await Promise.all([
    db.collection('books').findOne(
      { id: book.id, 'pipeline_auto.hold': { $exists: true } },
      { projection: { _id: 1 }, maxTimeMS: 3000 },
    ),
    db.collection('pages')
      .find(
        { ...readerPageListFilter(book.id), page_number: { $gte: start, $lte: end }, ...translated },
        { projection: OPENING_PASSAGE_PAGE_PROJECTION },
      )
      .sort({ page_number: 1 })
      .limit(SCAN_LIMIT)
      .maxTimeMS(3000)
      .toArray(),
    later.length
      ? db.collection('pages')
        .find(
          { ...readerPageListFilter(book.id), page_number: { $in: later }, ...translated },
          { projection: OPENING_PASSAGE_PAGE_PROJECTION },
        )
        .maxTimeMS(3000)
        .toArray()
      : Promise.resolve([]),
  ]);
  if (held) return [];
  return [...opening, ...rest] as unknown as Page[];
}
