import { ReactNode } from 'react';
import Link from 'next/link';
import ArticleImage from './ArticleImage';
import QuoteShare from './QuoteShare';
import { Spelt, SpellingSwitch } from './Spelling';

/**
 * A quotation from a book in the library, with the page it comes from beside
 * it (.claude/docs/article-rules.md, "Quotes"). The page image links to that
 * page in the reader, so the reader can check the wording against the print.
 *
 *   <SourceQuote
 *     book="the-book-slug" page={42}
 *     src="https://images.sourcelibrary.org/archived/<bookId>/42.jpg"
 *     source={<>Ficino, <em>Plotinus</em> (Basel, 1580)</>}
 *     original="Post haec anno 1463 ..."
 *   >
 *     After this, in the year 1463, ...
 *   </SourceQuote>
 *
 * `children` is the quotation as the article gives it (usually the library's
 * English); `original` is the source-language text when the article shows it.
 * On a phone the page sits under the quote as a 12rem thumbnail, so a run of tall scans
 * does not fill screen after screen.
 */
export default function SourceQuote({
  book,
  page,
  printedPage,
  src,
  source,
  original,
  romanized,
  pageAlt,
  linkToPage = false,
  href: hrefOverride,
  modern,
  children,
}: {
  book: string;
  page: number;
  /** The page number printed on the leaf, when it differs from the reader (scan) page. Shown in the source line. */
  printedPage?: number | string;
  src: string;
  source: ReactNode;
  original?: ReactNode;
  /** A romanization of `original` when it is in a non-Latin script, shown under it. */
  romanized?: ReactNode;
  pageAlt?: string;
  /** Clicking the page image opens the page in the reader instead of the lightbox. */
  linkToPage?: boolean;
  /** Where the page number links, when it should be a citation link (a /q/ shortlink) instead of the reader URL. */
  href?: string;
  /**
   * The same words in modern spelling, for an early English quotation. When given, the quote carries a
   * switch between the printed spelling (children, the default) and this one (Spelling.tsx).
   */
  modern?: ReactNode;
  children: ReactNode;
}) {
  const href = hrefOverride ?? `/book/${book}?page=${page}`;
  // A printed reference that names its own unit ("fol. 77r", "fo. 128", "sig. B2") is shown as
  // written; a bare number, roman numerals included ("clx"), gets "p.". Without this a folio
  // read "p. fol. 77r".
  const pageLabel =
    typeof printedPage === 'string' && /^[A-Za-z]+\.?\s/.test(printedPage) ? printedPage : `p. ${printedPage ?? page}`;
  return (
    <figure className="not-prose my-10 grid gap-6 md:grid-cols-[1fr_minmax(0,16rem)] items-center">
      <blockquote className="border-l-2 border-accent-gold/60 pl-5 font-body text-lg leading-relaxed text-primary">
        {original && <p className={`${romanized ? 'mb-1' : 'mb-3'} text-secondary italic`}>{original}</p>}
        {romanized && <p className="mb-3 text-sm text-muted">{romanized}</p>}
        <div data-quote-text>{modern ? <Spelt modern={modern}>{children}</Spelt> : children}</div>
        <figcaption className="mt-3 text-sm text-muted not-italic">
          <span data-quote-source>{source}</span>, <Link href={href}>{pageLabel}</Link>
          <QuoteShare href={href} pageLabel={pageLabel} />
          {modern && <SpellingSwitch />}
        </figcaption>
      </blockquote>
      {linkToPage ? (
        <Link href={href} className="block w-full max-w-[12rem] mx-auto md:max-w-none">
          <ArticleImage src={src} alt={pageAlt ?? `The printed page, p. ${page}`} sizes="(max-width: 768px) 192px, 256px" />
        </Link>
      ) : (
        <div className="w-full max-w-[12rem] mx-auto md:max-w-none" data-lightbox-href={href} data-lightbox-caption={typeof source === 'string' ? `${source}, ${pageLabel}` : undefined}>
          <ArticleImage src={src} alt={pageAlt ?? `The printed page, p. ${page}`} sizes="(max-width: 768px) 192px, 256px" />
        </div>
      )}
    </figure>
  );
}
