/**
 * Known-item lookup: "I want THIS work — which of your books is it, and where does it start?" (#2382)
 *
 * PRIOR ART: src/lib/holdings-check.ts `checkHoldings()` — answers "is this EDITION held?" before an
 * import. It matches an edition key and near titles, so "De ira — Seneca" returned a Goltzius print
 * called "Ira" and missed the five Seneca volumes that print the dialogue, because none is titled
 * "De ira". src/lib/search/canon-texts.ts — finds a text inside a volume by its catalogue chapter,
 * for the Derge Tengyur only. src/lib/locus.ts — Bekker, Stephanus and Talmud references only.
 * src/lib/canon-works.ts — about 40 hand-listed ancient works. /api/search — ranks by topic: it has
 * no notion of "the same work", so a later book quoting a passage outranks the work itself.
 * scripts/articles/find-our-page.mjs — goes from a quotation's words to a page, across every book.
 *
 * WHO USES IT. A writer or research agent who knows the author and the work (and perhaps a locator
 * such as "De ira II.21", or a line of it) and needs our page. The first Household Book quoted 229
 * passages from outside sites; 159 were from works we hold. The writers searched us, got another
 * book or nothing, and concluded we did not hold the work.
 *
 * WHAT COUNTS AS THE WORK. A book whose catalogued author is the author asked for (thesaurus id, or
 * the name), and either (a) whose title carries every content word of the work's title, in any of
 * the titles the caller gave; (b) which shares a `work_id` with such a book; or (c) one of whose
 * chapter headings carries the work's title (a collected volume: Seneca's Opera for "De ira"). A
 * book that only NAMES the author and the work in its title, under another catalogued author, is
 * listed when it reads as an edition (a translator catalogued as author) and set aside as `related`
 * when it reads as a commentary or study. Nothing else is returned: a near title is not a copy.
 *
 * READ-ONLY, and bounded: every query is scoped by the catalogue search index (a top-k) or by one
 * author's shelf (`author_id`, indexed), never by the corpus (request-path-queries.md).
 */

import { getTranslationText, TRANSLATION_TEXT_PROJECTION } from './translation-text';
import type { Db, Document } from 'mongodb';
import { BOOK_SEARCH_INDEX, buildPageSearchStage } from './atlas-search';
import { DENSE_SCRIPT } from './edition-key';
import { sameAuthorAnyScript } from './holdings-check';
import { foldSimplifiedHan } from './search/han-fold';
import { isArtworkRecord } from './artwork-record';
import { isReaderListedPage } from './reader-pages';
import { parseLocusQuery } from './locus';

const SITE = 'https://sourcelibrary.org';

// ── Pure matching ───────────────────────────────────────────────────

/** Lower case, no accents, and the spellings an old printer varies made one (ſ, æ, u/v, i/j). */
export function foldText(s: string | null | undefined): string {
  return foldSimplifiedHan(String(s ?? ''))
    .normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase()
    .replace(/ſ/g, 's').replace(/ß/g, 'ss').replace(/æ/g, 'ae').replace(/œ/g, 'oe')
    .replace(/v/g, 'u').replace(/j/g, 'i');
}

/** Words that carry no identity in a title, in the languages the catalogue is written in. Folded forms. */
const TITLE_STOP = new Set([
  'the', 'a', 'an', 'of', 'on', 'in', 'to', 'and', 'or', 'for', 'by', 'with', 'from', 'his', 'her', 'its',
  'de', 'la', 'le', 'les', 'du', 'des', 'et', 'ou', 'un', 'une', 'en', 'sur', 'l', 'd',
  'der', 'die', 'das', 'den', 'dem', 'des', 'und', 'oder', 'uon', 'uom', 'ein', 'eine', 'uber', 'ueber',
  'il', 'lo', 'gli', 'i', 'e', 'ed', 'del', 'della', 'dei', 'di', 'da',
  'el', 'los', 'las', 'y',
  'ad', 'ac', 'atque', 'siue', 'seu', 'uel', 'in', 'ex', 'cum',
  'uan', 'het', 'een',
]);

/** Title words that describe the edition, not the work: they never make a title "about more than the work". */
const EDITION_WORDS = new Set([
  'uol', 'uolume', 'uolumes', 'tome', 'tomus', 'band', 'bd', 'part', 'pars', 'teil', 'book', 'books', 'liber', 'libri',
  'edition', 'ed', 'translated', 'translation', 'tr', 'trans', 'english', 'latin', 'greek', 'french', 'german',
  'ms', 'manuscript', 'text', 'new', 'complete', 'works', 'opera', 'omnia', 'loeb', 'press', 'aldine',
]);

const isRomanOrNumber = (t: string) => /^(\d+|[iuxlcdm]+)$/.test(t) && t.length <= 6;

function rawTokens(s: string | null | undefined): string[] {
  return foldText(s).split(/[^\p{L}\p{N}]+/u).filter(Boolean);
}

/** The content words of a work's title. A title made only of stop words keeps them all. */
export function workTokens(title: string): string[] {
  const all = rawTokens(title);
  const content = all.filter((t) => !TITLE_STOP.has(t));
  return [...new Set(content.length > 0 ? content : all)];
}

/**
 * Two words are one word in two languages or two cases: equal, or (five letters and up) the same
 * but for the ending — politica/politics, ethica/ethics, decretales/decretals. Short words must be
 * equal ("ira" is not "iran"), and a longer derivative is another word: Erasmus's "De pueris" is
 * not his "De civilitate morum puerilium".
 */
export function sameWord(a: string, b: string): boolean {
  if (a === b) return true;
  const min = Math.min(a.length, b.length);
  // Six letters at least: at five, anger/angel and plant/plane are one letter apart and different words.
  if (min < 6 || DENSE_SCRIPT.test(a) || DENSE_SCRIPT.test(b)) return false;
  let p = 0;
  while (p < min && a[p] === b[p]) p++;
  return p >= min - 1 && Math.abs(a.length - b.length) <= 2;
}

/** Han and kana only, folded: what a dense-script title is compared on. */
const denseCore = (s: string) => [...foldText(s)].filter((ch) => DENSE_SCRIPT.test(ch) && /\p{L}/u.test(ch)).join('');

function longestCommonRun(a: string, b: string): number {
  const A = [...a], B = [...b];
  let best = 0;
  let prev = new Array(B.length + 1).fill(0);
  for (let i = 1; i <= A.length; i++) {
    const cur = new Array(B.length + 1).fill(0);
    for (let j = 1; j <= B.length; j++) {
      if (A[i - 1] === B[j - 1]) { cur[j] = prev[j - 1] + 1; if (cur[j] > best) best = cur[j]; }
    }
    prev = cur;
  }
  return best;
}

/**
 * Does `held` (a book title or a chapter heading) carry the work's title? 1 = every content word.
 * A title in an unspaced script is one run: it must be printed whole, except that a run of four or
 * more characters may differ in one (顏氏家訓 is catalogued 顔氏家訓; the books disagree on the form).
 */
export function titleCarries(work: string, held: string | null | undefined): number {
  if (!held) return 0;
  if (DENSE_SCRIPT.test(work)) {
    const w = denseCore(work), h = denseCore(held);
    if (!w || !h) return 0;
    if (h.includes(w)) return 1;
    const n = [...w].length;
    return n >= 4 && longestCommonRun(w, h) >= n - 1 ? 0.9 : 0;
  }
  const want = workTokens(work);
  if (want.length === 0) return 0;
  const have = rawTokens(held);
  let hits = 0;
  for (const t of want) if (have.some((h) => sameWord(t, h))) hits++;
  return hits / want.length;
}

/**
 * Does some part of the held title OPEN with the work's title? "Psalms of the Early Buddhists, II:
 * Psalms of the Sisters" opens a part with it; "The Iroquois Book of Rites" and "Essential Meaning of
 * the Book of Rites" do not. The test for a work asked for without an author, where nothing else
 * separates the work from a book that merely uses its words.
 */
export function titleOpensWith(work: string, held: string | null | undefined): boolean {
  if (!held) return false;
  if (DENSE_SCRIPT.test(work)) return denseTitleRole(work, held) !== null;
  const want = workTokens(work);
  if (want.length === 0) return false;
  return String(held).split(/[:;,()\[\]—–\/]+/u).some((seg) => {
    const lead = rawTokens(seg).filter((t) => !TITLE_STOP.has(t)).slice(0, want.length);
    return lead.length === want.length && want.every((w) => lead.some((l) => sameWord(w, l)));
  });
}

/** What follows a classic's title when the book prints the classic with a commentary around it. */
const HAN_COMMENTARY = /^(注疏|註疏|注|註|疏|集注|集註|集解|集說|集傳|正義|章句|大全|直解|句解|纂言|義疏|注解|註解)$/u;
const HAN_VOLUME = /[卷巻第上中下之一二三四五六七八九十百首末~〜～\d]+$/u;

/**
 * A title in an unspaced script, against a work asked for by title alone. 'work': a part of the
 * title is the work's title and nothing more (孝經, 孝經·卷一). 'with_commentary': it is followed by
 * a commentary word (孝經注疏). null: anything else, including a title that only begins with the
 * work's (左傳杜解補正 corrects a commentary on the Zuozhuan; 左傳事緯 rearranges it).
 */
export function denseTitleRole(work: string, held: string | null | undefined): 'work' | 'with_commentary' | null {
  const w = denseCore(work);
  if (!w || !held) return null;
  const n = [...w].length;
  let role: 'work' | 'with_commentary' | null = null;
  for (const seg of String(held).split(/[\s:;,()\[\]（）·•—–\/]+/u).map(denseCore).filter(Boolean)) {
    const head = [...seg].slice(0, n).join('');
    if (head !== w && !(n >= 4 && longestCommonRun(w, head) >= n - 1)) continue;
    const rest = [...seg].slice(n).join('').replace(HAN_VOLUME, '');
    if (rest === '') return 'work';
    if (HAN_COMMENTARY.test(rest)) role = 'with_commentary';
  }
  return role;
}

const NON_LATIN_LETTER = /(?=\p{L})\P{Script=Latin}/u;

const NAME_PARTICLES = new Set([
  'de', 'del', 'della', 'di', 'da', 'du', 'des', 'uon', 'uan', 'der', 'den', 'of', 'the', 'st', 'saint', 'san', 'sir',
  'le', 'la', 'al', 'ibn', 'bin', 'ben', 'pseudo', 'ps', 'tr', 'trans', 'ed', 'and', 'et',
]);

/** The words of a name that identify the person: no particles, no regnal numbers. */
export function nameWords(name: string | null | undefined): string[] {
  return rawTokens(name).filter((t) => t.length >= 2 && !NAME_PARTICLES.has(t) && !isRomanOrNumber(t));
}

/** Every identifying word of the name asked for is in `held` (an author field, or a title). */
export function namesAuthor(asked: string, held: string | null | undefined): boolean {
  if (!asked || !held) return false;
  const want = nameWords(asked);
  if (want.length > 0) {
    const have = rawTokens(held);
    if (want.every((w) => have.some((h) => sameWord(w, h)))) return true;
  }
  // The shared any-script rule compares Latin SURNAMES, which makes Musonius Rufus and Curtius Rufus
  // one man; it is used only for a name written in another script (顏之推 against 顏之推 撰).
  return NON_LATIN_LETTER.test(asked) && sameAuthorAnyScript(asked, held);
}

const COMMENTARY = /\b(comment\w*|kommentar\w*|scholia\w*|expositio\w*|explanatio\w*|explanations?|paraphras\w*|annotation\w*|lectures?|notes?|index|lexicon|concordan\w*|epitome|stud(y|ies)|introduction|life|uita|dissertatio\w*|disputatio\w*|exercitatio\w*|exercise|quaestiones|questions|compendium|meaning|elaborations?|essay on|ex \w+)\b/;

/** A title that reads as a commentary on, or a study of, a work rather than the work. */
export function readsAsCommentary(title: string | null | undefined): boolean {
  return COMMENTARY.test(foldText(title));
}

/** Does the title name more than this work (a collected volume)? Counts the words left over. */
export function namesMoreThanWork(work: string, heldTitle: string, author?: string | null): boolean {
  if (DENSE_SCRIPT.test(work)) return false;
  const want = workTokens(work);
  const authorWords = new Set(nameWords(author));
  // "Aṅguttara Nikāya, Vol. 1 (Ones, Twos, Threes)", "Lives, Vol. II: Themistocles, Camillus": what
  // follows the work's own title describes the volume. It counts only when the work is named there
  // and nowhere else ("Moral Essays (Providence, Constancy, Anger)").
  const head = heldTitle.replace(/\([^)]*\)|\[[^\]]*\]/g, ' ').split(/[:;]/)[0];
  const judged = titleCarries(work, head) >= 0.9 ? head : heldTitle;
  const extra = rawTokens(judged).filter((t) =>
    !TITLE_STOP.has(t) && !EDITION_WORDS.has(t) && !isRomanOrNumber(t) && t.length > 1 &&
    !want.some((w) => sameWord(w, t)) && ![...authorWords].some((a) => sameWord(a, t)));
  return new Set(extra).size > Math.max(2, want.length);
}

// ── A locator's leading book number ("II.21", "Book 2", "livre V") ───

const ROMAN: Record<string, number> = { i: 1, v: 5, u: 5, x: 10, l: 50, c: 100 };
function romanValue(s: string): number | null {
  const t = s.toLowerCase();
  if (!/^[ivuxlc]+$/.test(t)) return null;
  let total = 0;
  for (let k = 0; k < t.length; k++) {
    const a = ROMAN[t[k]], b = ROMAN[t[k + 1]] ?? 0;
    total += a < b ? -a : a;
  }
  return total > 0 && total < 200 ? total : null;
}

const ORDINALS: string[][] = [
  [], ['primus', 'prima', 'first', 'premier', 'erstes', 'eerste'], ['secundus', 'secunda', 'second', 'zweites', 'tweede'],
  ['tertius', 'tertia', 'third', 'troisieme', 'drittes', 'derde'], ['quartus', 'quarta', 'fourth', 'quatrieme', 'uiertes', 'uierde'],
  ['quintus', 'quinta', 'fifth', 'cinquieme', 'funftes', 'uijfde'], ['sextus', 'sexta', 'sixth', 'sixieme', 'zesde'],
  ['septimus', 'septima', 'seuenth', 'septieme', 'zeuende'], ['octauus', 'octaua', 'eighth', 'huitieme'],
  ['nonus', 'nona', 'ninth', 'neuuieme'], ['decimus', 'decima', 'tenth', 'dixieme'],
];

/**
 * The book number a locator opens with, when it has one: "De ira II.21.10" → 2, "Inst. I.1.4" → 1,
 * "livre V" → 5, "Laws VI 773b" → 6. A locator that opens with a chapter, section or line ("ch. 4",
 * "§ 162", "WD 699") gives null: only a BOOK division is matched against chapter headings.
 */
export function locatorBookNumber(locator: string | null | undefined): number | null {
  const s = String(locator ?? '');
  if (!s || /^\s*(ch\.?|chap|§|sect|line|l\.|p\.|fol)/i.test(s)) return null;
  const m = s.match(/(?:^|[\s.,(])(?:(?:book|bk\.?|lib\.?|liber|livre|buch|libro)\s+)?([IVXLC]+)(?=[\s.,:)]|$)/);
  if (m) return romanValue(m[1]);
  const n = s.match(/\b(?:book|bk\.?|lib\.?|liber|livre|buch|libro)\s+(\d{1,2})\b/i);
  return n ? parseInt(n[1], 10) : null;
}

/** Does a chapter heading name book `n` ("Liber II", "Book the Second", "Liber Secundus")? */
export function headingNamesBook(heading: string, n: number): boolean {
  const tokens = rawTokens(heading);
  if (tokens.some((t) => t === String(n) || romanValue(t) === n && t.length <= 5 && t !== 'i' || (n === 1 && t === 'i'))) {
    // A roman numeral counts only beside a book word, or as the heading's last word ("De Ira Liber II").
    const idx = tokens.findIndex((t) => t === String(n) || romanValue(t) === n);
    const prev = tokens[idx - 1] ?? '';
    if (/^(book|bk|lib|liber|libri|liure|buch|libro|boeck|boek)$/.test(prev) || idx === tokens.length - 1) return true;
  }
  return (ORDINALS[n] ?? []).some((o) => tokens.includes(o));
}

// ── Quotation matching (the same measure as scripts/articles/find-our-page.mjs) ───

const UNSPACED = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Tibetan}]/u;

function foldRun(s: string): string {
  return String(s ?? '').replace(/<[^>]{1,200}>/g, ' ')
    .normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase()
    .replace(/ſ/g, 's').replace(/ς/g, 'σ').replace(/v/g, 'u').replace(/j/g, 'i')
    .replace(/[^\p{L}\p{N}]/gu, '');
}

/** Share of the quotation's character runs that the page prints. 1 = every run. */
export function quoteContainment(quote: string, page: string): number {
  const q = foldRun(quote);
  const n = Math.min(UNSPACED.test(quote) ? 2 : 5, q.length);
  if (!n) return 0;
  const runs = new Set<string>();
  for (let i = 0; i + n <= q.length; i++) runs.add(q.slice(i, i + n));
  const p = foldRun(page);
  let hit = 0;
  for (const r of runs) if (p.includes(r)) hit++;
  return hit / runs.size;
}

/** A few short stretches of the quotation: one misread word sinks a long phrase. */
export function quoteProbes(words: string): string[] {
  if (UNSPACED.test(words)) {
    return [...new Set(words.split(/[^\p{L}\p{N}]+/u).filter((x) => x.length >= 4)
      .sort((a, b) => b.length - a.length).slice(0, 2).map((x) => x.slice(0, 16)))];
  }
  const w = words.replace(/["“”]/g, '').split(/\s+/).filter(Boolean);
  if (w.length <= 10) return [w.join(' ')];
  return [...new Set([w.slice(0, 9), w.slice(-9)].map((x) => x.join(' ')))];
}

export const QUOTE_FOUND = 0.75;
export const QUOTE_NEAR = 0.5;

// ── Shapes ──────────────────────────────────────────────────────────

export interface KnownItemInput {
  /** The author as a writer would name them ("Seneca", "Mary Wollstonecraft"). Empty for an anonymous work. */
  author?: string | null;
  /** The work's title, in any language. */
  work: string;
  /** Other titles the work goes by: the original title and the English one ("De ira", "On Anger"). */
  also_known_as?: string[];
  /** A canonical locator ("De ira II.21", "Laws VI 773b"). Used to find the section's first page. */
  locator?: string | null;
  /** A line of the work. Looked for inside the matched books only. */
  quote?: string | null;
  /** Which edition comes first. Default 'english'. */
  prefer?: 'english' | 'original';
  limit?: number;
}

/** What a reader can read in this copy. */
export type TextState =
  | 'english'                       // printed in English, transcribed
  | 'original_with_english'         // original language, transcribed, with our English translation
  | 'original'                      // original language, transcribed, little or no translation
  | 'partial'                       // under half the pages transcribed
  | 'images_only';

export type MatchBasis = 'title' | 'same_work' | 'contents';

export interface KnownItemEdition {
  book_id: string;
  url: string;
  title: string;
  author: string | null;
  year: number | null;
  language: string | null;
  /** How this book was recognised as the work. */
  match: MatchBasis;
  /** True when the work is one of several in this volume. */
  part_of_volume: boolean;
  text: TextState;
  pages_count: number;
  pages_with_text: number;
  pages_translated: number;
  /** Where the work (or the book of it the locator names) starts, from the volume's chapter list. */
  starts_at?: { page: number; heading: string; url: string; ends_page?: number };
  /** True when the book prints the work with a commentary around it (a classic catalogued by its commentary). */
  with_commentary?: boolean;
  /** Set when the record's author is someone else (a translator or editor) and the title names the author asked for. */
  catalogued_under?: string;
}

export interface KnownItemPassage {
  book_id: string;
  title: string;
  page: number;
  /** Share of the quotation's character runs printed on the page (1 = all). */
  match: number;
  verdict: 'found' | 'near';
  url: string;
  /** Call this for the verbatim text and the citable short link. */
  quote_api: string;
}

export type KnownItemVerdict = 'held_with_text' | 'held_without_text' | 'held_not_public' | 'related_only' | 'not_held';

export interface KnownItemResult {
  verdict: KnownItemVerdict;
  /** One line a writer can act on. */
  summary: string;
  query: { author: string | null; work: string; also_known_as: string[]; locator: string | null; prefer: 'english' | 'original' };
  author: { name: string; url: string } | null;
  /** Books that ARE the work, best to read first. Public books only. */
  editions: KnownItemEdition[];
  total_editions: number;
  /** Copies we hold but have not published: counted, never described. */
  held_not_public: { count: number; with_text: number };
  /**
   * Only when the work was not found with text and an author was given: public books by that author.
   * A work is often catalogued under a title in another language; one of these may be it. Not confirmed.
   */
  by_same_author: { book_id: string; url: string; title: string; year: number | null; text: TextState }[];
  /** Only with `describeNotPublic`: the unpublished copies themselves. Never served publicly. */
  not_public?: KnownItemEdition[];
  /** Commentaries and studies that name the work. NOT the work. */
  related: { book_id: string; url: string; title: string; author: string | null; why: string }[];
  /** The page that prints `quote`, when it was given and found in one of `editions`. */
  passage: KnownItemPassage | null;
  /** Set when the locator is a Bekker or Stephanus reference: resolve it with /api/locus (MCP get_locus). */
  canonical_reference: { reference: string; resolve_with: string } | null;
  next_steps: string[];
  limits: string[];
}

interface Scored {
  doc: Document;
  basis: MatchBasis;
  partOfVolume: boolean;
  cataloguedUnder: string | null;
  withCommentary?: boolean;
  startsAt: { page: number; heading: string; ends_page?: number } | null;
}

/** Headings read per book: bounds the work a request can cost (a few books list thousands). */
const MAX_CHAPTERS = 600;

const PROJ = {
  _id: 1, id: 1, slug: 1, title: 1, display_title: 1, english_title: 1, work_title: 1, original_title: 1,
  author: 1, author_id: 1, language: 1, year: 1, visible: 1, hidden: 1, duplicate_of: 1,
  pages_count: 1, pages_ocr: 1, pages_translated: 1, work_id: 1, text_role: 1,
  content_type: 1, resource_type: 1,
  'translation_state.rung': 1, 'translation_state.english_original': 1,
  'chapters.title': 1, 'chapters.pageNumber': 1, 'chapters.level': 1, 'chapters.endPage': 1,
};

const idOf = (d: Document) => String(d.id || d._id);
const titleOf = (d: Document) => String(d.display_title || d.title || '');
const bookUrl = (d: Document) => `${SITE}/book/${encodeURIComponent(String(d.slug || idOf(d)))}`;
/** The shelf read: the same fields, with the chapter list cut in the query (a dotted path and $slice cannot share a projection). */
const SHELF_PROJ: Document = {
  ...Object.fromEntries(Object.entries(PROJ).filter(([k]) => !k.startsWith('chapters.'))),
  chapters: { $slice: MAX_CHAPTERS },
};

const isPublic = (d: Document) => d.visible === true && d.hidden !== true;

/** What a reader can read in this copy, from the stored rung and the page counters. */
export function textState(d: Document): TextState {
  const pages = Math.max(1, Number(d.pages_count) || 0);
  const ocr = Number(d.pages_ocr) || 0;
  if (ocr === 0) return 'images_only';
  if (ocr < pages * 0.5) return 'partial';
  const english = d.translation_state?.english_original === true || /^english$/i.test(String(d.language || ''));
  if (english) return 'english';
  const rung = String(d.translation_state?.rung || '');
  const translated = Number(d.pages_translated) || 0;
  if (rung === 'readable' || rung === 'complete' || (!rung && translated >= pages * 0.9)) return 'original_with_english';
  return 'original';
}

const TEXT_ORDER: Record<'english' | 'original', TextState[]> = {
  english: ['english', 'original_with_english', 'original', 'partial', 'images_only'],
  original: ['original_with_english', 'original', 'english', 'partial', 'images_only'],
};
const BASIS_ORDER: MatchBasis[] = ['title', 'same_work', 'contents'];

/** Best to read first: the text a reader can use, then how directly the book is the work. */
/** A title without its volume: "Dialogues of Plato, Vol. 5 (Laws)" and "…Vol. 1 (Ion)" are one set. */
const seriesKey = (title: string) => foldText(title).replace(/\([^)]*\)/g, ' ').replace(/\b(uol|uolume|part|tome|tomus|band|juan)\b\.?/g, ' ').replace(/\b(\d+|[iuxlc]+)\b/g, ' ').replace(/[^\p{L}]+/gu, ' ').trim();

export function rankEditions<T extends { text: TextState; match: MatchBasis; part_of_volume: boolean; title: string; year: number | null; pages_with_text: number; with_commentary?: boolean }>(
  rows: T[], prefer: 'english' | 'original' = 'english',
): T[] {
  const order = TEXT_ORDER[prefer];
  const usable = (t: TextState) => (t === 'images_only' ? 2 : t === 'partial' ? 1 : 0);
  // A chapter heading is weaker evidence than a title: "Lives of the Ten Orators" in Plutarch's
  // Morals is not the Lives. So a transcribed title match comes before any heading match.
  const weak = (m: MatchBasis) => (m === 'contents' ? 1 : 0);
  // The fuller copy first; the volumes of one set stay together, in volume order.
  const seriesPages = new Map<string, number>();
  for (const r of rows) seriesPages.set(seriesKey(r.title), Math.max(seriesPages.get(seriesKey(r.title)) ?? 0, r.pages_with_text));
  return [...rows].sort((a, b) =>
    usable(a.text) - usable(b.text)
    || weak(a.match) - weak(b.match)
    || order.indexOf(a.text) - order.indexOf(b.text)
    || Number(a.part_of_volume) - Number(b.part_of_volume)
    || BASIS_ORDER.indexOf(a.match) - BASIS_ORDER.indexOf(b.match)
    || Number(!!a.with_commentary) - Number(!!b.with_commentary)
    || (seriesPages.get(seriesKey(b.title)) ?? 0) - (seriesPages.get(seriesKey(a.title)) ?? 0)
    || seriesKey(a.title).localeCompare(seriesKey(b.title))
    || a.title.localeCompare(b.title, 'en', { numeric: true })
    || (a.year ?? 9999) - (b.year ?? 9999));
}

/**
 * A `work_id` whose siblings are not safely "the same text". A `local:` id is minted from the title
 * and author, so its siblings already match by title, and where they do not the id is polluted
 * (Seneca's Moral Essays and his Letters shared one). A set id names volumes, not witnesses.
 */
const SET_WORK_ID = /(^local:|opera|works|werke|oeuures|oeuvres|complete|omnia|dialogues|-ed-[0-9a-f]{24}$|\bvol\b|volume)/i;

// ── Database ────────────────────────────────────────────────────────

async function searchCatalogue(db: Db, title: string, author: string, limit: number): Promise<Document[]> {
  const paths = ['title', 'display_title'];
  const compound: Document = { must: [{ text: { query: title, path: paths } }] };
  if (author) compound.should = [{ text: { query: author, path: ['author', 'title'] } }];
  return db.collection('books').aggregate([
    { $search: { index: BOOK_SEARCH_INDEX, compound } },
    { $limit: limit },
    { $project: PROJ },
  ], { maxTimeMS: 5000 }).toArray();
}

async function searchByAuthor(db: Db, author: string, titles: string[], limit: number): Promise<Document[]> {
  return db.collection('books').aggregate([
    { $search: { index: BOOK_SEARCH_INDEX, compound: {
      must: [{ text: { query: author, path: 'author' } }],
      should: titles.map((t) => ({ text: { query: t, path: ['title', 'display_title'], score: { boost: { value: 3 } } } })),
    } } },
    { $limit: limit },
    { $project: PROJ },
  ], { maxTimeMS: 5000 }).toArray();
}

const titleCase = (s: string) => s.replace(/\p{L}+/gu, (w) => w[0].toUpperCase() + w.slice(1).toLowerCase());
const slugify = (s: string) => s.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

/** The thesaurus records that answer to the name exactly as written (indexed equality, never a regex). */
async function authorsByName(db: Db, author: string): Promise<Document[]> {
  const forms = [...new Set([author, titleCase(author), foldSimplifiedHan(author)])];
  const slug = slugify(author);
  const or: Document[] = [{ canonical_name: { $in: forms } }, { aliases: { $in: forms } }, { variants: { $in: forms } }];
  if (slug) or.push({ _id: slug as unknown as Document['_id'] }, { variant_slugs: slug });
  return db.collection('authors').find({ $or: or }, { projection: { canonical_name: 1, slug: 1, merged_into: 1 }, maxTimeMS: 3000 }).limit(8).toArray();
}

interface ChapterRow { title?: string; pageNumber?: number; level?: number; endPage?: number }

/** The first chapter heading that carries one of the titles, and the book of it the locator names. */
export function workInChapters(chapters: ChapterRow[] | undefined, titles: string[], bookNumber: number | null):
  { work: ChapterRow; section: ChapterRow | null } | null {
  const rows = (chapters ?? []).slice(0, MAX_CHAPTERS).filter((c) => c && typeof c.title === 'string' && Number(c.pageNumber) > 0);
  // A heading must OPEN with the work ("De Ira, Liber II", "Ad Novatum: De Ira"), not merely use its words.
  const carries = (c: ChapterRow) => titles.some((t) => titleCarries(t, c.title) >= 0.9 && titleOpensWith(t, c.title));
  const first = rows.find(carries);
  if (!first) return null;
  let section: ChapterRow | null = null;
  if (bookNumber != null) {
    // A heading that names both ("De Ira Liber II"), else a book heading inside the work's span.
    section = rows.find((c) => carries(c) && headingNamesBook(String(c.title), bookNumber)) ?? null;
    if (!section) {
      const from = Number(first.pageNumber);
      const to = Number(first.endPage) || Infinity;
      section = rows.find((c) => Number(c.pageNumber) >= from && Number(c.pageNumber) <= to
        && c !== first && (c.level ?? 1) >= (first.level ?? 1) && !carries(c) && headingNamesBook(String(c.title), bookNumber)) ?? null;
      // Without an end page the span is unknown: a "Book II" further on may belong to the next work.
      if (section && to === Infinity) section = null;
    }
  }
  return { work: first, section };
}

/** A book-number heading in a book that IS the work ("Book II" in Quintilian's Institutio). */
export function sectionInWholeBook(chapters: ChapterRow[] | undefined, titles: string[], bookNumber: number | null): ChapterRow | null {
  if (bookNumber == null) return null;
  const rows = (chapters ?? []).slice(0, MAX_CHAPTERS).filter((c) => c && typeof c.title === 'string' && Number(c.pageNumber) > 0);
  const hits = rows.filter((c) => headingNamesBook(String(c.title), bookNumber));
  // Two headings for one number means the volume holds two works with books: do not guess.
  if (hits.length !== 1) return null;
  // "Book VI" under the heading "The Republic" is the Republic's, whatever the volume is called.
  const at = rows.indexOf(hits[0]);
  const parent = rows.slice(0, at).reverse().find((c) => (c.level ?? 1) < (hits[0].level ?? 1));
  if (parent && !titles.some((t) => titleCarries(t, parent.title) >= 0.9)) return null;
  return hits[0];
}

/** A title is compared up to this length: the Han comparison is quadratic in it. */
const MAX_TITLE = 120;

/** A candidate query failed and nothing was found: the caller must not read this as "not held". */
export class KnownItemIncomplete extends Error {
  constructor(detail: string) { super(`The lookup could not search the whole catalogue. ${detail}`); this.name = 'KnownItemIncomplete'; }
}

export interface KnownItemOptions {
  /** List unpublished copies too (`not_public`). For the CLI and the eval; the public route never sets it. */
  describeNotPublic?: boolean;
}

export async function findKnownItem(db: Db, input: KnownItemInput, opts: KnownItemOptions = {}): Promise<KnownItemResult> {
  const work = String(input.work || '').trim();
  const author = String(input.author || '').trim();
  const aka = (input.also_known_as ?? []).map((s) => String(s || '').trim()).filter(Boolean);
  const titles = [...new Set([work, ...aka].map((t) => t.slice(0, MAX_TITLE)))].filter((t) => workTokens(t).length > 0 || DENSE_SCRIPT.test(t)).slice(0, 6);
  const prefer = input.prefer === 'original' ? 'original' : 'english';
  const limit = Math.min(Math.max(input.limit ?? 10, 1), 25);
  const locator = input.locator ? String(input.locator).trim() : null;
  const bookNumber = locatorBookNumber(locator);
  const limits: string[] = [];
  const query = { author: author || null, work, also_known_as: aka, locator, prefer } as const;

  const empty = (verdict: KnownItemVerdict, summary: string): KnownItemResult => ({
    verdict, summary, query: { ...query }, author: null, editions: [], total_editions: 0,
    held_not_public: { count: 0, with_text: 0 }, related: [], by_same_author: [], passage: null, canonical_reference: null, next_steps: [], limits,
  });
  if (titles.length === 0) return empty('not_held', 'Give the title of the work.');

  // Candidate queries that did not answer. With one of them down, an empty result is not "not held".
  let failed = 0;

  // 1. Candidates: the catalogue index per title, the author's hits, and the thesaurus.
  const docs = new Map<string, Document>();
  const add = (rows: Document[]) => { for (const r of rows) if (!docs.has(idOf(r))) docs.set(idOf(r), r); };
  const [authorDocs, byAuthor, ...byTitle] = await Promise.all([
    author ? authorsByName(db, author).catch(() => { failed++; limits.push('The author thesaurus did not answer.'); return [] as Document[]; }) : Promise.resolve([] as Document[]),
    author ? searchByAuthor(db, author, titles, 120).catch(() => { failed++; limits.push('The catalogue search by author did not answer, so matches may be missing.'); return [] as Document[]; }) : Promise.resolve([] as Document[]),
    ...titles.map((t) => searchCatalogue(db, t, author, 60).catch(() => { failed++; limits.push('The catalogue search did not answer for one title, so matches may be missing.'); return [] as Document[]; })),
  ]);
  add(byAuthor);
  for (const rows of byTitle) add(rows);

  // The author's ids: the thesaurus by name, and the ids on catalogue hits whose author field is this name.
  const authorIds = new Set<string>();
  for (const a of authorDocs) authorIds.add(String(a.merged_into || a._id));
  if (author) {
    for (const d of byAuthor) if (d.author_id && namesAuthor(author, d.author)) authorIds.add(String(d.author_id));
  }
  let authorRecord: { name: string; url: string } | null = null;
  if (authorIds.size > 0) {
    const ids = [...authorIds].slice(0, 8);
    // 2. The author's shelf with text: the only place a work inside a collected volume can be found.
    const shelf = await db.collection('books')
      .find({ author_id: { $in: ids }, pages_ocr: { $gt: 0 } }, { projection: SHELF_PROJ, maxTimeMS: 6000 })
      .limit(800).toArray().catch(() => { failed++; limits.push('The author\'s shelf could not be read, so collected volumes were not searched.'); return [] as Document[]; });
    if (shelf.length === 800) limits.push('This author has more than 800 transcribed books; collected volumes beyond the first 800 were not searched.');
    add(shelf);
    const rec = authorDocs.find((a) => !a.merged_into) ?? null;
    const first = rec ?? await db.collection('authors').findOne({ _id: ids[0] as unknown as Document['_id'] }, { projection: { canonical_name: 1, slug: 1 } }).catch(() => null);
    if (first) authorRecord = { name: String(first.canonical_name || author), url: `${SITE}/author/${encodeURIComponent(String(first.slug || first._id))}` };
  } else if (author) {
    limits.push('The author is not in the author thesaurus under this name, so collected volumes were found by title and chapter list only where the catalogue search returned them.');
  }

  // 3. Judge every candidate.
  const matched = new Map<string, Scored>();
  const related: KnownItemResult['related'] = [];
  const judge = (d: Document): void => {
    if (isArtworkRecord(d as Parameters<typeof isArtworkRecord>[0]) || !(Number(d.pages_count) > 0)) return;
    const heldTitles = [d.title, d.display_title, d.english_title, d.work_title, d.original_title].filter(Boolean).map(String);
    let best = 0, bestTitle = titles[0];
    for (const t of titles) for (const h of heldTitles) {
      const c = titleCarries(t, h);
      if (c > best) { best = c; bestTitle = t; }
    }
    const inTitle = best >= 0.9;
    const byField = !!author && ((d.author_id && authorIds.has(String(d.author_id))) || namesAuthor(author, d.author));
    const byTitleName = !!author && !byField && heldTitles.some((h) => namesAuthor(author, h));
    const chapterHit = workInChapters(d.chapters, titles, bookNumber);
    const commentary = heldTitles.some(readsAsCommentary);

    if (author) {
      if (byField && inTitle) {
        const part = namesMoreThanWork(bestTitle, titleOf(d), author);
        const at = chapterHit ? (chapterHit.section ?? (part ? chapterHit.work : null)) : (part ? null : sectionInWholeBook(d.chapters, titles, bookNumber));
        // A commentary catalogued under the commented author prints the work beside the commentary: say so, rank it after the plain text.
        matched.set(idOf(d), { doc: d, basis: 'title', partOfVolume: part, cataloguedUnder: null, withCommentary: commentary || undefined, startsAt: at ? toStart(at) : null });
      } else if (byField && chapterHit) {
        matched.set(idOf(d), { doc: d, basis: 'contents', partOfVolume: true, cataloguedUnder: null, startsAt: toStart(chapterHit.section ?? chapterHit.work) });
      } else if (byTitleName && inTitle) {
        if (commentary || namesMoreThanWork(bestTitle, titleOf(d), author)) related.push({ book_id: idOf(d), url: bookUrl(d), title: titleOf(d), author: d.author ? String(d.author) : null, why: 'Names the author and the work in its title, under another catalogued author: a commentary, a study or a collection. Not confirmed as the work itself.' });
        else matched.set(idOf(d), { doc: d, basis: 'title', partOfVolume: namesMoreThanWork(bestTitle, titleOf(d), author), cataloguedUnder: d.author ? String(d.author) : 'no author', startsAt: null });
      }
      return;
    }
    // No author asked for (an anonymous work): the title must OPEN with the work, not merely use its words.
    if (!inTitle) return;
    const opens = titles.some((t) => heldTitles.some((h) => titleOpensWith(t, h)));
    if (!opens) {
      related.push({ book_id: idOf(d), url: bookUrl(d), title: titleOf(d), author: d.author ? String(d.author) : null, why: commentary ? 'Reads as a commentary on the work. It may print the text beside the commentary; check before citing it as the work.' : 'The title uses the words of this work\'s title inside another title: a commentary, a collection or another work. Check before citing.' });
      return;
    }
    const at = sectionInWholeBook(d.chapters, titles, bookNumber);
    const hanCommentary = titles.some((t) => DENSE_SCRIPT.test(t) && heldTitles.some((h) => denseTitleRole(t, h) === 'with_commentary'))
      && !titles.some((t) => DENSE_SCRIPT.test(t) && heldTitles.some((h) => denseTitleRole(t, h) === 'work'));
    matched.set(idOf(d), { doc: d, basis: 'title', partOfVolume: false, cataloguedUnder: null, withCommentary: commentary || hanCommentary || undefined, startsAt: at ? toStart(at) : null });
  };
  for (const d of docs.values()) judge(d);

  // 4. The same work under another title: siblings by work_id of the books that matched by title.
  const workIds = [...new Set([...matched.values()]
    .filter((m) => m.basis === 'title' && !m.partOfVolume && m.doc.work_id && !SET_WORK_ID.test(String(m.doc.work_id)))
    .map((m) => String(m.doc.work_id)))].slice(0, 8);
  if (workIds.length > 0) {
    const sibs = await db.collection('books').find({ work_id: { $in: workIds } }, { projection: PROJ, maxTimeMS: 4000 }).limit(80).toArray()
      .catch(() => { limits.push('Other editions by work id could not be read.'); return [] as Document[]; });
    for (const d of sibs) {
      if (matched.has(idOf(d)) || isArtworkRecord(d as Parameters<typeof isArtworkRecord>[0]) || !(Number(d.pages_count) > 0)) continue;
      // A work id can be polluted (two works under one id): keep a sibling only when its author agrees.
      if (author && !((d.author_id && authorIds.has(String(d.author_id))) || namesAuthor(author, d.author))) continue;
      if (readsAsCommentary(titleOf(d))) continue;
      matched.set(idOf(d), { doc: d, basis: 'same_work', partOfVolume: false, cataloguedUnder: null, startsAt: null });
    }
  }

  // 5. Shape, split public from not public, rank.
  const toEdition = (m: Scored): KnownItemEdition => {
    const d = m.doc;
    return {
      book_id: idOf(d), url: bookUrl(d), title: titleOf(d), author: d.author ? String(d.author) : null,
      year: typeof d.year === 'number' ? d.year : null, language: d.language ? String(d.language) : null,
      match: m.basis, part_of_volume: m.partOfVolume, text: textState(d),
      pages_count: Number(d.pages_count) || 0, pages_with_text: Number(d.pages_ocr) || 0, pages_translated: Number(d.pages_translated) || 0,
      ...(m.startsAt ? { starts_at: { ...m.startsAt, url: `${bookUrl(d)}?page=${m.startsAt.page}` } } : {}),
      ...(m.withCommentary ? { with_commentary: true } : {}),
      ...(m.cataloguedUnder ? { catalogued_under: m.cataloguedUnder } : {}),
    };
  };
  const all = [...matched.values()].filter((m) => !m.doc.duplicate_of);
  const pub = rankEditions(all.filter((m) => isPublic(m.doc)).map(toEdition), prefer);
  const hidden = all.filter((m) => !isPublic(m.doc));
  const held_not_public = { count: hidden.length, with_text: hidden.filter((m) => !['images_only', 'partial'].includes(textState(m.doc))).length };
  const publicRelated = related.filter((r) => { const d = docs.get(r.book_id); return d && isPublic(d) && !matched.has(r.book_id); }).slice(0, 5);

  // 6. The quoted line, looked for in the matched books only.
  let passage: KnownItemPassage | null = null;
  const quote = input.quote ? String(input.quote).trim() : '';
  const readable = pub.filter((e) => e.text !== 'images_only');
  if (quote && readable.length > 0) {
    try { passage = await findQuote(db, quote, readable.slice(0, 40)); }
    catch { limits.push('The page search did not answer, so the quoted line was not looked for.'); }
    if (!passage) limits.push('The quoted line was not found on a transcribed page of the matched books. It may sit on a page not yet transcribed, or be worded differently in our editions.');
  }

  if (!author && (pub.length > 0 || hidden.length > 0)) limits.push('No author was given, so books were matched on the title alone: a different work with the same opening title would also be listed. Give the author when there is one.');

  if (failed > 0 && pub.length === 0) throw new KnownItemIncomplete(limits.join(' '));

  // 7. Verdict and words.
  const withText = pub.filter((e) => e.text !== 'images_only' && e.text !== 'partial');
  const verdict: KnownItemVerdict = withText.length > 0 ? 'held_with_text'
    : pub.length > 0 ? 'held_without_text'
    : hidden.length > 0 ? 'held_not_public'
    : publicRelated.length > 0 ? 'related_only' : 'not_held';
  const label = `${author ? `${author}, ` : ''}${work}`;
  // Not found with text: show what else the author's shelf holds, since the work may sit under a title in another language.
  const by_same_author: KnownItemResult['by_same_author'] = [];
  if (author && verdict !== 'held_with_text') {
    const seenTitle = new Set<string>();
    const rows = [...docs.values()]
      .filter((d) => !matched.has(idOf(d)) && isPublic(d) && !d.duplicate_of && Number(d.pages_count) > 0
        && !isArtworkRecord(d as Parameters<typeof isArtworkRecord>[0])
        // By the author FIELD only: a one-word name resolves to several thesaurus ids, and the field is what a reader sees.
        && namesAuthor(author, d.author))
      .sort((a, b) => (Number(b.pages_ocr) > 0 ? 1 : 0) - (Number(a.pages_ocr) > 0 ? 1 : 0) || (Number(b.pages_translated) || 0) - (Number(a.pages_translated) || 0));
    for (const d of rows) {
      const k = foldText(titleOf(d));
      if (seenTitle.has(k)) continue;
      seenTitle.add(k);
      by_same_author.push({ book_id: idOf(d), url: bookUrl(d), title: titleOf(d), year: typeof d.year === 'number' ? d.year : null, text: textState(d) });
      if (by_same_author.length === 8) break;
    }
  }
  const top = pub[0];
  const next_steps: string[] = [];
  let summary: string;
  if (verdict === 'held_with_text') {
    const at = top.starts_at ? `; see the heading "${top.starts_at.heading}" at page ${top.starts_at.page}` : '';
    summary = `Held with text: ${label}. Best to read: "${top.title}"${top.year != null ? ` (${top.year})` : ''}, ${describeText(top.text)}${top.part_of_volume ? ', inside a collected volume' : ''}${top.with_commentary ? ', printed with a commentary' : ''}${at}.${top.match === 'contents' ? ' It was found in that volume\'s chapter list, not its title: open the page to confirm.' : ''} ${pub.length} public edition${pub.length === 1 ? '' : 's'} in all.`;
    next_steps.push(
      `Read it: MCP get_book_text (book_id ${top.book_id}${top.starts_at ? `, from page ${top.starts_at.page}` : ''}), or GET ${SITE}/api/books/${top.book_id}/text.`,
      `Find a line in it: MCP search_within_book (book_id ${top.book_id}), then get_quote for the verbatim text and the citable link.`,
    );
  } else if (verdict === 'held_without_text') {
    summary = `Held, but not transcribed: ${label}. "${top.title}" has page images and ${top.pages_with_text} of ${top.pages_count} pages of text, so it cannot be searched or quoted yet.`;
    next_steps.push('Do not conclude the library lacks this work. Cite the page images, or ask for the book to be transcribed (MCP submit_feedback).');
  } else if (verdict === 'held_not_public') {
    summary = `Held, not yet published: ${label}. ${hidden.length} cop${hidden.length === 1 ? 'y' : 'ies'} (${held_not_public.with_text} with text) ${hidden.length === 1 ? 'is' : 'are'} in the library but not public, so there is no page to cite yet.`;
    next_steps.push('Do not conclude the library lacks this work. Ask for it to be published or transcribed (MCP submit_feedback).');
  } else if (verdict === 'related_only') {
    summary = `Not held as such: ${label}. The books listed under "related" name the work but read as commentaries, collections or other works; check one before citing it.`;
  } else {
    summary = by_same_author.length > 0
      ? `Not found under this title: ${label}. The library holds ${by_same_author.length === 8 ? 'at least 8' : by_same_author.length} other book${by_same_author.length === 1 ? '' : 's'} by this author (see by_same_author); the work may be one of them under a title in another language. A book with a similar title by someone else is not a copy of it.`
      : `Not held: no book in the library is ${label}. A book with a similar title is not a copy of it: do not substitute one.`;
    if (by_same_author.length > 0) next_steps.push('Read the by_same_author titles. If one is this work under another title, ask again with that title in also_known_as, or open it with MCP get_book.');
    next_steps.push(aka.length === 0
      ? 'If the work goes by another title (its original title, or the English one), ask again with also_known_as before concluding it is not held.'
      : 'To ask for the work to be acquired: MCP submit_feedback.');
  }
  if (passage) summary += ` The quoted line is on page ${passage.page} of "${passage.title}" (${passage.verdict}, match ${passage.match}).`;

  // A Bekker or Stephanus reference resolves through the locus index, which reads the number off the leaf.
  let canonical_reference: KnownItemResult['canonical_reference'] = null;
  const refMatch = locator?.match(/\b(\d{2,4}[a-e](?:\d{1,2})?)\b/);
  if (refMatch && parseLocusQuery(refMatch[1])) {
    canonical_reference = { reference: refMatch[1], resolve_with: `${SITE}/api/locus?ref=${encodeURIComponent(refMatch[1])}${/plato/i.test(author) ? `&work=${encodeURIComponent(work)}` : ''} (MCP get_locus)` };
  }

  return {
    verdict, summary, query: { ...query }, author: authorRecord,
    editions: pub.slice(0, limit), total_editions: pub.length, held_not_public,
    related: verdict === 'held_with_text' ? publicRelated.slice(0, 3) : publicRelated,
    by_same_author, passage, canonical_reference, next_steps, limits,
    ...(opts.describeNotPublic ? { not_public: rankEditions(hidden.map(toEdition), prefer) } : {}),
  };
}

function toStart(c: ChapterRow): { page: number; heading: string; ends_page?: number } {
  return { page: Number(c.pageNumber), heading: String(c.title), ...(Number(c.endPage) > 0 ? { ends_page: Number(c.endPage) } : {}) };
}

function describeText(t: TextState): string {
  switch (t) {
    case 'english': return 'in English, transcribed';
    case 'original_with_english': return 'in the original language, transcribed, with our English translation';
    case 'original': return 'in the original language, transcribed';
    case 'partial': return 'partly transcribed';
    default: return 'page images only';
  }
}

/** The page of one of `editions` that prints the quotation. Reads page text; returns none of it. */
async function findQuote(db: Db, quote: string, editions: KnownItemEdition[]): Promise<KnownItemPassage | null> {
  const ids = editions.map((e) => e.book_id);
  const byId = new Map(editions.map((e) => [e.book_id, e]));
  const seen = new Set<string>();
  let best: KnownItemPassage | null = null;
  for (const probe of quoteProbes(quote)) {
    for (const q of [`"${probe}"`, probe]) {
      const rows = await db.collection('pages').aggregate([
        buildPageSearchStage(q, ids),
        { $limit: 6 },
        { $project: { book_id: 1, page_number: 1, page_type: 1, repeat_of: 1, translation_withheld: 1, 'ocr.data': 1, ...TRANSLATION_TEXT_PROJECTION } },
      ], { maxTimeMS: 6000 }).toArray();
      for (const p of rows) {
        const key = `${p.book_id}/${p.page_number}`;
        if (seen.has(key) || !isReaderListedPage(p)) continue;
        seen.add(key);
        const text = [p.ocr?.data, p.translation_withheld ? '' : getTranslationText(p)].filter(Boolean).join('\n');
        const match = +quoteContainment(quote, text).toFixed(2);
        const e = byId.get(String(p.book_id));
        if (!e || match < QUOTE_NEAR || (best && best.match >= match)) continue;
        best = {
          book_id: e.book_id, title: e.title, page: Number(p.page_number), match,
          verdict: match >= QUOTE_FOUND ? 'found' : 'near',
          url: `${e.url}?page=${p.page_number}`,
          quote_api: `${SITE}/api/books/${e.book_id}/quote?page=${p.page_number}`,
        };
      }
      if (best && best.match >= 0.9) return best;
    }
  }
  return best;
}
