/**
 * /book/[id]/read — the whole book as ONE reflowing document.
 *
 * Who this is for. A blind scholar with a screen reader, for whom the
 * three-pane reader is a sighted design: the scan is noise, "TRANSLATION" is
 * a label they cannot see, and each page turn is a navigation. A low-vision
 * reader at 300–400 % magnification, for whom side-by-side panes are three
 * narrow columns. A reader on a phone who wants to read, not browse. All
 * three want the same thing: the text, in order, with page boundaries
 * announced and the original one step away — never a pane to find.
 *
 * So: one <h1>, chapters as <h2> (when the book has them), every page a
 * heading of its own so heading navigation walks the book, the translation
 * as running text, the original inside a <details> per page (hidden from the
 * accessibility tree until opened, so it is opt-in rather than read twice).
 * `?text=original` flips which is primary; `?text=both` shows both.
 *
 * Continuous by default (#7118). The page is the printer's unit, not the
 * author's: a sentence that runs over a page was cut in two by a rule and a
 * heading. The default view runs each page's text into the next where the
 * sentence carries on (src/lib/flow-join.ts) and marks the boundary with a
 * small linked page number. `?view=pages` keeps the page-by-page document
 * above — one heading per page for heading navigation, the original folded
 * under each — and `?text=both` is always page by page. On a facing-page
 * edition (a Loeb, #8321) each text keeps its own lane, so no passage reads
 * twice: the translation is the published English leaves alone, `?text=original`
 * the Greek or Latin leaves alone, and `?text=both` the pairs, each once, side
 * by side on a wide screen and stacked on a phone. Every
 * text block carries the `lang` it is written in (#5115). Long books are cut
 * into parts of PART_SIZE pages so no single response is megabytes.
 *
 * Built on the DATABASE, not the reader routes (quote-and-snippet-integrity:
 * reader-served text is already marked). The same policies as the reader
 * and /text apply here, because this route would otherwise be the cheapest
 * way to lift a whole book: hidden books 404; untrusted bots and — when
 * METERED_READER=1 — anonymous humans get the free sample and a sign-in
 * notice; partner reading rooms are exempt; the translation carries the
 * invisible provenance mark. Notes are OFF: the book's own words, not the
 * AI's commentary (applyNotesOff, shared with the reader and the EPUB).
 *
 * PRIOR ART: /book/[id]/overview (page thumbnails, no text) and
 * /api/books/[id]/text (machine JSON, not a page). The EPUB/HTML exporter's
 * markdownToHtml is reused rather than a second text pipeline.
 */
import { readerPageListFilter, isReaderListedPage } from '@/lib/reader-pages';
import { primeHuntPayloads } from '@/lib/hunt-payloads';
import type { Metadata } from 'next';
import { CITATION_PROJECTION } from '@/lib/citation';
import { citationTags } from '@/lib/citation-tags';
import { getCitedBook } from '@/lib/cited-book';
import type { Book } from '@/lib/types';
import { Fragment, type ReactNode } from 'react';
import Link from 'next/link';
import { headers } from 'next/headers';
import { notFound } from 'next/navigation';
import { getReadDb } from '@/lib/mongodb';
import { findBookForTenant } from '@/lib/tenant-catalog-books';
import { getTenantContext } from '@/lib/tenant-context';
import { isHiddenBook } from '@/lib/book-access';
import { isBot, isTrustedBot } from '@/lib/bot-gate';
import { NextRequest } from 'next/server';
import { logBotRead } from '@/lib/bot-reads';
import { checkReadBudget, chargeRead } from '@/lib/read-budget';
import { API_LIMITS, keyOutOfScope } from '@/lib/api-limits';
import { isMeteredAnonRequest } from '@/lib/metered-gate';
import { freeMaxPage } from '@/lib/free-preview';
import { markForExport } from '@/lib/provenance';
import { markdownToHtml } from '@/lib/export-markdown-html';
import { languageToBcp47, titleLang } from '@/lib/language-code';
import { isRTLLanguage, type PrintedPage } from '@/lib/types';
import { serveEnglishOriginalPage } from '@/lib/english-original-text';
import { facingTranslationOf, facingTranslationLabel, isFacingPair, leafRole } from '@/lib/facing-translation';
import { joinPagesHtml, type FlowPage } from '@/lib/flow-join';
import { galleryFilter } from '@/lib/gallery-scope';

// Gating depends on who is asking (session, bot, tenant), so this cannot be ISR.
export const dynamic = 'force-dynamic';
export const preferredRegion = 'fra1';

/**
 * Pages per part. Measured on the Fludd anatomy (Latin + English, both in the
 * DOM because the folded original is still markup): 120 pages was 2.1 MB of
 * HTML, so 60 keeps a part near 1 MB — still one document per sitting, but
 * one a phone on a slow connection can open.
 */
const PART_SIZE = 60;

type TextMode = 'translation' | 'original' | 'both';
// `facing`: `?text=both` on a facing-page edition (a Loeb, #8321): each original leaf and the published English opposite it, once.
type ViewMode = 'flow' | 'pages' | 'facing';

interface Props {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

interface BookDoc {
  id?: string;
  _id?: { toString(): string };
  slug?: string;
  title?: string;
  display_title?: string;
  author?: string;
  published?: string | number;
  language?: string;
  translation_state?: { english_original?: boolean | null } | null;
  facing_translation?: unknown;
  pages_count?: number;
  chapters?: Array<{ title?: string; titleEn?: string; pageNumber?: number; level?: number; confidence?: string }>;
}

interface PageDoc {
  id: string;
  page_number: number;
  page_type?: string;
  ocr?: { data?: string };
  translation?: { data?: string };
  translation_withheld?: unknown;
  printed_page?: PrintedPage | null;
}

const BOOK_PROJECTION = {
  _id: 0, id: 1, slug: 1, collections: 1, title: 1, display_title: 1, author: 1, published: 1,
  language: 1, pages_count: 1, chapters: 1, visible: 1, hidden_reason: 1,
  'translation_state.english_original': 1, facing_translation: 1,
};

const PAGE_PROJECTION = {
  _id: 0, id: 1, page_number: 1, page_type: 1, 'ocr.data': 1, 'translation.data': 1, translation_withheld: 1,
  'printed_page.label': 1,
};

/** The page list without text: what the part count, part ranges and links read. */
const PAGE_LIST_PROJECTION = { _id: 0, id: 1, page_number: 1, page_type: 1 };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { id } = await params;
  const ctx = await getTenantContext();
  const db = await getReadDb();
  const found = await findBookForTenant(db, id, {
    _id: 0, ...CITATION_PROJECTION, editor: 1, 'dublin_core.dc_rights': 1, visible: 1, hidden_reason: 1,
  }, ctx);
  const book = found?.book as unknown as Book | undefined;
  if (!book || isHiddenBook(book)) {
    return { title: 'Book Not Found - Source Library', robots: { index: false, follow: true } };
  }
  const title = book.display_title || book.title || 'Book';
  const description = `${title}, the whole book as one continuous text with the original beside each page.`;
  const url = `/book/${id}/read`;
  // A save from this view is the book (#2252 item 4): the Cite menu's facts as tags, as
  // on the book page. A partner's frame off its own host gets none, as on a reader page,
  // so no tag in it links out to the main site (tenant-lockdown.md, invariant 4).
  const inRoomOffHost = !!ctx && ctx.source !== 'subdomain';
  const { scholar, dublinCore } = inRoomOffHost ? { scholar: {}, dublinCore: {} } : citationTags({
    book: await getCitedBook(book),
    editor: book.editor,
    rights: book.dublin_core?.dc_rights,
    room: ctx?.source === 'subdomain' ? ctx.slug : null,
  });
  return {
    title: `${title}: read as one document - Source Library`,
    description,
    // The per-page reader is the indexed surface; this is a reading mode of it.
    robots: { index: false, follow: true },
    alternates: { canonical: url },
    other: { ...scholar, ...dublinCore },
    // Without its own, the view inherited the home page's og:url, and a save from it
    // was the home page.
    openGraph: { title, description, type: 'article', siteName: 'Source Library', locale: 'en_US', url },
  };
}

function firstString(v: string | string[] | undefined): string | undefined {
  return Array.isArray(v) ? v[0] : v;
}

/**
 * Page text → HTML for this document. Headings inside a page (the OCR marks
 * printed chapter titles as `# …`) are demoted below the page's own heading,
 * so the document keeps one h1 and heading navigation stays predictable.
 */
function pageHtml(raw: string | undefined, pageLevel: number): string | null {
  if (!raw || !raw.trim()) return null;
  const html = markdownToHtml(raw, { stripNotes: true });
  if (!html || html === '<p></p>') return null;
  return html.replace(/<(\/?)h([1-6])>/g, (_m, slash: string, n: string) => {
    const level = Math.min(6, pageLevel + Number(n));
    return `<${slash}h${level}>`;
  });
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** The page markers inside joined HTML: small and quiet, present for finding a page, never read as text. On the
 *  line, behind a thin rule, as a page break is marked in an edition — NOT raised: a raised number reads as a
 *  footnote call, and the notes are footnotes in the EPUB. */
const FLOW_MARKER_CLASSES = [
  '[&_.page-marker]:font-sans', '[&_.page-marker]:text-[0.65rem]', '[&_.page-marker]:align-baseline',
  '[&_.page-marker]:text-muted', '[&_.page-marker]:no-underline', '[&_.page-marker]:mx-1', '[&_.page-marker]:pl-1',
  '[&_.page-marker]:border-l', '[&_.page-marker]:border-[var(--border-light)]',
  '[&_.page-marker:hover]:text-accent-rust', '[&_.page-marker]:scroll-mt-20',
  // A page's printed footnotes, moved below the sentence that ran over the page.
  '[&_.flow-footnote]:text-sm', '[&_.flow-footnote]:text-muted', '[&_.flow-footnote]:pl-4',
  // Illustrations: their own block, never wider than the text, never taller than the screen.
  '[&_.flow-figure]:my-8', '[&_.flow-figure_img]:block', '[&_.flow-figure_img]:mx-auto', '[&_.flow-figure_img]:max-w-full',
  '[&_.flow-figure_img]:max-h-[80vh]', '[&_.flow-figure_img]:w-auto', '[&_.flow-figure_img]:h-auto',
].join(' ');

function Heading({ level, id, className, children }: { level: number; id?: string; className?: string; children: React.ReactNode }) {
  const Tag = (`h${Math.min(6, Math.max(1, level))}`) as 'h1' | 'h2' | 'h3' | 'h4' | 'h5' | 'h6';
  return <Tag id={id} className={className}>{children}</Tag>;
}

export default async function LinearReadPage({ params, searchParams }: Props) {
  const { id } = await params;
  const sp = await searchParams;
  const textParam = firstString(sp.text);
  const mode: TextMode = textParam === 'original' ? 'original' : textParam === 'both' ? 'both' : 'translation';
  const viewParam = firstString(sp.view);
  const part = Math.max(1, parseInt(firstString(sp.part) ?? '1', 10) || 1);

  const ctx = await getTenantContext();
  const db = await getReadDb();
  const found = await findBookForTenant(db, id, BOOK_PROJECTION, ctx);
  if (!found) notFound();
  const book = found.book as BookDoc;
  if (isHiddenBook(book)) notFound();
  const bookId = (book.id || book._id?.toString()) as string;
  const bookPath = book.slug || bookId;
  const pagesCount = book.pages_count || 0;
  // A facing-page edition (a Loeb, #8321) is continuous by default like any book,
  // but each text runs in its own lane: the translation is the published English
  // leaves, the original the Greek or Latin ones (see outOfLane). `?text=both` is
  // the pairs, each once, side by side.
  const facingFlag = facingTranslationOf(book);
  // Both texts at once only make sense side by side per page.
  const view: ViewMode = facingFlag && mode === 'both' ? 'facing'
    : viewParam === 'pages' || mode === 'both' ? 'pages' : 'flow';

  // Who is asking. Same ladder as /api/books/[id]/text: partner reading rooms
  // are exempt; untrusted bots, and anonymous humans while the metered reader
  // is on, get the free sample. `isMeteredAnonRequest` is false when metering
  // is off, so this costs one env read in the common case.
  const h = await headers();
  const request = new Request(`https://sourcelibrary.org/book/${bookPath}/read`, { headers: h });
  const exempt = !!(ctx?.id || ctx?.isEmbedded);
  const untrustedBot = !exempt && isBot(request) && !(await isTrustedBot(request));
  const meteredAnon = !exempt && !untrustedBot && (await isMeteredAnonRequest(request));
  // A whole book is a handful of requests here, so it shares the bulk budget (src/lib/read-budget.ts).
  const readStart = Date.now();
  const meter = exempt || untrustedBot
    ? null
    : await checkReadBudget(new NextRequest(request.url, { headers: h }));
  // A key limited to some collections gets what anyone gets on a book outside them: the free sample (#828).
  const outOfKeyScope = !!meter && keyOutOfScope(meter.identity, book as { collections?: unknown });
  const clampAt = untrustedBot || meteredAnon || meter?.overBudget || outOfKeyScope ? freeMaxPage(pagesCount) : undefined;

  // The same page set the reader walks — no digitiser inserts, no unsplit spreads.
  // Listed WITHOUT text: the part count, the part ranges and the page links need
  // only numbers. Text is then loaded for the pages this response actually shows
  // (this part, up to the free sample), not the whole book on every fetch. A
  // facing-page edition pairs its leaves by their text across the whole book
  // (isFacingPair), so it keeps the one full read.
  const listed = (await db.collection('pages')
    .find(readerPageListFilter(bookId), { projection: facingFlag ? PAGE_PROJECTION : PAGE_LIST_PROJECTION, maxTimeMS: 15000 })
    .sort({ page_number: 1 })
    .toArray() as unknown as PageDoc[])
    .filter(isReaderListedPage);
  let pagesRaw = listed;
  if (!facingFlag) {
    const shownIds = listed
      .slice((part - 1) * PART_SIZE, part * PART_SIZE)
      .filter(p => clampAt === undefined || p.page_number <= clampAt)
      .map(p => p.id);
    if (shownIds.length > 0) {
      const withText = await db.collection('pages')
        .find({ book_id: bookId, id: { $in: shownIds } }, { projection: PAGE_PROJECTION, maxTimeMS: 15000 })
        .toArray() as unknown as PageDoc[];
      const textById = new Map(withText.map(p => [p.id, p]));
      pagesRaw = listed.map(p => textById.get(p.id) ?? p);
    }
  }
  // English edition, English leaf: the transcription is the text; the stored
  // English-to-English rewording is never shown as a translation (#7100).
  const pages = pagesRaw.map(p => serveEnglishOriginalPage(p, book, { modernized: false }));
  if (pages.length === 0) notFound();

  // The pairs, by the original leaf's page number (#8321). Empty on any other book.
  const facingEnglishOf = new Map<number, (typeof pages)[number]>();
  const pairedEnglish = new Set<number>();
  if (facingFlag) {
    for (let i = 0; i + 1 < pages.length; i++) {
      if (isFacingPair(pages[i], pages[i + 1])) {
        facingEnglishOf.set(pages[i].page_number, pages[i + 1]);
        pairedEnglish.add(pages[i + 1].page_number);
      }
    }
  }
  // An English leaf of a flagged book is the published translation: its own words are the text.
  const isPrintedEnglish = (p: { ocr?: { data?: string } }) => !!facingFlag && leafRole(p.ocr?.data) === 'translation';
  // One text per lane on a Loeb, so no passage reads twice: the translation lane
  // skips the original leaves (our translation of them restates the English opposite),
  // the original lane skips the English leaves. Leaves that are neither (title,
  // blank, plate) stay in both. Only `?text=both` shows the two together.
  const outOfLane = (p: { ocr?: { data?: string } }) => !!facingFlag && mode !== 'both'
    && leafRole(p.ocr?.data) === (mode === 'original' ? 'translation' : 'original');

  const partCount = Math.max(1, Math.ceil(pages.length / PART_SIZE));
  if (part > partCount) notFound();
  const slice = pages.slice((part - 1) * PART_SIZE, part * PART_SIZE);
  chargeRead(meter, slice.filter(p => clampAt === undefined || p.page_number <= clampAt).length, Date.now() - readStart);
  if (!exempt && isBot(request)) {
    const sliceTo = slice[slice.length - 1].page_number;
    logBotRead(request, {
      route: 'read', book: bookId, trusted: !untrustedBot,
      pageFrom: slice[0].page_number, pageTo: sliceTo,
      maxPage: clampAt, clamped: untrustedBot && clampAt !== undefined && sliceTo > clampAt,
    });
  }
  const partOfPage = (pageNumber: number): number => {
    const idx = pages.findIndex(p => p.page_number >= pageNumber);
    return idx < 0 ? partCount : Math.floor(idx / PART_SIZE) + 1;
  };

  const chapters = (book.chapters || [])
    .filter(c => typeof c.pageNumber === 'number' && c.confidence !== 'low' && (c.title || c.titleEn))
    .map(c => ({ title: c.titleEn || c.title || '', original: c.titleEn && c.title && c.title !== c.titleEn ? c.title : null, pageNumber: c.pageNumber as number }));
  const chapterAt = new Map<number, typeof chapters>();
  for (const c of chapters) {
    const list = chapterAt.get(c.pageNumber) || [];
    list.push(c);
    chapterAt.set(c.pageNumber, list);
  }
  // Chapters h2, pages h3; without chapters pages are h2.
  const pageLevel = chapters.length > 0 ? 3 : 2;

  const shownTitle = book.display_title || book.title || 'Untitled';
  const originalTitle = book.title && book.title !== shownTitle ? book.title : null;
  const originalLang = languageToBcp47(book.language);
  const originalDir = isRTLLanguage(book.language) ? 'rtl' : undefined;
  const languageLabel = book.language || 'Original';

  const href = (opts: { text?: TextMode; view?: ViewMode; part?: number; hash?: string }) => {
    const q = new URLSearchParams();
    const t = opts.text ?? mode;
    if (t !== 'translation') q.set('text', t);
    if ((opts.view ?? view) === 'pages' && t !== 'both') q.set('view', 'pages');
    const p = opts.part ?? part;
    if (p !== 1) q.set('part', String(p));
    const qs = q.toString();
    return `/book/${bookPath}/read${qs ? `?${qs}` : ''}${opts.hash ? `#${opts.hash}` : ''}`;
  };

  const modeLabel: Record<TextMode, string> = facingFlag
    ? { translation: facingTranslationLabel(book), original: `Original (${languageLabel})`, both: 'Side by side' }
    : { translation: 'Translation', original: `Original (${languageLabel})`, both: 'Both' };
  const first = slice[0]?.page_number;
  const last = slice[slice.length - 1]?.page_number;

  // Everything past the free sample collapses into ONE notice, not a stub per page.
  const firstGatedIdx = clampAt === undefined ? -1 : slice.findIndex(p => p.page_number > clampAt);
  const open = firstGatedIdx < 0 ? slice : slice.slice(0, firstGatedIdx);
  const gateFrom = firstGatedIdx < 0 ? null : slice[firstGatedIdx].page_number;

  // Continuous view: the book's illustrations stand in the text at their page, so the flow is the book and not
  // only its words (#7118). Every image the gallery materialised (>= 0.5, its floor), not only the showcase ones
  // (0.7, the book page's row): a diagram the text describes is part of reading it. The alt text is the image's
  // description; no visible caption, because notes are off here and the description is the model's account.
  const figuresAt = new Map<number, string>();
  if (view === 'flow' && open.length > 0) {
    const imgs = await db.collection('gallery_images')
      .find(
        { ...galleryFilter({ bookId, minQuality: 0.5 }), page_number: { $gte: open[0].page_number, $lte: open[open.length - 1].page_number } },
        { projection: { _id: 0, page_number: 1, extracted_url: 1, description: 1, bbox: 1, detection_index: 1 }, maxTimeMS: 5000 },
      )
      .toArray()
      .catch(() => []) as unknown as Array<{ page_number: number; extracted_url: string; description?: string; bbox?: { y?: number }; detection_index?: number }>;
    imgs.sort((a, b) => a.page_number - b.page_number || (a.bbox?.y ?? 0) - (b.bbox?.y ?? 0) || (a.detection_index ?? 0) - (b.detection_index ?? 0));
    for (const img of imgs) {
      const fig = `<figure class="flow-figure"><img src="${escapeHtml(img.extracted_url)}" alt="${escapeHtml((img.description || 'Illustration').slice(0, 300))}" loading="lazy" decoding="async"/></figure>`;
      figuresAt.set(img.page_number, (figuresAt.get(img.page_number) || '') + fig);
    }
  }

  // Continuous view: one run of pages per chapter (a chapter heading always breaks the flow).
  const flowLevel = chapters.length > 0 ? 2 : 1;
  const flowRuns = (list: typeof open): (typeof open)[] => {
    const runs: (typeof open)[] = [];
    for (const p of list) {
      if (runs.length === 0 || chapterAt.has(p.page_number)) runs.push([]);
      runs[runs.length - 1].push(p);
    }
    return runs;
  };
  await primeHuntPayloads(); // #8150: riddle colophons, chosen by book
  const flowPage = (p: (typeof open)[number]): FlowPage => {
    const n = p.page_number;
    const pageHref = `/book/${bookPath}/page/${p.id}`;
    // The printed number, so the book's own references ("see p. 279", its index) can be followed in the flow.
    const printed = typeof p.printed_page?.label === 'string' && p.printed_page.label.trim() ? p.printed_page.label.trim() : undefined;
    // A Loeb (#8321): a leaf outside this lane keeps only its linked number, which joins the next page's.
    if (outOfLane(p)) return { n, html: null, href: pageHref, label: printed, keepMarker: true };
    // A digitizer's insert (a library's scanning slip, a colour card) is the scan's furniture, not the book's text:
    // continuous reading passes over it. The page and its stored text stay, in the page-by-page view and the scan.
    if (p.page_type === 'digitizer-insert') return { n, html: null, href: pageHref, label: printed };
    const originalHtml = pageHtml(p.ocr?.data, flowLevel);
    if (mode === 'original') return { n, html: originalHtml, href: pageHref, label: printed };
    // The published English runs on in the translator's words.
    if (isPrintedEnglish(p)) return { n, html: originalHtml, href: pageHref, label: printed };
    const translationRaw = p.translation?.data ? markForExport(p.translation.data, bookId) : undefined;
    const translationHtml = pageHtml(translationRaw, flowLevel);
    if (translationHtml) return { n, html: translationHtml, href: pageHref, label: printed };
    if (!originalHtml) return { n, html: null, href: pageHref, label: printed };
    // No English for this page: show its original as a set-off block, never run into the English.
    const note = p.page_type === 'blank' ? 'Blank page' : p.translation_withheld ? 'Translation withheld' : 'Not yet translated';
    const label = `<p class="font-sans text-xs uppercase tracking-[0.15em] text-muted mb-2">${note} · original (${escapeHtml(languageLabel)})</p>`;
    const attrs = `lang="${escapeHtml(originalLang || '')}"${originalDir ? ` dir="${originalDir}"` : ''}`;
    return { n, html: `<div class="my-4 pl-4 border-l-2" style="border-color: var(--border-light)">${label}<div ${attrs}>${originalHtml}</div></div>`, href: pageHref, block: true, label: printed };
  };

  // One page on its own: the page-by-page view, and any leaf of a Loeb without a facing page (#8321).
  // `carried`: leaves just before it that this lane leaves out, whose chapter
  // headings and `#p<n>` anchors (the Contents links) must still be in the page.
  const carriedHeads = (carried: number[]) => carried.map(m => (
    <Fragment key={`c${m}`}>
      <span id={`p${m}`} />
      {chapterAt.get(m)?.map((c, i) => (
        <Heading key={i} level={2} className="font-serif text-2xl mb-4">
          {c.title}{c.original && <span className="text-muted text-lg" lang={originalLang}> · {c.original}</span>}
        </Heading>
      ))}
    </Fragment>
  ));
  const pageSection = (p: (typeof open)[number], carried: number[] = []) => {
    const n = p.page_number;
    const translationRaw = p.translation?.data ? markForExport(p.translation.data, bookId) : undefined;
    const translationHtml = pageHtml(translationRaw, pageLevel);
    const originalHtml = pageHtml(p.ocr?.data, pageLevel);
    // A leaf re-read as blank is a blank page, not a withdrawn translation (#5813).
    const blank = !translationHtml && p.page_type === 'blank';
    const withheld = !translationHtml && !blank && !!p.translation_withheld;

    const translationBlock = translationHtml
      ? <div className="prose-manuscript" lang="en" dangerouslySetInnerHTML={{ __html: translationHtml }} />
      : <p className="text-muted italic">{blank ? 'Blank page.' : withheld ? 'Translation withheld: it was made from an earlier reading of this page.' : originalHtml ? 'Not yet translated.' : null}</p>;
    // A Loeb's English leaf is written in English, whatever the book is catalogued as.
    const originalBlock = originalHtml
      ? (isPrintedEnglish(p)
        ? <div className="prose-manuscript" lang="en" dangerouslySetInnerHTML={{ __html: originalHtml }} />
        : <div className="prose-manuscript" lang={originalLang} dir={originalDir} dangerouslySetInnerHTML={{ __html: originalHtml }} />)
      : <p className="text-muted italic">Not transcribed.</p>;
    // `?text=both` on a Loeb leaf with no facing page (#8321): an English leaf IS the
    // translation, and an original leaf's translation folds away as ours, so a
    // passage the English leaf beside it prints is never read twice.
    const loebLeaf = facingFlag && mode === 'both' ? leafRole(p.ocr?.data) : null;

    const hasAnyText = !!(translationHtml || originalHtml);
    // A page with no translation shows the ORIGINAL as its text, not a
    // "not yet translated" line with the words folded away — for an
    // English original that line is simply false, and for a Latin one
    // the reader still wants the Latin rather than nothing. Measured on
    // the preview: 79 pages of an English book hid behind that line.
    const primaryIsOriginal = mode === 'original' || !translationHtml;
    const primary = primaryIsOriginal ? originalBlock : translationBlock;
    const primaryNote = primaryIsOriginal && mode !== 'original' && originalHtml && !isPrintedEnglish(p)
      ? <p className="font-sans text-xs uppercase tracking-[0.15em] text-muted mb-2">{withheld ? 'Translation withheld' : 'Not yet translated'} · original ({languageLabel})</p>
      : null;
    const secondaryLabel = primaryIsOriginal ? 'Translation' : `Original (${languageLabel})`;
    const secondary = primaryIsOriginal ? translationBlock : originalBlock;
    // No point folding a "not yet translated" line under the original.
    const showSecondary = primaryIsOriginal ? !!translationHtml : !!originalHtml;

    return (
      <section key={p.id} id={`p${n}`} aria-labelledby={`h-p${n}`} className="mt-10 border-t pt-6" style={{ borderColor: 'var(--border-light)' }}>
        {carriedHeads(carried)}
        {chapterAt.get(n)?.map((c, i) => (
          <Heading key={i} level={2} className="font-serif text-2xl mb-4">
            {c.title}{c.original && <span className="text-muted text-lg" lang={originalLang}> · {c.original}</span>}
          </Heading>
        ))}
        <div className="flex items-baseline justify-between gap-4 mb-3">
          <Heading level={pageLevel} id={`h-p${n}`} className="font-sans text-xs uppercase tracking-[0.15em] text-muted">Page {n}</Heading>
          <Link href={`/book/${bookPath}/page/${p.id}`} className="text-xs text-muted underline underline-offset-2 hover:text-accent-rust" aria-label={`Open page ${n} in the reader, with the scan`}>
            Scan
          </Link>
        </div>
        {!hasAnyText ? (
          <p className="text-muted italic">No transcribed text on this page.</p>
        ) : loebLeaf ? (
          <>
            {originalBlock}
            {loebLeaf === 'original' && translationHtml && (
              <details className="mt-3">
                <summary className="cursor-pointer text-sm text-muted hover:text-accent-rust">Source Library translation</summary>
                <p className="font-sans text-xs text-muted mt-3 mb-2">Our translation of the {languageLabel} on page {n}, not the published one.</p>
                {translationBlock}
              </details>
            )}
          </>
        ) : mode === 'both' ? (
          <>
            {translationBlock}
            <div className="mt-4 pl-4 border-l-2" style={{ borderColor: 'var(--border-light)' }}>
              <p className="font-sans text-xs uppercase tracking-[0.15em] text-muted mb-2">Original ({languageLabel})</p>
              {originalBlock}
            </div>
          </>
        ) : (
          <>
            {primaryNote}
            {primary}
            {showSecondary && (
              <details className="mt-3">
                <summary className="cursor-pointer text-sm text-muted hover:text-accent-rust">{secondaryLabel}</summary>
                <div className="mt-3">{secondary}</div>
              </details>
            )}
          </>
        )}
      </section>
    );

  };

  return (
    <main className={`${view === 'facing' ? 'max-w-[72ch] lg:max-w-[150ch]' : 'max-w-[72ch]'} mx-auto px-4 sm:px-6 py-10 text-primary`}>
      <header className="mb-8">
        <p className="text-sm text-muted mb-4">
          <Link href={`/book/${bookPath}`} className="hover:text-accent-rust underline underline-offset-2">← Book page</Link>
        </p>
        <h1 className="font-serif text-3xl sm:text-4xl leading-tight" lang={titleLang(shownTitle, book)}>{shownTitle}</h1>
        {originalTitle && <p className="text-lg text-muted italic mt-1" lang={originalLang}>{originalTitle}</p>}
        <p className="text-sm text-muted mt-3">
          {[book.author, book.published, book.language].filter(Boolean).join(' · ')}
        </p>
        <p className="text-sm text-muted mt-3">
          The whole book as one document, {pages.length} pages{partCount > 1 ? ` in ${partCount} parts` : ''}.
          {view === 'facing'
            ? ` Each page of the original sits beside the published English translation printed facing it (${facingTranslationLabel(book)}); pages without a facing translation read on their own.`
            : facingFlag && mode !== 'both'
            ? ` ${mode === 'original' ? `The ${languageLabel} runs on by itself` : `The published English (${facingTranslationLabel(book)}) runs on by itself, without our translation`}, so no passage reads twice. The small numbers mark where each page begins and open it beside the scan.`
            : view === 'flow'
            ? ' The text runs on across pages. The small numbers after a thin rule mark where each page begins: the number printed on it where the book has one, otherwise the scan; each opens that page beside the scan.'
            : ` Each page is a heading; the ${mode === 'original' ? 'translation' : 'original'} sits under it, folded, and opens on request.`}
        </p>
      </header>

      <nav aria-label="Text shown" className="mb-4 text-sm">
        <ul className="flex flex-wrap gap-x-4 gap-y-1">
          {(['translation', 'original', 'both'] as TextMode[]).map(m => (
            <li key={m}>
              {m === mode
                ? <span aria-current="true" className="font-semibold">{modeLabel[m]}</span>
                : <Link href={href({ text: m })} className="underline underline-offset-2 hover:text-accent-rust">{modeLabel[m]}</Link>}
            </li>
          ))}
        </ul>
      </nav>

      {mode !== 'both' && (
        <nav aria-label="Layout" className="mb-4 text-sm">
          <ul className="flex flex-wrap gap-x-4 gap-y-1">
            {([['flow', 'Continuous'], ['pages', 'Page by page']] as [ViewMode, string][]).map(([v, label]) => (
              <li key={v}>
                {v === view
                  ? <span aria-current="true" className="font-semibold">{label}</span>
                  : <Link href={href({ view: v })} className="underline underline-offset-2 hover:text-accent-rust">{label}</Link>}
              </li>
            ))}
          </ul>
        </nav>
      )}

      {partCount > 3 && (
        // A long book: where you are and the next step on one line; the full list folded, so on a phone the
        // text starts on the first screen instead of under fifteen links.
        <nav aria-label="Parts" className="mb-4 text-sm">
          <p className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
            <span className="font-semibold" aria-current="page">Part {part} of {partCount}, pages {first}–{last}</span>
            {part > 1 && <Link href={href({ part: part - 1 })} className="underline underline-offset-2 hover:text-accent-rust">← Part {part - 1}</Link>}
            {part < partCount && <Link href={href({ part: part + 1 })} className="underline underline-offset-2 hover:text-accent-rust">Part {part + 1} →</Link>}
          </p>
          <details className="mt-2">
            <summary className="cursor-pointer text-muted">All {partCount} parts</summary>
            <ul className="mt-2 flex flex-wrap gap-x-3 gap-y-1">
              {Array.from({ length: partCount }, (_, i) => i + 1).map(p => {
                const a = pages[(p - 1) * PART_SIZE]?.page_number;
                const b = pages[Math.min(pages.length, p * PART_SIZE) - 1]?.page_number;
                return (
                  <li key={p}>
                    {p === part
                      ? <span className="font-semibold">Part {p}, pages {a}–{b}</span>
                      : <Link href={href({ part: p })} className="underline underline-offset-2 hover:text-accent-rust">Part {p}, pages {a}–{b}</Link>}
                  </li>
                );
              })}
            </ul>
          </details>
        </nav>
      )}

      {partCount > 1 && partCount <= 3 && (
        <nav aria-label="Parts" className="mb-4 text-sm">
          <ul className="flex flex-wrap gap-x-3 gap-y-1">
            {Array.from({ length: partCount }, (_, i) => i + 1).map(p => {
              const a = pages[(p - 1) * PART_SIZE]?.page_number;
              const b = pages[Math.min(pages.length, p * PART_SIZE) - 1]?.page_number;
              const label = `Part ${p}, pages ${a}–${b}`;
              return (
                <li key={p}>
                  {p === part
                    ? <span aria-current="page" className="font-semibold">{label}</span>
                    : <Link href={href({ part: p })} className="underline underline-offset-2 hover:text-accent-rust">{label}</Link>}
                </li>
              );
            })}
          </ul>
        </nav>
      )}

      {chapters.length > 0 && (
        <nav aria-label="Contents" className="mb-10 text-sm">
          <details>
            <summary className="cursor-pointer font-semibold">Contents ({chapters.length})</summary>
            <ol className="mt-2 space-y-1 list-none pl-0">
              {chapters.map((c, i) => (
                <li key={i}>
                  <Link href={href({ part: partOfPage(c.pageNumber), hash: `p${c.pageNumber}` })} className="underline underline-offset-2 hover:text-accent-rust">
                    {c.title}
                  </Link>
                  {c.original && <span className="text-muted" lang={originalLang}> · {c.original}</span>}
                  <span className="text-muted"> · p. {c.pageNumber}</span>
                </li>
              ))}
            </ol>
          </details>
        </nav>
      )}

      {/* A wide table (Ptolemy's Handy Tables run to 2,400px) scrolls inside its own box; it must never widen
          the page, which on a phone turns every line of the book into a sideways scroll. */}
      <article
        aria-label={`${shownTitle}${partCount > 1 ? `, part ${part} of ${partCount}` : ''}`}
        className="[&_ul]:list-disc [&_ul]:pl-6 [&_ul]:my-3 [&_table]:block [&_table]:max-w-full [&_table]:overflow-x-auto [&_table]:my-4 [&_table]:text-sm [&_th]:px-2 [&_th]:py-1 [&_th]:text-left [&_th]:align-top [&_td]:px-2 [&_td]:py-1 [&_td]:align-top"
      >
        {view === 'flow' && flowRuns(open).map((run, i) => (
          <div key={i}>
            {chapterAt.get(run[0].page_number)?.map((c, j) => (
              <Heading key={j} level={2} className="font-serif text-2xl mt-10 mb-4">
                {c.title}{c.original && <span className="text-muted text-lg" lang={originalLang}> · {c.original}</span>}
              </Heading>
            ))}
            <div
              className={`prose-manuscript ${FLOW_MARKER_CLASSES}`}
              lang={mode === 'original' ? originalLang : 'en'}
              dir={mode === 'original' ? originalDir : undefined}
              dangerouslySetInnerHTML={{ __html: joinPagesHtml(run.map(p => ({ ...flowPage(p), figures: figuresAt.get(p.page_number) }))) }}
            />
          </div>
        ))}
        {view === 'facing' && open.map(p => {
          const n = p.page_number;
          // The English leaf of a pair is drawn with its original, which comes first —
          // in this part or, across a part boundary, at the end of the one before.
          if (pairedEnglish.has(n)) return null;
          const en = facingEnglishOf.get(n);
          // Past the free sample the facing English stays behind the sign-in notice.
          if (!en || (clampAt !== undefined && en.page_number > clampAt)) return pageSection(p);
          const label = (q: typeof p) => (typeof q.printed_page?.label === 'string' && q.printed_page.label.trim()) || String(q.page_number);
          const originalHtml = pageHtml(p.ocr?.data, pageLevel);
          const englishHtml = pageHtml(en.ocr?.data, pageLevel);
          const ourHtml = pageHtml(p.translation?.data ? markForExport(p.translation.data, bookId) : undefined, pageLevel);
          const caps = 'font-sans text-xs uppercase tracking-[0.15em] text-muted mb-2';
          return (
            <section key={p.id} id={`p${n}`} aria-labelledby={`h-p${n}`} className="mt-10 border-t pt-6" style={{ borderColor: 'var(--border-light)' }}>
              {[...(chapterAt.get(n) ?? []), ...(chapterAt.get(en.page_number) ?? [])].map((c, i) => (
                <Heading key={i} level={2} className="font-serif text-2xl mb-4">
                  {c.title}{c.original && <span className="text-muted text-lg" lang={originalLang}> · {c.original}</span>}
                </Heading>
              ))}
              <div className="flex items-baseline justify-between gap-4 mb-3">
                <Heading level={pageLevel} id={`h-p${n}`} className="font-sans text-xs uppercase tracking-[0.15em] text-muted">Pages {label(p)}–{label(en)}</Heading>
                <span className="text-xs text-muted">
                  Scan{' '}
                  <Link href={`/book/${bookPath}/page/${p.id}`} className="underline underline-offset-2 hover:text-accent-rust" aria-label={`Open page ${label(p)} in the reader, with the scan`}>{label(p)}</Link>
                  {' · '}
                  <Link href={`/book/${bookPath}/page/${en.id}`} className="underline underline-offset-2 hover:text-accent-rust" aria-label={`Open page ${label(en)} in the reader, with the scan`}>{label(en)}</Link>
                </span>
              </div>
              <div className="grid grid-cols-1 gap-6 lg:grid-cols-2 lg:gap-10">
                <div>
                  <p className={caps}>{languageLabel}</p>
                  {originalHtml
                    ? <div className="prose-manuscript" lang={originalLang} dir={originalDir} dangerouslySetInnerHTML={{ __html: originalHtml }} />
                    : <p className="text-muted italic">Not transcribed.</p>}
                </div>
                <div id={`p${en.page_number}`}>
                  <p className={caps}>{facingTranslationLabel(book)}</p>
                  <div className="prose-manuscript" lang="en" dangerouslySetInnerHTML={{ __html: englishHtml ?? '' }} />
                </div>
              </div>
              {ourHtml && (
                <details className="mt-3">
                  <summary className="cursor-pointer text-sm text-muted hover:text-accent-rust">Source Library translation</summary>
                  <p className="font-sans text-xs text-muted mt-3 mb-2">Our translation of the {languageLabel} on page {label(p)}, not the published one.</p>
                  <div className="prose-manuscript" lang="en" dangerouslySetInnerHTML={{ __html: ourHtml }} />
                </details>
              )}
            </section>
          );
        })}
        {view === 'pages' && (() => {
          // A Loeb (#8321): a leaf outside this lane is left out, but its chapter
          // heading and anchor move to the next leaf shown.
          const out: ReactNode[] = [];
          let carried: number[] = [];
          for (const p of open) {
            if (outOfLane(p)) { carried.push(p.page_number); continue; }
            out.push(pageSection(p, carried));
            carried = [];
          }
          if (carried.length) out.push(<div key="carried-tail" className="mt-10">{carriedHeads(carried)}</div>);
          return out;
        })()}
        {gateFrom !== null && meter?.identity.kind === 'session' && (
          // A signed-in reader past the daily whole-book budget: telling them to sign in
          // would ask for what they have done. The page-by-page reader is not counted.
          <section aria-labelledby="gate-heading" className="mt-10 border-t pt-6" style={{ borderColor: 'var(--border-light)' }}>
            <Heading level={pageLevel} id="gate-heading" className="font-serif text-xl">You have reached today&rsquo;s limit for this view</Heading>
            <p className="mt-2">
              The whole-book view serves up to {API_LIMITS.session.pagesPerDay.toLocaleString('en-US')} pages a day to each reader. The page-by-page reader has no
              such limit: <Link href={`/book/${bookPath}/page-number/${gateFrom}`} className="underline underline-offset-2 hover:text-accent-rust">continue
              at page {gateFrom}</Link>. This view opens in full again within a day.
            </p>
          </section>
        )}
        {gateFrom !== null && meter?.identity.kind !== 'session' && (
          <section aria-labelledby="gate-heading" className="mt-10 border-t pt-6" style={{ borderColor: 'var(--border-light)' }}>
            <Heading level={pageLevel} id="gate-heading" className="font-serif text-xl">Pages {gateFrom}–{last} are for signed-in readers</Heading>
            <p className="mt-2">
              The first {clampAt} pages of every book are open. Reading further is free, but asks you to{' '}
              <Link href="/auth/signin" className="underline underline-offset-2 hover:text-accent-rust">sign in</Link>.
            </p>
          </section>
        )}
      </article>

      <nav aria-label="Parts" className="mt-12 pt-6 border-t text-sm flex justify-between" style={{ borderColor: 'var(--border-light)' }}>
        <span>{part > 1 ? <Link href={href({ part: part - 1 })} className="underline underline-offset-2 hover:text-accent-rust">← Part {part - 1}</Link> : null}</span>
        <span className="text-muted">Pages {first}–{last}</span>
        <span>{part < partCount ? <Link href={href({ part: part + 1 })} className="underline underline-offset-2 hover:text-accent-rust">Part {part + 1} →</Link> : null}</span>
      </nav>
    </main>
  );
}
