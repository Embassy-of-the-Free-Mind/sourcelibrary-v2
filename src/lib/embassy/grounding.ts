/**
 * Grounding checks on a finished Librarian answer (#5904).
 *
 * The answer has already streamed to the reader by the time this runs, so the
 * output is a list of EDITS — exact substrings of the streamed text and their
 * replacements — that the route applies to the persisted message and the
 * clients apply on screen (applyGroundingEdits in citation-fixes.ts), the same
 * round trip as citation_fixes and image_removals. Deterministic: no model
 * call, so it costs nothing and adds no latency to the turn.
 *
 * Four checks, all against the SUPPORT SET — the text of every page the
 * Librarian retrieved this turn, every page the answer cites, and every page
 * cited by an earlier answer in the thread (THREAD scope: on turn three the
 * Librarian may legitimately quote the page it read on turn one; a turn-scoped
 * set would strip that quote — the #4704 image-guard bug in another form):
 *
 *  1. Quotes. Text in quotation marks (3+ words) and blockquotes must occur on
 *     a support page, folded for case/diacritics/long-s and compared word by
 *     word, one ellipsis fragment at a time. A near-verbatim paraphrase (80%
 *     of its words on one page, for quotes of six words or more) is left
 *     alone. Anything else: an inline quote loses its quotation marks; a blockquote is removed with a visible note,
 *     because a blockquote under a page link asserts the page says it.
 *  2. Quantities. A number attached to a unit ("280 pounds", "twenty times an
 *     hour", "£10,000") must occur on a support page or in another tool result
 *     the model read (a catalogue count, a Wikipedia summary) or the question.
 *     Otherwise the sentence is dropped — there is no honest rewrite of a
 *     number nobody gave the model — or, when the paragraph cites nothing and
 *     matches no page, the whole paragraph, so nothing is left hanging on it.
 *     Years are not checked: dates of a life or an edition are general
 *     knowledge the prompt allows, and dropping them costs more than it saves.
 *  3. Uncited claims. A paragraph or list item stating facts (a number, a
 *     quote, a proper name past the sentence start) with no /book/ link gets
 *     the best-matching support page attached, when one matches clearly.
 *     When none does it is left as it is: general framing the prompt allows,
 *     and dropping it would leave answers full of holes.
 *  4. Captions. An embedded image the tools described (its own book, page,
 *     description) gets a caption that says what it is. A caption that does
 *     not name the image's own book, links a different book, or ties the
 *     picture to a name from the question that its own record never mentions
 *     (Khunrath's athanor captioned as Drebbel's oven) is replaced with one
 *     built from the image's own record. A missing caption is added.
 *
 * Uncheckable is not unsupported (model-as-judge.md, #4777): when the
 * support text could not be loaded, or a quote is mostly in a non-Latin script
 * (folding and word boundaries are not trustworthy there), nothing is changed.
 *
 * PRIOR ART: src/lib/embassy/citation-fixes.ts (link repair + image removal,
 * the edit round trip this joins — it checks that links RESOLVE, not what the
 * text claims); scripts/lib/page-terms-parse.mjs verifyQuote (tiered quote
 * check for translation notes against one page's OCR — per-fragment ellipsis
 * handling kept here; its romanisation tier is not needed for answers, which
 * quote translations or Latin-script originals); src/lib/search-grounding.ts
 * (query-term grounding for search results — a different question: does an
 * item match a query, not does a page support a sentence). Folding reuses
 * normalizeNeedle from src/lib/align-text.ts.
 *
 * Client-safe: no server imports.
 */
import { normalizeNeedle } from '@/lib/align-text';
import { findCitedBookLinks } from '@/lib/embassy/citation-fixes';

export interface GroundingPage {
  bookId: string;
  bookSlug: string;
  bookTitle: string;
  page: number;
  /** Translation + original (+ localized) text of the page. */
  text: string;
  /**
   * The same texts kept apart (translation, original, localized), so a
   * quotation that runs over the page break can be read against the end of
   * this page joined to the start of the next in the SAME text.
   */
  parts?: string[];
}

export interface GroundingImage {
  url: string;
  bookId?: string;
  bookSlug?: string;
  /** Other slugs the same book answers to (old gallery slug, slug_aliases). */
  bookAliases?: string[];
  bookTitle: string;
  bookAuthor?: string;
  page?: number;
  type?: string;
  description?: string;
}

// 'notebook_claim' is not produced here: src/lib/embassy/notebook-claims.ts (#6255).
// 'citation_page' is produced by src/lib/embassy/citation-pages.ts (#6946).
export type GroundingEditReason = 'attach_citation' | 'unquote' | 'drop_sentence' | 'drop_blockquote' | 'caption' | 'notebook_claim' | 'citation_page' | 'requested_rewrite' | 'repeated_opening' | 'translated_quote';

export interface GroundingEdit {
  /** Exact substring of the streamed text. Edits are in document order. */
  find: string;
  replace: string;
  /** Offset of `find` in the streamed text — where to apply it when the text still matches there. */
  at: number;
  reasons: GroundingEditReason[];
}

export interface GroundingReport {
  checkable: boolean;
  claimUnits: number;
  attached: number;
  uncitedLeft: number;
  quotesChecked: number;
  quotesUnquoted: number;
  blockquotesRemoved: number;
  /** Unsupported blockquotes kept, unquoted, because the reader asked for a rewrite (REWRITE_REQUEST). */
  blockquotesUnquoted: number;
  /** Blockquotes in another language than the pages read: the model's translation, kept as a paraphrase (v3#1089). */
  blockquotesTranslated?: number;
  quantitiesChecked: number;
  sentencesDropped: number;
  captionsChecked: number;
  captionsRewritten: number;
  /** Sentences that only announced a removed quotation and went with it (v3#249). */
  leadInsRemoved?: number;
  /** Headings whose whole section was removed (v3#249). */
  headingsRemoved?: number;
  /** The opening written before the search was removed because the answer starts over (v3#249). */
  openingRemoved?: boolean;
  /** What was removed or rewritten, for the monitoring trace. */
  details: string[];
}

export interface GroundingInput {
  text: string;
  pages: GroundingPage[];
  /**
   * False when the support text could not be loaded (a DB error): nothing is
   * judged then. An EMPTY page list is still checkable — a quote the model gave
   * after reading no page at all came from nowhere in the library.
   */
  supportLoaded: boolean;
  /** Other text the model read this turn (tool results) plus the question. Numbers and quotes found here are supported. */
  extraSupport?: string;
  images: GroundingImage[];
  question: string;
  /** `https://sourcelibrary.org` or `https://sourcelibrary.org/es`. */
  siteBase: string;
  /**
   * Where the text the model wrote BEFORE its first tool call ends (0 or
   * absent: it wrote none). That opening streams while the searches run; when
   * the answer after them starts over on the same subject, the opening goes.
   */
  openingEnd?: number;
}

/**
 * Page citations whose text belongs in the support set: this turn's answer,
 * plus every EARLIER ASSISTANT answer in the thread. THREAD scope on purpose —
 * on turn three the Librarian may quote what it read and cited on turn one.
 * User messages are not a source of support (they are client-supplied and
 * cite nothing the Librarian read).
 */
export function supportCitations(
  text: string,
  history: Array<{ role: string; content: string }>,
): Array<{ slug: string; page: number }> {
  const out = new Map<string, { slug: string; page: number }>();
  const texts = [text, ...history.filter(m => m.role === 'assistant' && m.content).map(m => m.content)];
  for (const t of texts) {
    for (const c of findCitedBookLinks(t)) {
      if (c.page !== undefined) out.set(`${c.slug}:${c.page}`, { slug: c.slug, page: c.page });
    }
  }
  return [...out.values()];
}

// ── Text primitives ───────────────────────────────────────────────────

/** Folded word sequence: case, diacritics, ligatures, long-s, line-end hyphens. */
export function foldWords(s: string): string[] {
  return normalizeNeedle(s).match(/[\p{L}\p{N}]+/gu) ?? [];
}

const STOP = new Set([
  'the', 'and', 'that', 'this', 'with', 'from', 'which', 'were', 'was', 'have', 'has', 'had', 'their', 'there',
  'they', 'them', 'than', 'then', 'into', 'onto', 'upon', 'also', 'such', 'been', 'being', 'would', 'could',
  'should', 'about', 'what', 'when', 'where', 'while', 'whose', 'these', 'those', 'other', 'more', 'most', 'only',
  'very', 'some', 'many', 'much', 'each', 'every', 'over', 'under', 'between', 'through', 'after', 'before',
  'because', 'will', 'shall', 'your', 'yours', 'here', 'just', 'like', 'even', 'well', 'often', 'known',
]);

const contentWords = (s: string) => [...new Set(foldWords(s).filter(w => w.length >= 4 && !STOP.has(w) && !/^\d+$/.test(w)))];

/** Markdown links → their text; bare URLs, image embeds and emphasis removed. */
export function plainText(s: string): string {
  return s.replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/[*_`]+/g, '');
}

const BOOK_LINK = /(?<![\w.-])sourcelibrary\.org(?:\/es)?\/book\/[a-z0-9-]+/;

export function isMostlyLatin(s: string): boolean {
  const letters = s.match(/\p{L}/gu) ?? [];
  if (letters.length === 0) return false;
  const latin = letters.filter(ch => /\p{Script=Latin}/u.test(ch)).length;
  return latin / letters.length >= 0.9;
}

interface SupportIndex {
  /** ` w1 w2 … ` per page, padded so a word sequence match respects boundaries. */
  pageSeqs: string[];
  pageSets: Array<Set<string>>;
  extraSeq: string;
  /** Every word on the pages read. */
  vocab: Set<string>;
  /** The pages' commonest words: in running prose these are the function words of the language the pages are in. */
  common: Set<string>;
  /** Words on the pages read, counted with repeats. */
  pageWords: number;
}

/**
 * Stored page text carries markup — `<term>vitriolum</term> <gloss>vitriol</gloss>`,
 * a `<note>` or `<margin>` in mid-sentence. Tag names read as words and a note
 * splits the sentence it annotates, so a faithful quote fails to match its own
 * page (measured: 2 of 3 blockquotes removed in one run were exactly this).
 * Two readings of each page: tags stripped with their content kept, and the
 * annotation elements dropped whole. Same split as stripAnnotations in
 * src/lib/semantic-alignment.ts, which is server-only.
 */
const ANNOTATION_ELEMENT = /<(note|margin|meta|summary|keywords|vocab|header|page-num|page-type|language|lang|sig|folio|warning|image-desc|scan-quality|script|columns)(?:\s[^>]*)?>[\s\S]*?<\/\1>/gi;
const ANY_TAG = /<\/?[a-z][a-z-]*(?:\s[^>]*)?\/?>/gi;

/** `<term>Retortam</term> <gloss>retort</gloss>`: a quoter writes one or the other. */
const TERM_GLOSS = /<term>([\s\S]*?)<\/term>\s*<gloss>([\s\S]*?)<\/gloss>/gi;

export function pageReadings(text: string): string[] {
  const bare = text.replace(ANNOTATION_ELEMENT, ' ');
  return [
    text.replace(ANY_TAG, ' '),
    bare.replace(TERM_GLOSS, ' $2 ').replace(ANY_TAG, ' '),
    bare.replace(TERM_GLOSS, ' $1 ').replace(ANY_TAG, ' '),
  ];
}

/** Characters from each side of a page break read as one spread. */
const SPREAD_CHARS = 2000;

/**
 * A quotation that runs over the page break — p.193 ends "…quod est supe-",
 * p.194 begins "rius, ad perpetranda…" — is on neither page alone. For every
 * consecutive pair in the support set, read the end of one joined to the start
 * of the next, text by text (translation to translation, original to
 * original); the fold re-joins the hyphenated word.
 */
function spreadReadings(pages: GroundingPage[]): string[] {
  const byKey = new Map(pages.map(p => [`${p.bookId}:${p.page}`, p]));
  const out: string[] = [];
  for (const p of pages) {
    const next = byKey.get(`${p.bookId}:${p.page + 1}`);
    if (!next || !p.parts || !next.parts) continue;
    p.parts.forEach((a, i) => {
      const b = next.parts?.[i];
      if (a && b) out.push(...pageReadings(`${a.slice(-SPREAD_CHARS)}\n${b.slice(0, SPREAD_CHARS)}`));
    });
  }
  return out;
}

function buildIndex(pages: GroundingPage[], extra: string): SupportIndex {
  const readings = pages.map(p => pageReadings(p.text).map(foldWords));
  const spreads = spreadReadings(pages).map(foldWords);
  const extraWords = foldWords(extra.replace(ANY_TAG, ' '));
  const pageSets = readings.map(rs => new Set(rs.flat()));
  const counts = new Map<string, number>();
  let pageWords = 0;
  for (const rs of readings) {
    for (const w of rs[0] ?? []) {
      if (/^\d+$/.test(w)) continue;
      counts.set(w, (counts.get(w) ?? 0) + 1);
      pageWords++;
    }
  }
  const common = new Set([...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, COMMON_WORDS).map(([w]) => w));
  return {
    pageSeqs: [...readings.flatMap(rs => rs.map(w => ` ${w.join(' ')} `)), ...spreads.map(w => ` ${w.join(' ')} `)],
    pageSets,
    extraSeq: ` ${extraWords.join(' ')} `,
    vocab: new Set(pageSets.flatMap(set => [...set])),
    common,
    pageWords,
  };
}

/**
 * A quotation in another language than the pages (v3#1089). The page text the
 * model reads is the English translation and the original; a reader who writes
 * in Spanish or Portuguese gets the quotation translated for them, which is on
 * no page, so the check removed it as invented. In the 30 days to 2026-11-26
 * block quotes were removed at 1.0% of quotes checked in English answers, 23%
 * in Spanish and 13% in Portuguese, and 62 of 118 Spanish answers lost at least
 * one. Those words are the model's rendering of a page it read, not an
 * invention: they stay, without the quotation marks that say "the page's own
 * words", and keep their page link.
 *
 * The test needs no list of languages. The commonest words on the pages read
 * are the function words of the pages' language (the, of, and / et, in, est),
 * and an English quotation is a third to a half made of them whether or not it
 * is on a page. Measured on the 216 removed block quotes of those 30 days that
 * could be matched to their turn's pages (120 characters of each, as logged):
 * English, share of the quote's words among the pages' 50 commonest, p10 0.32
 * and median 0.47; other languages, median 0.05.
 *
 * corpus-number-ok: removed block quotes in Librarian answers, measured 2026-11-26, not a library count
 * With the second condition (under half of its longer words anywhere on the
 * pages) the rule keeps 113 of 149 quotations in other languages and 1 of 67
 * in English. The quotations in other languages that it still removes were
 * mostly checked against pages in their own language (a Spanish book), where a
 * miss is a real miss.
 */
const COMMON_WORDS = 50;
const TRANSLATED_MAX_COMMON_SHARE = 0.15;
const TRANSLATED_MAX_LONG_WORD_SHARE = 0.5;
/** Below these the shares mean nothing: a short quote, or too little page text to know its language. */
const TRANSLATED_MIN_QUOTE_WORDS = 6;
const TRANSLATED_MIN_PAGE_WORDS = 500;

export function inAnotherLanguageThanPages(quote: string, idx: Pick<SupportIndex, 'vocab' | 'common' | 'pageWords'>): boolean {
  if (idx.pageWords < TRANSLATED_MIN_PAGE_WORDS) return false;
  const words = foldWords(quote.replace(/\[[^\]]*\]/g, ' ')).filter(w => !/^\d+$/.test(w));
  if (words.length < TRANSLATED_MIN_QUOTE_WORDS) return false;
  const long = [...new Set(words.filter(w => w.length >= 4))];
  if (long.length === 0) return false;
  const commonShare = words.filter(w => idx.common.has(w)).length / words.length;
  const longShare = long.filter(w => idx.vocab.has(w)).length / long.length;
  return commonShare < TRANSLATED_MAX_COMMON_SHARE && longShare < TRANSLATED_MAX_LONG_WORD_SHARE;
}

type QuoteVerdict = 'exact' | 'near' | 'unsupported';

/** Distinct 3+-letter words a quote needs before a near-verbatim match can stand in for an exact one. */
const NEAR_MIN_WORDS = 6;

/**
 * A quotation as the folded word runs between its ellipses. Square brackets
 * inside a quotation are the quoter's own insertion ("vitriolum [vitriol]") —
 * the scholarly convention — and are not part of what the page must say.
 */
export function quoteFragments(quote: string): string[][] {
  return quote.split(/\s*(?:\.{3,}|…|\[\s*\.\.\.\s*\])\s*/)
    .map(f => foldWords(f.replace(/\[[^\]]*\]/g, ' ')))
    .filter(f => f.length >= 2 || (f.length === 1 && f[0].length >= 5));
}

function checkQuote(quote: string, idx: SupportIndex): QuoteVerdict {
  const frags = quoteFragments(quote);
  if (frags.length === 0) return 'exact';
  const seqs = [...idx.pageSeqs, idx.extraSeq];
  // Each fragment on its own, the verdict is the weakest: a quotation that
  // runs over a page break has its fragments on different pages, and one
  // invented fragment among real ones must still fail.
  let verdict: QuoteVerdict = 'exact';
  for (const f of frags) {
    if (seqs.some(s => s.includes(` ${f.join(' ')} `))) continue;
    // A near-verbatim fragment (a dropped "that") only counts when it is long
    // enough that 80% of its words landing on ONE page means something. Three
    // words of "a spirit within a body" are on almost any page — and on the
    // pooled text of every tool result always (measured: a pooled bag let 3
    // such quotes through).
    const words = [...new Set(f.filter(w => w.length >= 3))];
    if (words.length >= NEAR_MIN_WORDS && idx.pageSets.some(set => words.filter(w => set.has(w)).length / words.length >= 0.8)) {
      verdict = 'near';
      continue;
    }
    return 'unsupported';
  }
  return verdict;
}

// ── Numbers ───────────────────────────────────────────────────────────

const NUMBER_WORDS: Record<string, number> = {
  two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17,
  eighteen: 18, nineteen: 19, twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60,
  seventy: 70, eighty: 80, ninety: 90, hundred: 100, thousand: 1000,
};
const WORD_FOR: Record<number, string> = Object.fromEntries(Object.entries(NUMBER_WORDS).map(([w, n]) => [n, w]));

const UNITS = [
  'pounds?', 'lbs?', 'feet', 'foot', 'inch(?:es)?', 'ells?', 'miles?', 'leagues?', 'yards?', 'paces?', 'fathoms?',
  'ounces?', 'grains?', 'drachms?', 'drams?', 'scruples?', 'degrees?', 'times', 'hours?', 'minutes?', 'days?',
  'nights?', 'weeks?', 'months?', 'sous', 'livres?', 'florins?', 'ducats?', 'crowns?', 'guilders?', 'thalers?',
  'shillings?', 'pence', 'guineas?', 'percent', 'per cent', 'men', 'people', 'persons', 'copies', 'stages',
  'steps', 'processes', 'samskaras', 'operations', 'gallons?', 'pints?', 'quarts?', 'barrels?', 'tons?',
  'books', 'volumes', 'editions', 'works', 'treatises', 'manuscripts',
];
const NUM_TOKEN = `(\\d{1,3}(?:,\\d{3})+|\\d+(?:\\.\\d+)?|${Object.keys(NUMBER_WORDS).join('|')})`;
const QUANTITY = new RegExp(
  `(?:[£$€]\\s?${NUM_TOKEN})|(?:\\b${NUM_TOKEN}(?:\\s+(?:and\\s+)?(?:a\\s+)?[\\p{L}-]+){0,2}?\\s+(?:${UNITS.join('|')})\\b)|(?:\\b${NUM_TOKEN}\\s?%)`,
  'giu',
);

/** Unit-bearing numbers in a sentence (years and page references are not quantities). */
export function quantitiesIn(sentence: string): string[] {
  const plain = plainText(sentence).replace(/["“«][^"”»]*["”»]/g, ' ');
  const out: string[] = [];
  for (const m of plain.matchAll(QUANTITY)) {
    const tok = (m[1] ?? m[2] ?? m[3])?.toLowerCase();
    if (!tok) continue;
    const value = Number(tok.replace(/,/g, '')) || NUMBER_WORDS[tok];
    if (!value) continue;
    // "in 1663 days" never happens; a four-digit bare number is a year.
    if (/^\d{4}$/.test(tok) && value >= 1000 && value <= 2099) continue;
    out.push(tok);
  }
  return out;
}

function numberSupported(tok: string, idx: SupportIndex): boolean {
  const value = Number(tok.replace(/,/g, '')) || NUMBER_WORDS[tok];
  const forms = new Set<string>([tok.replace(/,/g, ''), String(value)]);
  if (WORD_FOR[value]) forms.add(WORD_FOR[value]);
  // "10,000" folds to the words "10" "000".
  if (/,/.test(tok)) forms.add(tok.split(',').join(' '));
  const seqs = [...idx.pageSeqs, idx.extraSeq];
  return [...forms].some(f => seqs.some(s => s.includes(` ${f} `)));
}

// ── Answer structure ──────────────────────────────────────────────────

interface Unit {
  kind: 'prose' | 'list' | 'blockquote' | 'image';
  start: number;
  end: number;
  raw: string;
  /** For images: the embed line, the alt, the URL and the caption line if any. */
  embed?: { line: string; alt: string; url: string; caption?: string };
}

/** Split an answer into units with exact offsets. Headings and rules are not units. */
export function answerUnits(text: string): Unit[] {
  const lines: Array<{ text: string; start: number; end: number }> = [];
  let pos = 0;
  for (const l of text.split('\n')) {
    lines.push({ text: l, start: pos, end: pos + l.length });
    pos += l.length + 1;
  }
  const units: Unit[] = [];
  const isList = (t: string) => /^(?:[*+-]|\d+\.)\s+/.test(t);
  const isSpecial = (t: string) => !t || /^#{1,6}\s|^-{3,}$|^>|^!\[/.test(t) || isList(t);
  let i = 0;
  while (i < lines.length) {
    const t = lines[i].text.trim();
    if (!t || /^#{1,6}\s/.test(t) || /^-{3,}$/.test(t)) { i++; continue; }
    const embed = t.match(/^!\[([^\]]*)\]\(\s*([^\s)]+)(?:\s+"[^"]*")?\s*\)\s*$/);
    if (embed) {
      const next = lines[i + 1]?.text.trim();
      const hasCaption = !!next && /^[*_](?![*_\s])/.test(next) && !isList(next);
      const last = hasCaption ? i + 1 : i;
      units.push({
        kind: 'image', start: lines[i].start, end: lines[last].end, raw: text.slice(lines[i].start, lines[last].end),
        embed: { line: lines[i].text, alt: embed[1], url: embed[2], caption: hasCaption ? lines[i + 1].text : undefined },
      });
      i = last + 1;
      continue;
    }
    if (t.startsWith('>')) {
      let j = i;
      while (j + 1 < lines.length && lines[j + 1].text.trim().startsWith('>')) j++;
      // A citation line right under the quote ("— *[Title](…)*, [Page 5](…)") belongs to it.
      if (j + 1 < lines.length && /^[—–]\s/.test(lines[j + 1].text.trim())) j++;
      units.push({ kind: 'blockquote', start: lines[i].start, end: lines[j].end, raw: text.slice(lines[i].start, lines[j].end) });
      i = j + 1;
      continue;
    }
    if (isList(t)) {
      units.push({ kind: 'list', start: lines[i].start, end: lines[i].end, raw: lines[i].text });
      i++;
      continue;
    }
    let j = i;
    while (j + 1 < lines.length && !isSpecial(lines[j + 1].text.trim())) j++;
    units.push({ kind: 'prose', start: lines[i].start, end: lines[j].end, raw: text.slice(lines[i].start, lines[j].end) });
    i = j + 1;
  }
  return units;
}

const ABBREV = /(?:\b(?:Dr|Mr|Mrs|St|Sr|Jr|Fr|Br|vol|vols|no|pp?|ca|cf|ed|eds|fol|ff|ch|fig|viz|vs|i\.e|e\.g|c)|\b\p{Lu})\.$/u;

/**
 * Sentences of a unit as exact substrings (each keeps its trailing space).
 * A markdown link is never split, and an abbreviation ("Dr.", "p.", "J.") is
 * not a sentence end.
 */
export function sentences(raw: string): string[] {
  const out: string[] = [];
  let start = 0;
  let depth = 0;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (ch === '[' || ch === '(') depth++;
    else if ((ch === ']' || ch === ')') && depth > 0) depth--;
    if (depth > 0 || !/[.!?]/.test(ch)) continue;
    let k = i + 1;
    while (k < raw.length && /["”’)*_]/.test(raw[k])) k++;
    if (k >= raw.length || !/\s/.test(raw[k])) continue;
    if (ch === '.' && ABBREV.test(raw.slice(Math.max(0, i - 5), i + 1))) continue;
    let e = k;
    while (e < raw.length && /\s/.test(raw[e])) e++;
    if (e < raw.length && !/[\p{Lu}"“(*\[_\d]/u.test(raw[e])) continue;
    out.push(raw.slice(start, e));
    start = e;
    i = e - 1;
  }
  if (start < raw.length) out.push(raw.slice(start));
  return out;
}

function hasProperName(s: string): boolean {
  for (const sent of sentences(plainText(s))) {
    const toks = sent.trim().split(/\s+/).slice(1);
    if (toks.some(t => /^[("'“]?\p{Lu}\p{Ll}{2,}/u.test(t) && !/^[("'“]?(?:The|This|These|That|English|Latin|French|German|Greek|Hebrew|Arabic|Sanskrit|Dutch|Italian|Spanish)\b/u.test(t))) return true;
  }
  return false;
}

const INLINE_QUOTE = /(["“«])([^"“”«»\n]{3,500}?)(["”»])/g;

export function inlineQuotes(s: string): Array<{ full: string; inner: string }> {
  const out: Array<{ full: string; inner: string }> = [];
  // Quotes inside link text or URLs are titles, not quotations.
  const masked = s.replace(/\]\([^)]*\)/g, m => ' '.repeat(m.length));
  for (const m of masked.matchAll(INLINE_QUOTE)) {
    const full = s.slice(m.index!, m.index! + m[0].length);
    const inner = full.slice(1, -1);
    if (plainText(inner).trim().split(/\s+/).length >= 3) out.push({ full, inner });
  }
  return out;
}

const SKIP_PROSE = /^(?:Saved to your research notebook|You might|If you(?:'d| would) like|Would you like)/i;

// ── Citation attach ───────────────────────────────────────────────────

function shortTitle(t: string): string {
  const clean = t.replace(/\s+/g, ' ').trim();
  if (clean.length <= 70) return clean;
  const cut = clean.slice(0, 70);
  return `${cut.slice(0, cut.lastIndexOf(' ') > 30 ? cut.lastIndexOf(' ') : 70)}…`;
}

const escapeMd = (s: string) => s.replace(/([[\]])/g, '\\$1');

function citationFor(p: GroundingPage, base: string): string {
  return `*[${escapeMd(shortTitle(p.bookTitle))}](${base}/book/${p.bookSlug})*, [Page ${p.page}](${base}/book/${p.bookSlug}/page-number/${p.page})`;
}

/**
 * The support page a claim most plausibly came from, or null. Requires the
 * unit's distinctive words to overlap clearly AND at least one of its proper
 * names to be on that page — a long paragraph of common words otherwise
 * "matches" any page about the same topic.
 */
function bestPage(unit: string, pages: GroundingPage[], idx: SupportIndex): GroundingPage | null {
  const words = contentWords(plainText(unit));
  if (words.length < 4) return null;
  const names = new Set(
    (plainText(unit).match(/(?<=\S\s+)\p{Lu}[\p{L}]{3,}/gu) ?? []).flatMap(n => foldWords(n)),
  );
  let best: { p: GroundingPage; score: number; hits: number } | null = null;
  pages.forEach((p, i) => {
    const set = idx.pageSets[i];
    const hits = words.filter(w => set.has(w)).length;
    const score = hits / words.length;
    if (best && score <= best.score) return;
    const nameOnPage = [...names].some(n => set.has(n) || foldWords(p.bookTitle).includes(n));
    if (!nameOnPage) return;
    best = { p, score, hits };
  });
  const b = best as { p: GroundingPage; score: number; hits: number } | null;
  return b && b.hits >= 5 && b.score >= ATTACH_MIN_SCORE ? b.p : null;
}

/** Share of a claim's distinctive words that must be on the page to attach it. */
export const ATTACH_MIN_SCORE = 0.5;

// ── Captions ──────────────────────────────────────────────────────────

function captionFor(img: GroundingImage, base: string): string {
  const desc = (img.description || '').replace(/\s+/g, ' ').trim();
  const firstSentence = (desc.split(/(?<=[.!?])\s/)[0] ?? '').replace(/[.!?]$/, '');
  const what = firstSentence
    ? (firstSentence.length <= 140 ? firstSentence : `${firstSentence.slice(0, firstSentence.lastIndexOf(' ', 130))}…`)
    : (img.type ? img.type.charAt(0).toUpperCase() + img.type.slice(1) : 'Illustration');
  const book = img.bookSlug ?? img.bookId;
  if (book && img.page) {
    return `*${what} — [${escapeMd(shortTitle(img.bookTitle))}](${base}/book/${book}), [Page ${img.page}](${base}/book/${book}/page-number/${img.page})*`;
  }
  if (book) return `*${what} — [${escapeMd(shortTitle(img.bookTitle))}](${base}/book/${book})*`;
  return `*${what} — ${shortTitle(img.bookTitle)}${img.bookAuthor ? `, by ${img.bookAuthor}` : ''}*`;
}

function editDistance(a: string, b: string): number {
  const prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    let diag = prev[0];
    prev[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = prev[j];
      prev[j] = Math.min(prev[j] + 1, prev[j - 1] + 1, diag + (a[i - 1] === b[j - 1] ? 0 : 1));
      diag = tmp;
    }
  }
  return prev[b.length];
}

function captionProblem(
  caption: string,
  img: GroundingImage,
  topicNames: Set<string>,
  ownPageText: string,
): string | null {
  const linked = [...caption.matchAll(/(?<![\w.-])sourcelibrary\.org(?:\/es)?\/book\/([a-z0-9-]+)/g)].map(m => m[1]);
  const ownIds = new Set([img.bookSlug, img.bookId, ...(img.bookAliases ?? [])].filter(Boolean) as string[]);
  if (linked.some(s => !ownIds.has(s))) return 'links a different book';
  const capWords = new Set(foldWords(plainText(caption)));
  const titleWords = contentWords(img.bookTitle);
  const titleHits = titleWords.filter(w => capWords.has(w));
  const namesOwn = linked.some(s => ownIds.has(s)) || titleHits.length >= 2 || titleHits.some(w => w.length >= 6)
    || (titleWords.length > 0 && titleHits.length === titleWords.length);
  if (!namesOwn) return 'does not name its own book';
  const own = new Set(foldWords(`${img.bookTitle} ${img.bookAuthor ?? ''} ${img.description ?? ''} ${ownPageText}`));
  // Early-modern names have no fixed spelling (Rosenkreutz / Rosenkreuz /
  // Rosencreutz): a near spelling in the image's own record is the same name.
  const ownHas = (n: string) => own.has(n) || [...own].some(w => Math.abs(w.length - n.length) <= 2 && w[0] === n[0] && editDistance(w, n) <= (n.length >= 9 ? 2 : 1));
  const strangers = [...topicNames].filter(n => capWords.has(n) && !ownHas(n));
  if (strangers.length > 0) return `ties it to ${strangers.join(', ')}, which its own record never mentions`;
  return null;
}

// ── The pass ──────────────────────────────────────────────────────────

/**
 * The quoted words of a blockquote body, without the citation the model often
 * writes on the SAME line: `"…plugs the register…" — *[Journal](…)*, [Page 68](…)`.
 * Left in, the citation's words ("Journal", "Monconys", "Page") are checked as
 * part of the quotation and a faithful quote fails (measured: all 3 removals in
 * one run were this shape).
 */
export function blockquoteWords(body: string): string {
  const t = body.trim();
  const open = t.match(/^["“«]/)?.[0];
  if (open) {
    const close = open === '«' ? '»' : open === '“' ? '”' : '"';
    const end = t.lastIndexOf(close);
    if (end > 0) return t.slice(1, end);
  }
  // No enclosing quotation marks: cut at a dash that introduces a link.
  const cite = t.search(/\s[—–]{1,2}\s*\*?\[[^\]]*\]\(/);
  return cite > 0 ? t.slice(0, cite) : t;
}

/**
 * A removed blockquote leaves nothing behind (#7190). The italic note that
 * used to stand in its place ("A quotation stood here that I could not find…")
 * read to readers as the Librarian failing, and the sourcing footer already
 * says a statement was removed. Most removed quotes follow a lead-in ending in
 * a colon ("…describes it as follows:"); left as it is, that colon points at
 * nothing, so it becomes a full stop.
 */
const LEAD_IN_COLON = /:(\s*)$/;

/**
 * A sentence that only ANNOUNCES a quotation goes with the quotation (v3#249).
 * On 2026-11-13 a reader asked for Ficino's words on melancholy; both
 * blockquotes were on no page and were removed, and what was left read "Ficino
 * explains why scholars are particularly prone to this condition." and "He
 * describes the dual nature of this temperament.", each followed by the next
 * heading. A full stop on "he writes:" leaves the same thing: "he writes."
 *
 * An announcement names an act of saying and stops there: nothing after the
 * verb ("he writes"), a short indirect question ("explains why scholars…"), or
 * a short bare topic ("describes the dual nature of this temperament"). A
 * sentence that reports what was said ("says that…", "describes the furnace as
 * a tower") states something and stays, and so does one that cites a PAGE or
 * carries a quotation of its own. A link to the book alone does not make it a
 * claim: "In *[De Vita](…)*, he writes:" is the commonest lead-in there is.
 * "…is rendered as follows:" and a short colon line with no verb at all ("The
 * passage in full:") are announcements too.
 *
 * Read against the 49 distinct sentences that precede a blockquote in the
 * recorded answers of scripts/eval/librarian-grounding/results (2026-11-13):
 * were its quotation removed, 12 would go with it, 11 would keep their words
 * and lose the colon, and 26 would be left alone. None of the 12 says anything
 * beyond pointing at the quotation.
 */
const NOT_A_LETTER = String.raw`(?![\p{L}])`;
const SAYING_VERB = new RegExp(
  String.raw`(?<![\p{L}])(?:writes?|wrote|writing|says?|said|saying|states?|stated|stating|explains?|explained|explaining`
  + String.raw`|describes?|described|describing|notes?|noted|noting|observes?|observed|observing|declares?|declared|declaring`
  + String.raw`|remarks?|remarked|recounts?|recounted|reports?|reported|records?|recorded|tells?|told|warns?|warned`
  + String.raw`|advises?|advised|instructs?|instructed|teaches|taught|puts?\s+it|continues?|continued|concludes?|concluded|adds?|added|adding`
  + String.raw`|elaborates?|elaborated|details?|detailed|outlines?|outlined|summari[sz]e[sd]?|reads?|goes\s+on`
  + String.raw`|defines?|defined|quotes?|quoted|quoting|cites?|cited|citing|calls?|called|labels?|labell?ed|titled|entitled`
  + String.raw`|dice|dijo|escribe|escribi[oó]|explica|describe|se[nñ]ala|afirma|declara|observa|a[nñ]ade|advierte|relata)${NOT_A_LETTER}`,
  'giu',
);
const PAGE_LINK = /(?<![\w.-])sourcelibrary\.org(?:\/es)?\/book\/[a-z0-9-]+(?:\/page-number\/|\?page=)\d+/;
const POINTS_BELOW = /(?:as follows|the following(?:\s+\p{L}+)?|como sigue|lo siguiente)$/iu;
/** Past this many words after the verb, the sentence says enough to stand without the quotation. */
const ANNOUNCEMENT_MAX_WORDS_AFTER_VERB = 10;
/**
 * A sentence longer than this is never removed whole: it has clauses of its
 * own before it reaches "…; he writes:", and losing them costs more than a
 * full stop where the colon was. The longest real announcement read was 23.
 */
const ANNOUNCEMENT_MAX_WORDS = 30;
const INDIRECT_QUESTION = new RegExp(String.raw`^(?:why|how|what|where|when|whether|which|who|por\s+qu[eé]|c[oó]mo|qu[eé]|d[oó]nde|cu[aá]ndo)${NOT_A_LETTER}`, 'iu');
const STATES_SOMETHING = new RegExp(
  String.raw`(?<![\p{L}])(?:that|as|is|are|was|were|be|has|have|had|can|could|must|should|will|would|because|by|so|que|como|es|son|era|fue|porque)${NOT_A_LETTER}`,
  'iu',
);
/** A colon line this short with no verb of saying ("In his own words:") still only points at the quote. */
const BARE_LEAD_IN_MAX_WORDS = 6;

export function announcesQuotation(sentence: string): boolean {
  if (PAGE_LINK.test(sentence) || /["“«]/.test(sentence)) return false;
  const plain = plainText(sentence).replace(/^\s*(?:[*+-]|\d+\.)\s+/, '').trim().replace(/[.:!?…]+$/, '').trim();
  if (plain.split(/\s+/).length > ANNOUNCEMENT_MAX_WORDS) return false;
  if (POINTS_BELOW.test(plain)) return true;
  const verbs = [...plain.matchAll(SAYING_VERB)];
  const last = verbs[verbs.length - 1];
  if (!last) return LEAD_IN_COLON.test(sentence) && plain.split(/\s+/).length <= BARE_LEAD_IN_MAX_WORDS;
  const after = plain.slice((last.index ?? 0) + last[0].length).trim().replace(/^[,;]\s*/, '');
  if (after === '') return true;
  if (after.split(/\s+/).length > ANNOUNCEMENT_MAX_WORDS_AFTER_VERB) return false;
  return INDIRECT_QUESTION.test(after) || !STATES_SOMETHING.test(after);
}

/**
 * The opening and the answer start over on the same subject when their first
 * two distinctive words are the same ("Marsilio Ficino, the Florentine…" /
 * "Marsilio Ficino, the leading figure…"). Measured on stored answers in the
 * 30 days to 2026-11-13: 81 of 1,404 multi-round answers (5.8%), and every one
 * read was a true repeat. "In the…" / "In the…" does not count: the words
 * must be distinctive.
 */
function startsOver(opening: string, answer: string): boolean {
  const a = contentWords(plainText(opening)).slice(0, 2);
  const b = contentWords(plainText(answer)).slice(0, 2);
  return a.length === 2 && a[0] === b[0] && a[1] === b[1];
}
/** Below this much text after the opening, the opening may BE the answer and is left alone. */
const ANSWER_MIN_CHARS = 200;

/**
 * The reader asked for the model's OWN version of a text: modern English, an
 * adaptation, a paraphrase, a translation. That version is on no page by
 * construction, so the blockquote check below would delete exactly what was
 * asked for (2026-11-08: a reader asked three times for the Chemical Wedding's
 * bird song in modern English and got an empty heading, then a bare citation).
 * Such a blockquote is kept and loses its quote markers instead — the same
 * treatment an unsupported inline quote gets — so it no longer asserts that a
 * page says it. Every other unsupported blockquote is still removed.
 * "Translate", "adapt" and "simplify" count only when aimed at a text
 * ("translate this", "the adapted version"): "Who translated Ficino?" is a
 * question, not a request, and must not let an invented quote survive.
 */
const AT_A_TEXT = String.raw`\s+(?:it|this|that|these|them|the\s+\w+)`;
export const REWRITE_REQUEST = new RegExp(
  String.raw`\b(?:modern\w*\s+(?:english|language|spelling|prose|words|terms|idiom)|moderni[sz]\w*|rewrit\w*|re-writ\w*|rephras\w*|paraphras\w*|in\s+your\s+own\s+words|plain(?:er)?\s+english|simpl(?:e|er)\s+(?:english|language|words|terms)`
  + String.raw`|adapt(?:ed)?(?:\s+version|${AT_A_TEXT})|simplify${AT_A_TEXT}|translate${AT_A_TEXT}|translation\s+of\s+(?:it|this|that|these))`,
  'i',
);

/** A blockquote unit with its `>` markers removed, line structure kept. */
function unquoteBlock(raw: string): string {
  return raw.split('\n').map(l => l.replace(/^(\s*)>\s?/, '$1')).join('\n');
}

/**
 * A translated quotation as a paraphrase: the `>` markers go, and so do the
 * quotation marks around the words. The attribution line under it ("— *Title*,
 * Page 12") stays, so the reader still has the page. The attribution is as
 * often on the quotation's own line (`"…" — [Title](…), [Page 12](…)`) as under
 * it, so the closing mark is the last one on the line, followed by nothing or
 * by a dash, a bracket or a link.
 */
const OPENING_QUOTE = /^(\s*(?:\*{1,2}|_)?)["“«„]\s*/;
const CLOSING_QUOTE = /\s*["”»“]((?:\*{1,2}|_)?[.,;]?(?:\s*(?:[—–-]+|[([]|\*\[)[^"”»“]*)?\s*)$/;
export function unquoteTranslation(raw: string): string {
  const lines = unquoteBlock(raw).split('\n');
  const isWords = (l: string) => l.trim() !== '' && !/^\s*[—–]/.test(l);
  const first = lines.findIndex(isWords);
  let last = -1;
  lines.forEach((l, i) => { if (isWords(l)) last = i; });
  if (first === -1) return lines.join('\n');
  if (OPENING_QUOTE.test(lines[first]) && CLOSING_QUOTE.test(lines[last])) {
    lines[first] = lines[first].replace(OPENING_QUOTE, '$1');
    lines[last] = lines[last].replace(CLOSING_QUOTE, '$1');
  }
  return lines.join('\n');
}

export function groundAnswer(input: GroundingInput): { edits: GroundingEdit[]; report: GroundingReport } {
  const { text, pages, siteBase } = input;
  const report: GroundingReport = {
    checkable: input.supportLoaded, claimUnits: 0, attached: 0, uncitedLeft: 0, quotesChecked: 0, quotesUnquoted: 0,
    blockquotesRemoved: 0, blockquotesUnquoted: 0, quantitiesChecked: 0, sentencesDropped: 0, captionsChecked: 0, captionsRewritten: 0, details: [],
  };
  const edits: GroundingEdit[] = [];
  const idx = buildIndex(pages, `${input.extraSupport ?? ''}\n${input.question}`);
  const imagesByUrl = new Map(input.images.map(img => [img.url, img]));
  const pageByKey = new Map(pages.map(p => [`${p.bookId}:${p.page}`, p]));
  const topicNames = new Set((input.question.match(/(?<=\s)\p{Lu}[\p{L}]{3,}/gu) ?? []).flatMap(n => foldWords(n)));
  const units = answerUnits(text);

  // What happens to each blockquote, decided before the pass so the paragraph
  // that introduces a removed quotation is repaired in its own single edit.
  const quoteFate = new Map<number, { quote: string; fate: 'keep' | 'remove' | 'unquote' | 'translated' }>();
  if (report.checkable) {
    units.forEach((u, i) => {
      if (u.kind !== 'blockquote') return;
      const body = u.raw.split('\n')
        .map(l => l.trim().replace(/^>\s?/, ''))
        // A citation line under the quote ("— *[Book](…)*, Page 45"). The model
        // also writes it with a doubled dash ("—— Theatrum Chemicum Britannicum,
        // Page 396"); before that counted, the citation itself was judged as a
        // quotation and removed (4 in the 30 days to 2026-11-26).
        .filter(l => !/^[—–]{1,2}\s/.test(l.trim()))
        .join(' ');
      const quote = plainText(blockquoteWords(body)).replace(/^[\s"“”«»]+|[\s"“”«»]+$/g, '').trim();
      if (quote.split(/\s+/).length < 3 || !isMostlyLatin(quote)) return;
      const supported = checkQuote(quote, idx) !== 'unsupported';
      quoteFate.set(i, {
        quote,
        fate: supported ? 'keep'
          : REWRITE_REQUEST.test(input.question) ? 'unquote'
          : inAnotherLanguageThanPages(quote, idx) ? 'translated'
          : 'remove',
      });
    });
  }
  // A paragraph or list item whose quotations were ALL removed — every
  // blockquote directly under it, with nothing but blank lines between — has
  // its last sentence repaired. One kept quote and it still introduces something.
  const leadInFix = new Map<number, 'sentence' | 'colon'>();
  units.forEach((u, i) => {
    if (u.kind !== 'prose' && u.kind !== 'list') return;
    let j = i + 1;
    while (units[j]?.kind === 'blockquote' && !text.slice(units[j - 1].end, units[j].start).trim()) {
      if (quoteFate.get(j)?.fate !== 'remove') return;
      j++;
    }
    if (j === i + 1) return;
    const all = sentences(u.raw);
    if (announcesQuotation(all[all.length - 1] ?? '')) leadInFix.set(i, 'sentence');
    else if (LEAD_IN_COLON.test(u.raw)) leadInFix.set(i, 'colon');
  });
  // The opening written before the first search, when the answer starts over.
  const openingEnd = input.openingEnd ?? 0;
  const openingUnits = new Set<number>();
  if (openingEnd > 0 && text.length - openingEnd >= ANSWER_MIN_CHARS) {
    const before = units.filter(u => u.end <= openingEnd);
    const first = units.find(u => u.start >= openingEnd && u.kind === 'prose');
    if (before.length > 0 && before.every(u => u.kind === 'prose') && first && startsOver(before[0].raw, first.raw)) {
      before.forEach(u => openingUnits.add(units.indexOf(u)));
      report.openingRemoved = true;
      report.details.push(`opening removed, the answer starts over: ${plainText(before[0].raw).slice(0, 120)}`);
    }
  }
  /** Units removed whole: a heading with nothing else under it goes with them. */
  const gone = new Set<number>();

  units.forEach((u, i) => {
    // Remove a whole unit together with the blank line after it.
    const removal = (): GroundingEdit['find'] => {
      gone.add(i);
      const after = text.slice(u.end).match(/^\n+/)?.[0] ?? '';
      return text.slice(u.start, u.end) + after;
    };

    if (openingUnits.has(i)) {
      edits.push({ find: removal(), replace: '', at: u.start, reasons: ['repeated_opening'] });
      return;
    }

    if (u.kind === 'image') {
      const e = u.embed!;
      const img = imagesByUrl.get(e.url);
      if (!img) return; // a prior-turn image or unknown: nothing to check it against
      report.captionsChecked++;
      const caption = `${e.alt} ${e.caption ?? ''}`;
      const own = img.bookId && img.page ? pageByKey.get(`${img.bookId}:${img.page}`)?.text ?? '' : '';
      const problem = e.caption ? captionProblem(caption, img, topicNames, own) : 'has no caption';
      if (!problem) return;
      const alt = shortTitle(img.description?.split(/(?<=[.!?])\s/)[0]?.replace(/[.!?]$/, '') || img.bookTitle).replace(/[[\]]/g, '');
      const newEmbed = e.line.replace(`![${e.alt}]`, `![${alt}]`);
      edits.push({ find: u.raw, replace: `${newEmbed}\n${captionFor(img, siteBase)}`, at: u.start, reasons: ['caption'] });
      report.captionsRewritten++;
      report.details.push(`caption ${problem}: ${plainText(caption).slice(0, 120)}`);
      return;
    }

    if (!report.checkable) return;

    if (u.kind === 'blockquote') {
      const decided = quoteFate.get(i);
      if (!decided) return;
      report.quotesChecked++;
      if (decided.fate === 'keep') return;
      if (decided.fate === 'unquote') {
        edits.push({ find: u.raw, replace: unquoteBlock(u.raw), at: u.start, reasons: ['requested_rewrite'] });
        report.blockquotesUnquoted++;
        report.details.push(`blockquote kept as the requested rewrite, unquoted: ${decided.quote.slice(0, 120)}`);
        return;
      }
      if (decided.fate === 'translated') {
        edits.push({ find: u.raw, replace: unquoteTranslation(u.raw), at: u.start, reasons: ['translated_quote'] });
        report.blockquotesTranslated = (report.blockquotesTranslated ?? 0) + 1;
        report.details.push(`blockquote in another language than the pages, kept as a paraphrase: ${decided.quote.slice(0, 120)}`);
        return;
      }
      edits.push({ find: removal(), replace: '', at: u.start, reasons: ['drop_blockquote'] });
      report.blockquotesRemoved++;
      report.details.push(`blockquote not on any page read: ${decided.quote.slice(0, 120)}`);
      return;
    }

    // Prose paragraph or list item.
    const plainStart = plainText(u.raw).replace(/^\s*(?:[*+-]|\d+\.)\s+/, '').trim();
    // A closing suggestion is not judged, but it can still introduce a quote that was removed.
    const skipChecks = SKIP_PROSE.test(plainStart);
    if (skipChecks && !leadInFix.has(i)) return;
    let next = u.raw;
    const reasons = new Set<GroundingEditReason>();
    const marker = u.kind === 'list' ? (u.raw.match(/^\s*(?:[*+-]|\d+\.)\s+(?:\*\*[^*]+\*\*:?\s*)?/)?.[0] ?? '') : '';

    // 0. The quotation this unit introduced was removed: its announcement goes
    //    with it, or the colon that pointed at it becomes a full stop.
    const fix = leadInFix.get(i);
    if (fix === 'sentence') {
      const all = sentences(next);
      report.leadInsRemoved = (report.leadInsRemoved ?? 0) + 1;
      report.details.push(`lead-in removed with its quotation: ${plainText(all[all.length - 1]).trim().slice(0, 120)}`);
      next = all.slice(0, -1).join('').replace(/\s+$/, '');
      // Nothing left but the list marker / bold lead-in → the unit goes.
      if (!plainText(next.slice(marker.length)).trim()) {
        edits.push({ find: removal(), replace: '', at: u.start, reasons: ['drop_blockquote'] });
        return;
      }
      reasons.add('drop_blockquote');
    } else if (fix === 'colon') {
      next = next.replace(LEAD_IN_COLON, '.$1');
      reasons.add('drop_blockquote');
    }
    if (skipChecks) {
      if (next !== u.raw) edits.push({ find: u.raw, replace: next, at: u.start, reasons: [...reasons] });
      return;
    }

    // 1. Quantities: drop the sentence that carries an unsupported one.
    const kept: string[] = [];
    for (const s of sentences(next)) {
      const qs = quantitiesIn(s);
      report.quantitiesChecked += qs.length;
      const bad = qs.filter(q => !numberSupported(q, idx));
      if (bad.length > 0) {
        report.sentencesDropped++;
        reasons.add('drop_sentence');
        report.details.push(`dropped (${bad.join(', ')} not on any page read): ${plainText(s).trim().slice(0, 140)}`);
        continue;
      }
      kept.push(s);
    }
    if (reasons.has('drop_sentence') && !BOOK_LINK.test(u.raw) && !bestPage(u.raw, pages, idx)) {
      // The paragraph cites nothing, no page matches it, and the number it was
      // built around came from nowhere: what is left would hang on a sentence
      // that is gone ("The first eight are…"). It goes whole.
      edits.push({ find: removal(), replace: '', at: u.start, reasons: ['drop_sentence'] });
      return;
    }
    if (reasons.has('drop_sentence')) {
      next = kept.join('').replace(/\s+$/, '');
      // Nothing left but the list marker / bold lead-in → the unit goes.
      if (!plainText(next.slice(marker.length)).trim()) {
        edits.push({ find: removal(), replace: '', at: u.start, reasons: ['drop_sentence'] });
        return;
      }
      if (u.kind === 'list' && marker && !next.startsWith(marker.trim().slice(0, 1))) next = marker + next.trimStart();
    }

    // 2. Inline quotes: unsupported → keep the words, lose the quotation marks.
    for (const q of inlineQuotes(next)) {
      const inner = plainText(q.inner);
      if (!isMostlyLatin(inner)) continue;
      report.quotesChecked++;
      if (checkQuote(inner, idx) !== 'unsupported') continue;
      next = next.replace(q.full, () => q.inner);
      reasons.add('unquote');
      report.quotesUnquoted++;
      report.details.push(`unquoted (not on any page read): ${inner.slice(0, 120)}`);
    }

    // 3. Uncited claim → attach the page it came from, when one clearly matches.
    const p = plainText(next);
    const factual = inlineQuotes(next).length > 0 || /\d/.test(p) || hasProperName(next);
    if (factual) {
      report.claimUnits++;
      // A lead-in ("He noted:") introduces what follows — a quote or a list
      // that carries its own citations. A link wedged before its colon reads
      // as noise, so it is left alone (and stays counted as uncited).
      const leadIn = /:\s*$/.test(next);
      if (!BOOK_LINK.test(next) && !leadIn) {
        const page = bestPage(next, pages, idx);
        if (page) {
          const m = next.match(/^([\s\S]*?)([.!?:;]?)(\s*)$/)!;
          next = `${m[1]} — ${citationFor(page, siteBase)}${m[2] || '.'}${m[3]}`;
          reasons.add('attach_citation');
          report.attached++;
        } else {
          report.uncitedLeft++;
        }
      }
    }

    if (next !== u.raw) edits.push({ find: u.raw, replace: next, at: u.start, reasons: [...reasons] });
  });

  // A heading left with nothing under it goes too: every paragraph, list item
  // and quotation between it and the next heading (or rule, or the end) was
  // removed above. A heading the model itself left empty is not touched.
  if (gone.size > 0) {
    const breaks = [...text.matchAll(/^(?:#{1,6}\s.*|-{3,}\s*)$/gm)].map(m => ({ at: m.index ?? 0, line: m[0] }));
    breaks.forEach((h, k) => {
      if (!h.line.startsWith('#')) return;
      const sectionEnd = breaks[k + 1]?.at ?? text.length;
      const under = units.map((u, i) => ({ u, i })).filter(({ u }) => u.start > h.at && u.start < sectionEnd);
      if (under.length === 0 || !under.every(({ i }) => gone.has(i))) return;
      const after = text.slice(h.at + h.line.length).match(/^\n+/)?.[0] ?? '';
      edits.push({ find: h.line + after, replace: '', at: h.at, reasons: ['drop_blockquote'] });
      report.headingsRemoved = (report.headingsRemoved ?? 0) + 1;
      report.details.push(`heading removed with everything under it: ${h.line.slice(0, 120)}`);
    });
    edits.sort((a, b) => a.at - b.at);
  }

  return { edits, report };
}
