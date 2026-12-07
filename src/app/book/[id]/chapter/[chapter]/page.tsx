import { cache } from 'react';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound, permanentRedirect } from 'next/navigation';
import { getReadDb } from '@/lib/mongodb';
import { findBookByIdOrSlug } from '@/lib/book-lookup';
import { getQualityWarnings } from '@/lib/book-warnings';
import { citationYear, assertableYear } from '@/lib/publication-date';
import { jsonLdHtml } from '@/lib/json-ld';
import { freeMaxPage, meteredReaderEnabled } from '@/lib/free-preview';
import { schemaInLanguage } from '@/components/seo/SchemaOrgMetadata';
import ConditionalSiteHeader from '@/components/layout/ConditionalSiteHeader';
import { READER_UI_STRINGS } from '@/lib/reader-strings';
import { isUnreviewedMachineTranslation, textProducedAt } from '@/lib/text-provenance';
import {
  CHAPTER_BOOK_PROJECTION, bookHasChapterPages, buildChapterDescription, buildChapterJsonLd,
  buildChapterSeoTitle, loadChapterPages, matchSectionSummary, pickChapterExcerpt, resolveChapterParam,
  selectChapterPages, type ChapterBook, type ChapterPageEntry,
} from '@/lib/chapter-pages';

/**
 * One chapter of a translated book, as its own indexable page (#1096, from #103).
 *
 * Who it is for: someone who searched a TOPIC ("on the philosophers' stone") and should land on the
 * chapter of the book that treats it, read its opening, and go on into the reader. What may be shown and
 * which chapters get a page: src/lib/chapter-pages.ts (the meter rule is there).
 *
 * ISR like the book page. No try/catch around the reads: a failed read throws and ISR keeps serving the
 * last good render (rendering-and-seo.md, "a frozen page"). No loading.tsx above this route, so
 * notFound() and permanentRedirect() keep their real status codes. Tenant hosts: the proxy's book
 * lockdown (src/proxy.ts isBookAdmittedOnTenant) covers /book/<slug>/* before this renders, and a tenant
 * book never gets a chapter page (bookHasChapterPages).
 */

export const revalidate = 86400;
export const preferredRegion = 'fra1';
export const dynamicParams = true;
export async function generateStaticParams() {
  return [];
}

const BASE_URL = 'https://sourcelibrary.org';

interface Props {
  params: Promise<{ id: string; chapter: string }>;
}

interface LoadedBook extends ChapterBook {
  title?: string;
  display_title?: string;
  author?: string;
  published?: string;
  year?: number;
  original_language?: string;
  field_provenance?: Record<string, { source?: string } | undefined>;
  index?: { sectionSummaries?: Array<{ startPage?: number; endPage?: number; summary?: string }> };
}

const loadChapter = cache(async (id: string, chapterParam: string) => {
  const db = await getReadDb();
  const found = await findBookByIdOrSlug(db, id, CHAPTER_BOOK_PROJECTION);
  if (!found) return null;
  const book = found.book as unknown as LoadedBook;
  if (!bookHasChapterPages(book) || !book.slug) return null;
  const entries = selectChapterPages(book);
  const resolved = resolveChapterParam(entries, chapterParam);
  if (!resolved) return null;
  const redirectTo = !found.matchedBySlug || resolved.redirect ? resolved.entry.path : null;
  return { book, entries, entry: resolved.entry, redirectTo };
});

function bookLabels(book: LoadedBook) {
  const bookTitle = (book.display_title || book.title || 'Untitled').trim();
  const year = citationYear(book.published) ?? (assertableYear(book) != null ? String(assertableYear(book)) : null);
  return { bookTitle, year, author: book.author || null };
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { id, chapter } = await params;
  const loaded = await loadChapter(id, chapter);
  if (!loaded) return { title: 'Chapter not found', robots: { index: false, follow: true } };
  const { book, entry } = loaded;
  const { bookTitle, year, author } = bookLabels(book);
  const excerpt = await loadExcerpt(book, entry);
  const title = buildChapterSeoTitle({ chapterTitle: entry.titleEn, author, bookTitle, year });
  const description = buildChapterDescription({
    excerpt: excerpt?.excerpt?.text, chapterTitle: entry.titleEn, author, bookTitle,
    startPage: entry.startPage, endPage: entry.endPage,
  });
  const url = `${BASE_URL}${entry.path}`;
  return {
    // `absolute`: the root layout's template would append the site name and push the year past the cut.
    title: { absolute: title },
    description,
    alternates: { canonical: url },
    // A chapter page with none of the book's words is a thin page: kept out of the index.
    robots: { index: !!excerpt?.excerpt, follow: true },
    openGraph: { title, description, url, type: 'article', siteName: 'Source Library' },
  };
}

/** The excerpt and the chapter's pages; React `cache` shares it between metadata and the page. */
const loadExcerpt = cache(async (book: LoadedBook, entry: ChapterPageEntry) => {
  const db = await getReadDb();
  const [{ list, candidates }, warnings] = await Promise.all([
    loadChapterPages(db, book.id, entry),
    getQualityWarnings(db, [book.id]),
  ]);
  // No passage from a book a stored check found serious errors in, nor from a warned page
  // (the front page's rule, book-opening-passage.ts).
  const excerpt = warnings.book ? null : pickChapterExcerpt(candidates, book, entry, { warnedPages: warnings.pages });
  return { excerpt, list };
});

export default async function ChapterPage({ params }: Props) {
  const { id, chapter } = await params;
  const loaded = await loadChapter(id, chapter);
  if (!loaded) notFound();
  if (loaded.redirectTo) permanentRedirect(loaded.redirectTo);
  const { book, entries, entry } = loaded;
  const { excerpt, list } = await loadExcerpt(book, entry);
  const { bookTitle, year, author } = bookLabels(book);
  const bookSlug = book.slug!;
  const bookHref = `/book/${bookSlug}`;
  const pageHref = (pid: string) => `/book/${bookSlug}/page/${pid}`;
  const firstHref = list[0] ? pageHref(list[0].id) : `/book/${bookSlug}/page-number/${entry.startPage}`;
  const summary = matchSectionSummary(book.index?.sectionSummaries, entry);
  const original = (entry.chapter.title || '').trim();
  const showOriginal = original && original !== entry.titleEn;
  const pos = entries.findIndex((e) => e.n === entry.n);
  const prev = pos > 0 ? entries[pos - 1] : null;
  const next = pos >= 0 && pos < entries.length - 1 ? entries[pos + 1] : null;
  const pagesCount = book.pages_count || 0;
  const freeMax = freeMaxPage(pagesCount);
  const runsPastFree = meteredReaderEnabled() && entry.endPage > freeMax;
  const t = READER_UI_STRINGS.en.info;
  const machine = excerpt ? isUnreviewedMachineTranslation(excerpt.page) : false;
  const machineAt = excerpt && machine ? textProducedAt(excerpt.page, 'translation') : null;
  const jsonLd = buildChapterJsonLd({
    baseUrl: BASE_URL, bookId: book.id, bookUrl: `${BASE_URL}${bookHref}`, chapterUrl: `${BASE_URL}${entry.path}`,
    chapterTitle: entry.titleEn, originalChapterTitle: original || null, bookTitle, author, year,
    bookLanguage: schemaInLanguage(book.language) ?? null, startPage: entry.startPage, endPage: entry.endPage,
    position: entry.n, description: excerpt?.text ?? summary ?? null,
  });
  const truncatedList = entry.endPage - entry.startPage + 1 > list.length && list.length > 0;

  return (
    <div className="min-h-screen" style={{ background: 'var(--bg-cream)' }}>
      <ConditionalSiteHeader variant="dark" />
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: jsonLdHtml(jsonLd) }} />
      <main className="max-w-2xl mx-auto px-4 py-8 space-y-6" data-chapter-page="">
        <nav aria-label="Breadcrumb" className="text-[13px]" style={{ color: 'var(--text-secondary)' }}>
          <Link href={bookHref} className="hover:underline" style={{ color: '#a5503d' }}>{bookTitle}</Link>
          <span aria-hidden="true"> / </span>
          <span>Chapter</span>
        </nav>

        <header className="space-y-2">
          <h1 className="font-display font-medium text-[26px] md:text-[34px] leading-tight" style={{ color: '#2b2620' }}>
            {entry.titleEn}
          </h1>
          {showOriginal && (
            <p className="font-body text-lg italic" style={{ color: 'var(--text-secondary)' }}>
              {original}
            </p>
          )}
          <p className="font-sans text-[14px]" style={{ color: 'var(--text-secondary)' }}>
            {author ? `${author}, ` : ''}
            <Link href={bookHref} className="hover:underline" style={{ color: '#a5503d' }}>{bookTitle}</Link>
            {year ? ` (${year})` : ''}
            {` · pages ${entry.startPage}–${entry.endPage}`}
            {book.language ? ` · translated from ${book.language}` : ''}
          </p>
        </header>

        {summary && (
          <section className="card p-4 md:p-6" aria-labelledby="chapter-summary-heading">
            <h2 id="chapter-summary-heading" className="font-display font-medium text-[17px] md:text-[22px] mb-3" style={{ color: '#2b2620' }}>
              About this chapter
            </h2>
            <p className="font-body text-base leading-relaxed text-primary">{summary}</p>
          </section>
        )}

        {excerpt && (
          <section data-book-words="" className="card p-4 md:p-6" aria-labelledby="chapter-words-heading">
            <h2 id="chapter-words-heading" className="font-display font-medium text-[17px] md:text-[22px] mb-3 md:mb-4" style={{ color: '#2b2620' }}>
              How the chapter opens
            </h2>
            <blockquote cite={pageHref(excerpt.pageId)} className="border-l-2 border-accent-gold/60 pl-5 font-body text-lg leading-relaxed text-primary">
              <p>{excerpt.text}</p>
            </blockquote>
            <p className="mt-3 flex flex-wrap items-baseline gap-x-3 gap-y-1">
              <Link href={pageHref(excerpt.pageId)} className="text-[13px] font-medium whitespace-nowrap" style={{ color: '#a5503d' }}>
                {excerpt.truncated ? `Continue on page ${excerpt.pageNumber}` : `Read page ${excerpt.pageNumber}`}
              </Link>
              {machine && (
                <span data-machine-draft="" className="font-sans text-[11.5px] leading-snug" style={{ color: 'var(--accent-gold-dark)' }}>
                  {machineAt ? t.machineDraftNoticeDated(t.producedMonth(machineAt)) : t.machineDraftNotice}
                </span>
              )}
            </p>
          </section>
        )}

        <section className="card p-4 md:p-6" aria-labelledby="chapter-pages-heading">
          <h2 id="chapter-pages-heading" className="font-display font-medium text-[17px] md:text-[22px] mb-3" style={{ color: '#2b2620' }}>
            Read the chapter
          </h2>
          <p className="mb-3">
            <Link href={firstHref} className="text-[15px] font-medium" style={{ color: '#a5503d' }}>
              Start reading at page {entry.startPage}
            </Link>
          </p>
          {list.length > 0 && (
            <nav aria-label="Pages in this chapter" className="flex flex-wrap gap-x-3 gap-y-1 text-[13px] tabular-nums">
              {list.map((p) => (
                <Link key={p.id} href={pageHref(p.id)} className="hover:underline" style={{ color: 'var(--text-secondary)' }}>
                  p.{p.page_number}
                </Link>
              ))}
              {truncatedList && <span style={{ color: 'var(--text-secondary)' }}>…</span>}
            </nav>
          )}
          {runsPastFree && (
            <p className="mt-3 font-sans text-[12.5px]" style={{ color: 'var(--text-secondary)' }}>
              The first {freeMax} pages of this book are free to read; the rest ask you to sign in (free).
            </p>
          )}
        </section>

        {(prev || next) && (
          <nav aria-label="Other chapters" className="flex justify-between gap-4 text-[14px]">
            <span>{prev && <Link href={prev.path} style={{ color: '#a5503d' }}>← {prev.titleEn}</Link>}</span>
            <span className="text-right">{next && <Link href={next.path} style={{ color: '#a5503d' }}>{next.titleEn} →</Link>}</span>
          </nav>
        )}

        <p className="text-[13px]">
          <Link href={bookHref} style={{ color: '#a5503d' }}>All chapters and the book&apos;s catalogue record</Link>
        </p>
      </main>
    </div>
  );
}
