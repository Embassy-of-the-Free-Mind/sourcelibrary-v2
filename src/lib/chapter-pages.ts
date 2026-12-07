/**
 * Chapter pages: one indexable page per chapter of a translated book (#1096, from #103).
 *
 * PRIOR ART: src/lib/book-opening-passage.ts — picks one paragraph of a book's own words for its front
 * page, inside the free sample; this module reuses its paragraph and sentence-cut rules and adds what a
 * chapter needs: which chapters earn a page, the URL, and a quotation rule for pages outside the free
 * sample. src/lib/chapter-text.ts (computeEndPages) — chapter spans; src/lib/chapter-checks.ts — the
 * mechanical checks whose flags keep a chapter off this surface. src/lib/book-seo.ts — the book page's
 * <title>/description rules (original title first); a chapter page leads with the chapter instead.
 *
 * WHY. Searchers type topics ("on the philosophers' stone"), not our catalogue titles. A translated
 * book's chapter headings are those topics, and until now they lived only in a collapsed dropdown with
 * no URL. A chapter page gives each one an address Google can rank, and sends the reader into the book.
 *
 * WHICH CHAPTERS. A page is only worth having when its title names a topic and the text behind it is
 * ours to show: the book is live, not held, not a partner's (tenant) book, translated (≥90% of pages),
 * not an English original; the chapter is a level 1-2 entry with an English title that is more than a
 * number ("Chapter III" alone ranks for nothing), runs at least two pages, and no numbering gap flags it.
 * At most MAX_CHAPTER_PAGES_PER_BOOK per book, which also bounds a sitemap chunk.
 *
 * THE METER (src/lib/free-preview.ts). A chapter page must not be a door around the free sample. It shows
 * one paragraph, cut at a sentence end, at most CHAPTER_EXCERPT_MAX_CHARS, from the chapter's first
 * pages: a quotation, the way a catalogue or a search engine quotes a book. From a page OUTSIDE the free
 * sample of a chapter shorter than EXCERPT_GATED_MIN_SPAN pages the quotation is held to
 * CHAPTER_EXCERPT_SHORT_GATED_CHARS, so it stays a small part of the chapter and the rest stays behind the
 * sign-in. (A first version gave such chapters no excerpt at all; by eye, 2026-11-26, that left a page
 * with a title and links and none of the book's words, which is the thin page this route exists to fix.) Every client gets
 * the same HTML (no cloaking), and every reader link lands on the reader's own meter.
 */
import type { Db } from 'mongodb';
import type { Chapter, Page } from '@/lib/types';
import { checkChapters } from '@/lib/chapter-checks';
import { computeEndPages } from '@/lib/chapter-text';
import { resolveQuoteText } from '@/lib/quote-text';
import { isReaderListedPage, readerPageListFilter } from '@/lib/reader-pages';
import { isPageFree } from '@/lib/free-preview';
import { isEnglishOriginalPage } from '@/lib/english-page-language';
import { isEnglishBook } from '@/lib/translation-pane-state';
import {
  cutAtSentence, passageParagraph, PASSAGE_SKIP_PAGE_TYPES, OPENING_PASSAGE_PAGE_PROJECTION,
} from '@/lib/book-opening-passage';

export const MAX_CHAPTER_PAGES_PER_BOOK = 200;
/** Books per sitemap chunk: 250 × 200 = 50,000 URLs, the protocol's limit per file. */
export const CHAPTER_BOOKS_PER_CHUNK = 250;
export const CHAPTER_SITEMAP_CHUNK_OFFSET = 4000;
export const CHAPTER_EXCERPT_MAX_CHARS = 1000;
/** Cap for a quotation from a gated page of a short chapter (see THE METER above). */
export const CHAPTER_EXCERPT_SHORT_GATED_CHARS = 500;
/** A chapter's opening passage is looked for on its first this-many pages only. */
export const EXCERPT_SCAN_PAGES = 3;
/** Minimum chapter length (pages) before an excerpt may come from a page outside the free sample. */
export const EXCERPT_GATED_MIN_SPAN = 4;
export const MIN_TRANSLATED_SHARE = 0.9;
/** The reader-page list on a chapter page stops here; a longer chapter links on into the reader. */
export const CHAPTER_PAGE_LIST_MAX = 200;

/**
 * Books that can have chapter pages, as a Mongo filter (the sitemap counts and pages these; the route
 * re-checks each book with `bookHasChapterPages`, so the two cannot disagree about a book that is shown).
 */
export const CHAPTER_SITEMAP_BOOK_FILTER = {
  visible: true,
  slug: { $exists: true, $ne: null },
  pages_count: { $gt: 0 },
  'chapters.0': { $exists: true },
  'pipeline_auto.hold': { $exists: false },
  tenantId: { $in: [null, ''] },
  $expr: { $gte: ['$pages_translated', { $multiply: ['$pages_count', MIN_TRANSLATED_SHARE] }] },
} as const;

/** The book fields `selectChapterPages` reads (the sitemap's projection). */
export const CHAPTER_SELECT_PROJECTION = {
  _id: 0, id: 1, slug: 1, language: 1, pages_count: 1, pages_translated: 1, visible: 1, tenantId: 1,
  chapters: 1, needs_splitting: 1, split_completed: 1, 'pipeline_auto.hold': 1,
} as const;

/** The book fields a chapter page reads. */
export const CHAPTER_BOOK_PROJECTION = {
  ...CHAPTER_SELECT_PROJECTION,
  title: 1, display_title: 1, author: 1, published: 1, year: 1, original_language: 1, field_provenance: 1,
  'index.sectionSummaries': 1,
} as const;

export interface ChapterBook {
  id: string;
  slug?: string | null;
  visible?: boolean | null;
  tenantId?: string | null;
  language?: string | null;
  pages_count?: number | null;
  pages_translated?: number | null;
  needs_splitting?: boolean;
  split_completed?: boolean;
  chapters?: Chapter[] | null;
  pipeline_auto?: { hold?: unknown } | null;
}

export interface ChapterPageEntry {
  /** 1-based position in the book's stored chapter list (the URL's number). */
  n: number;
  chapter: Chapter;
  /** English title shown and slugged. */
  titleEn: string;
  startPage: number;
  endPage: number;
  slug: string;
  path: string;
}

/** Does this book get chapter pages at all? */
export function bookHasChapterPages(book: ChapterBook | null | undefined): boolean {
  if (!book || book.visible !== true || !book.slug) return false;
  if (book.tenantId) return false;
  if (book.pipeline_auto && book.pipeline_auto.hold != null) return false;
  if (book.needs_splitting === true && book.split_completed !== true) return false;
  const pc = book.pages_count || 0;
  if (pc <= 0 || !Array.isArray(book.chapters) || book.chapters.length === 0) return false;
  if ((book.pages_translated || 0) < pc * MIN_TRANSLATED_SHARE) return false;
  // An English edition has no translation to quote: its "translation" is a model's rewording.
  if (isEnglishBook(book.language)) return false;
  return true;
}

/** URL-safe slug of an English chapter title; ASCII only, at most 80 characters, cut at a hyphen. */
export function chapterTitleSlug(title: string): string {
  const s = title
    .normalize('NFKD').replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/['’]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  if (s.length <= 80) return s;
  const cut = s.slice(0, 81);
  const dash = cut.lastIndexOf('-');
  return (dash > 20 ? cut.slice(0, dash) : s.slice(0, 80)).replace(/-+$/, '');
}

export function chapterPath(bookSlug: string, n: number, titleSlug: string): string {
  return `/book/${bookSlug}/chapter/${titleSlug ? `${n}-${titleSlug}` : n}`;
}

/** `12-on-the-stone` → { n: 12, slug: 'on-the-stone' }; null when the segment does not start with a number. */
export function parseChapterParam(param: string): { n: number; slug: string } | null {
  let p = param;
  try { p = decodeURIComponent(param); } catch { /* keep raw */ }
  const m = p.match(/^(\d{1,4})(?:-(.*))?$/);
  if (!m) return null;
  const n = parseInt(m[1], 10);
  return n >= 1 ? { n, slug: (m[2] || '').toLowerCase() } : null;
}

// Words that name a division, not a topic. A title made only of these and a number is generic.
const DIVISION_WORDS = new Set([
  'book', 'books', 'chapter', 'chapters', 'chap', 'ch', 'caput', 'cap', 'capitulum', 'part', 'parts', 'section',
  'sect', 'liber', 'lib', 'article', 'art', 'lecture', 'question', 'quaestio', 'canto', 'tractate', 'tractatus',
  'treatise', 'tract', 'sermon', 'letter', 'epistle', 'psalm', 'volume', 'vol', 'tome', 'distinction', 'dist',
  'lesson', 'discourse', 'preface', 'introduction', 'contents', 'table', 'index', 'dedication', 'errata',
  'title', 'page', 'conclusion', 'appendix', 'notes', 'note', 'epilogue', 'prologue', 'foreword', 'continued',
  'first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh', 'eighth', 'ninth', 'tenth', 'eleventh',
  'twelfth', 'last', 'the', 'and', 'of', 'to', 'reader', 'author', 'chapitre', 'kapitel', 'buch', 'livre',
  'capitolo', 'libro', 'capitulo', 'untitled', 'folio', 'leaf', 'plate', 'figure', 'fig', 'edition',
  'editions', 'readers', 'translator', 'translators', 'printer', 'publisher', 'approbation', 'privilege',
]);
const ROMAN = /^[ivxlcdm]+$/;

/** Does this English title name a topic, or only a division ("Chapter III", "Book the Second", "Preface")? */
export function isTopicalChapterTitle(title: string | null | undefined): boolean {
  if (!title) return false;
  const words = title.toLowerCase().replace(/[*_#]/g, ' ').match(/[a-z]+/g) || [];
  const topical = words.filter((w) => w.length >= 3 && !DIVISION_WORDS.has(w) && !ROMAN.test(w));
  return topical.length >= 1;
}

/**
 * The chapters of a book that get a page, in list order. Pure: takes the stored list as it is (spans
 * computed here, checks run here) so a list saved before either existed is judged the same way.
 */
export function selectChapterPages(book: ChapterBook): ChapterPageEntry[] {
  if (!bookHasChapterPages(book) || !book.slug) return [];
  const pc = book.pages_count || 0;
  // computeEndPages needs page order and mutates; work on a sorted copy that remembers list positions.
  const indexed = (book.chapters || [])
    .map((c, i) => ({ c: { ...c }, i }))
    .filter((x) => x.c && typeof x.c.pageNumber === 'number' && x.c.pageNumber >= 1 && x.c.pageNumber <= pc)
    .sort((a, b) => a.c.pageNumber - b.c.pageNumber || a.i - b.i);
  const sorted = indexed.map((x) => x.c);
  computeEndPages(sorted, pc);
  const checked = checkChapters(sorted).chapters;
  const out: ChapterPageEntry[] = [];
  const seen = new Set<string>();
  for (let k = 0; k < checked.length && out.length < MAX_CHAPTER_PAGES_PER_BOOK; k++) {
    const c = checked[k];
    const level = c.level ?? 1;
    if (level > 2) continue;
    // A numbering gap is a near-certain misread heading at that spot. A long span is only suspicious
    // (the last chapter often runs on into the end matter): it keeps its page.
    if (c.flags?.includes('numbering-gap')) continue;
    const titleEn = (c.titleEn || '').replace(/\s+/g, ' ').trim();
    if (!isTopicalChapterTitle(titleEn)) continue;
    const endPage = Math.min(pc, Math.max(c.pageNumber, c.endPage ?? c.pageNumber));
    if (endPage - c.pageNumber + 1 < 2) continue;
    const slug = chapterTitleSlug(titleEn);
    if (!slug || seen.has(slug)) continue; // two chapters with one title would compete for one query
    seen.add(slug);
    const n = indexed[k].i + 1;
    out.push({ n, chapter: book.chapters![indexed[k].i], titleEn, startPage: c.pageNumber, endPage, slug, path: chapterPath(book.slug, n, slug) });
  }
  return out;
}

/**
 * Which page a URL segment names. `redirect` is set when the number or slug is stale (the canonical
 * path differs); null when no chapter page matches.
 */
export function resolveChapterParam(
  entries: readonly ChapterPageEntry[],
  param: string,
): { entry: ChapterPageEntry; redirect: boolean } | null {
  const parsed = parseChapterParam(param);
  if (!parsed) return null;
  const byN = entries.find((e) => e.n === parsed.n);
  if (byN && byN.slug === parsed.slug) return { entry: byN, redirect: false };
  // A re-extracted list moves numbers; the title is the stabler key.
  if (parsed.slug) {
    const bySlug = entries.find((e) => e.slug === parsed.slug);
    if (bySlug) return { entry: bySlug, redirect: true };
  }
  // A bare number, or a retitled chapter at the same position.
  if (byN) return { entry: byN, redirect: true };
  return null;
}

/** Strip a trailing life-date parenthetical from a byline ("Ripley (1415-1490)" → "Ripley"). */
function cleanByline(name?: string | null): string {
  return (name || '').replace(/\s*\([^)]*\d[^)]*\)\s*$/, '').replace(/^\[|\]$/g, '').trim();
}

function headOf(title: string, max: number): string {
  const t = title.replace(/\s+/g, ' ').trim();
  if (t.length <= max) return t;
  for (const sep of [': ', ' : ', '; ', ', ', ' (']) {
    const i = t.indexOf(sep);
    if (i > 12 && i <= max) return t.slice(0, i).trim();
  }
  const cut = t.slice(0, max);
  const sp = cut.lastIndexOf(' ');
  return (sp > 12 ? cut.slice(0, sp) : cut).replace(/[.,;:\s]+$/, '').trim();
}

const CHAPTER_TITLE_MAX = 90;

/**
 * "<chapter> — <Author>, <English book title> (<year>)", shortened by length: the book title to its
 * head, then the year, then the book title. The chapter title is never cut first: it is the query.
 */
export function buildChapterSeoTitle(input: {
  chapterTitle: string; author?: string | null; bookTitle: string; year?: string | null;
}): string {
  const ch = headOf(input.chapterTitle, 70);
  const author = cleanByline(input.author);
  const yr = input.year ? ` (${input.year})` : '';
  // "Quintilian, Quintilian, Institutes of Oratory" (by eye, 2026-11-26): no author when the title names them.
  const named = !!author && input.bookTitle.toLowerCase().includes(author.toLowerCase());
  const who = author && !named ? `${author}, ` : '';
  const variants = [
    `${ch} — ${who}${input.bookTitle.trim()}${yr}`,
    `${ch} — ${who}${headOf(input.bookTitle, 40)}${yr}`,
    `${ch} — ${who}${headOf(input.bookTitle, 40)}`,
    author ? `${ch} — ${author}${yr}` : `${ch} — ${headOf(input.bookTitle, 40)}`,
  ];
  return variants.find((v) => v.length <= CHAPTER_TITLE_MAX) ?? ch;
}

/** Meta description: the chapter's opening words when there are any, else a plain description. */
export function buildChapterDescription(input: {
  excerpt?: string | null; chapterTitle: string; author?: string | null; bookTitle: string;
  startPage: number; endPage: number;
}): string {
  const max = 155;
  const author = cleanByline(input.author);
  const base = input.excerpt?.trim()
    || `${input.chapterTitle}, pages ${input.startPage}–${input.endPage} of ${input.bookTitle}${author ? ` by ${author}` : ''}, in English translation.`;
  const t = base.replace(/\s+/g, ' ').trim();
  if (t.length <= max) return t;
  const cut = t.slice(0, max - 1);
  const sp = cut.lastIndexOf(' ');
  return (sp > 40 ? cut.slice(0, sp) : cut).replace(/[.,;:\s]+$/, '') + '…';
}

/** How long a quotation from page `pageNumber` of a chapter `span` pages long may be. */
export function excerptMaxChars(
  page: { page_number?: number | null; seo_indexable?: boolean },
  pagesCount: number,
  span: number,
): number {
  if (isPageFree(page, pagesCount) || span >= EXCERPT_GATED_MIN_SPAN) return CHAPTER_EXCERPT_MAX_CHARS;
  return CHAPTER_EXCERPT_SHORT_GATED_CHARS;
}

export interface ChapterExcerpt {
  text: string;
  truncated: boolean;
  pageId: string;
  pageNumber: number;
  page: Pick<Page, 'ocr' | 'translation' | 'split_from'>;
}

/**
 * The chapter's opening passage from the pages given (page order), or null. Pure. Same paragraph rules
 * as the front page's passage (book-opening-passage.ts); the length rule is `excerptMaxChars` instead
 * of the free sample alone, and only the chapter's first EXCERPT_SCAN_PAGES pages are read.
 */
export function pickChapterExcerpt(
  pages: readonly Page[],
  book: ChapterBook,
  entry: Pick<ChapterPageEntry, 'startPage' | 'endPage'>,
  { warnedPages }: { warnedPages?: Readonly<Record<number, unknown>> } = {},
): ChapterExcerpt | null {
  const pc = book.pages_count || 0;
  if (!bookHasChapterPages(book)) return null;
  const span = entry.endPage - entry.startPage + 1;
  const last = Math.min(entry.endPage, entry.startPage + EXCERPT_SCAN_PAGES - 1);
  for (const page of pages) {
    if (!page?.id || typeof page.page_number !== 'number') continue;
    if (page.page_number < entry.startPage || page.page_number > last) continue;
    if (!isReaderListedPage(page)) continue;
    if (page.page_type && PASSAGE_SKIP_PAGE_TYPES.has(page.page_type)) continue;
    if (page.ocr?.unreadable) continue;
    if (warnedPages && warnedPages[page.page_number]) continue;
    if (isEnglishOriginalPage(page.ocr?.data)) continue;
    const quotable = resolveQuoteText(page, book.id, 'en', { mark: false, book });
    if (!quotable || quotable.source !== 'translation' || quotable.lang !== 'en') continue;
    for (const raw of quotable.text.split(/\n\s*\n/)) {
      const para = passageParagraph(raw);
      if (!para) continue;
      const cut = cutAtSentence(para, excerptMaxChars(page, pc, span));
      if (!cut) continue;
      return { ...cut, pageId: page.id, pageNumber: page.page_number, page: { ocr: page.ocr, translation: page.translation, split_from: page.split_from } };
    }
  }
  return null;
}

export interface ChapterReaderPage { id: string; page_number: number; printed_page?: string | number | null }

/**
 * The pages a chapter page needs: the reader-listed pages of the chapter (ids for links, capped) and
 * the translated candidates for the excerpt. Two indexed range reads on {book_id, page_number}.
 * Throws on a failed read: the route lets ISR keep the last good render rather than cache a page
 * with no list (rendering-and-seo.md, "a frozen page").
 */
export async function loadChapterPages(
  db: Db,
  bookId: string,
  entry: Pick<ChapterPageEntry, 'startPage' | 'endPage'>,
): Promise<{ list: ChapterReaderPage[]; candidates: Page[] }> {
  const filter = readerPageListFilter(bookId);
  const scanEnd = Math.min(entry.endPage, entry.startPage + EXCERPT_SCAN_PAGES - 1);
  const [list, candidates] = await Promise.all([
    db.collection('pages')
      .find(
        { ...filter, page_number: { $gte: entry.startPage, $lte: entry.endPage } },
        { projection: { _id: 0, id: 1, page_number: 1, printed_page: 1, page_type: 1, repeat_of: 1, split_from: 1 } },
      )
      .sort({ page_number: 1 })
      .limit(CHAPTER_PAGE_LIST_MAX)
      .maxTimeMS(5000)
      .toArray(),
    db.collection('pages')
      .find(
        { ...filter, page_number: { $gte: entry.startPage, $lte: scanEnd }, 'translation.data': { $exists: true, $ne: '' } },
        { projection: OPENING_PASSAGE_PAGE_PROJECTION },
      )
      .sort({ page_number: 1 })
      .limit(EXCERPT_SCAN_PAGES * 2)
      .maxTimeMS(5000)
      .toArray(),
  ]);
  return {
    list: (list as unknown as ChapterReaderPage[]).filter((p) => isReaderListedPage(p)),
    candidates: candidates as unknown as Page[],
  };
}

/**
 * The fields the book page's (possibly catalogue-mirror) document may lack, read from Mongo, so the
 * contents list links only chapter pages that will render. Fails closed: on error, no links.
 */
export async function loadChapterGate(db: Db, bookId: string): Promise<{ held: boolean; tenantId: string | null } | null> {
  try {
    const row = await db.collection('books').findOne(
      { id: bookId },
      { projection: { _id: 0, tenantId: 1, 'pipeline_auto.hold': 1 }, maxTimeMS: 3000 },
    );
    if (!row) return null;
    return { held: (row as { pipeline_auto?: { hold?: unknown } }).pipeline_auto?.hold != null, tenantId: (row.tenantId as string) || null };
  } catch (err) {
    console.error(`[chapter-pages] gate read failed for ${bookId}:`, (err as Error).message);
    return null;
  }
}

/** The chapter's own section summary (index.sectionSummaries), only when it covers the same pages. */
export function matchSectionSummary(
  sections: ReadonlyArray<{ startPage?: number; endPage?: number; summary?: string }> | null | undefined,
  entry: Pick<ChapterPageEntry, 'startPage' | 'endPage'>,
): string | null {
  if (!Array.isArray(sections)) return null;
  const s = sections.find((x) => x?.startPage === entry.startPage && Math.abs((x.endPage ?? -99) - entry.endPage) <= 1);
  const text = s?.summary?.replace(/\s+/g, ' ').trim();
  if (!text || text.length < 40) return null;
  const cut = cutAtSentence(text, 500);
  return cut ? cut.text : text.length <= 500 ? text : null;
}

/** schema.org graph for a chapter page: the Chapter, the Book it is part of, and breadcrumbs. */
export function buildChapterJsonLd(input: {
  baseUrl: string; bookId: string; bookUrl: string; chapterUrl: string; chapterTitle: string;
  originalChapterTitle?: string | null; bookTitle: string; author?: string | null; year?: string | null;
  bookLanguage?: string | string[] | null; startPage: number; endPage: number; position: number;
  description?: string | null;
}): Record<string, unknown> {
  const author = cleanByline(input.author);
  const bookNode: Record<string, unknown> = {
    '@type': 'Book',
    '@id': `${input.bookUrl}#book`,
    name: input.bookTitle,
    url: input.bookUrl,
    ...(author ? { author: { '@type': 'Person', name: author } } : {}),
    ...(input.year ? { datePublished: input.year } : {}),
    ...(input.bookLanguage ? { inLanguage: input.bookLanguage } : {}),
  };
  const chapter: Record<string, unknown> = {
    '@type': 'Chapter',
    '@id': `${input.chapterUrl}#chapter`,
    name: input.chapterTitle,
    ...(input.originalChapterTitle && input.originalChapterTitle !== input.chapterTitle
      ? { alternateName: input.originalChapterTitle } : {}),
    url: input.chapterUrl,
    position: input.position,
    pageStart: String(input.startPage),
    pageEnd: String(input.endPage),
    inLanguage: 'en',
    isPartOf: bookNode,
    ...(input.description ? { description: input.description } : {}),
  };
  return {
    '@context': 'https://schema.org',
    '@graph': [
      chapter,
      {
        '@type': 'BreadcrumbList',
        itemListElement: [
          { '@type': 'ListItem', position: 1, name: 'Source Library', item: input.baseUrl },
          { '@type': 'ListItem', position: 2, name: input.bookTitle, item: input.bookUrl },
          { '@type': 'ListItem', position: 3, name: input.chapterTitle, item: input.chapterUrl },
        ],
      },
    ],
  };
}
