import type { Metadata } from 'next';
import Link from 'next/link';
import SiteHeader from '@/components/layout/SiteHeader';
import { posts } from '@/app/articles/posts';

/**
 * The bookshelf: every book Source Library has made, one place to find them all. A book is an essay with every page
 * it quotes, text and scan, at the back (scripts/articles/article-epub).
 *
 * The list is the articles that carry an `epub` in posts.ts, newest first, the same links the article pages show.
 * Not the R2 shelf manifest (src/lib/shelf.ts): the article builder does not write it, so it lags the books
 * (three of eight on 2026-11-20). Static: a new book appears with the release that adds its links.
 */
export const metadata: Metadata = {
  title: 'The Bookshelf | Source Library',
  description:
    'Books made by Source Library: each an essay with every page it quotes, text and scan, at the back. Free to read offline on a phone, tablet or Kindle.',
  alternates: { canonical: '/shelf' },
};

const parseDate = (d: string) => {
  const t = Date.parse(d);
  return Number.isNaN(t) ? 0 : t;
};

const inline = 'text-[#e0b48f] underline underline-offset-2 hover:text-[#f1e9da]';

export default function ShelfIndexPage() {
  const books = posts
    .filter((p) => p.epub)
    .sort((a, b) => parseDate(b.date) - parseDate(a.date));

  return (
    <div className="min-h-screen bg-[#1b1814] text-[#f1e9da] flex flex-col">
      <SiteHeader variant="dark" />
      <main className="flex-1 px-5 pt-24 md:pt-28 pb-16 font-serif">
        <div className="mx-auto max-w-5xl">
          <header className="text-center mb-10">
            <h1 className="text-[2.2rem] leading-tight">The Bookshelf</h1>
            <p className="mt-3 mx-auto max-w-xl leading-relaxed text-[#d8cdb6]">
              Our own books. Each is an essay with every page it quotes at the back, the text and the scan, so you can
              read it on a plane, a phone or a Kindle and still check every quotation.
            </p>
          </header>

          <ul className="grid gap-x-8 gap-y-12 sm:grid-cols-2 lg:grid-cols-3">
            {books.map((p) => (
              <li key={p.slug} className="flex flex-col">
                <Link href={`/articles/${p.slug}`} className="block">
                  {p.image && (
                    /* eslint-disable-next-line @next/next/no-img-element */
                    <img
                      src={p.image}
                      alt={p.imageAlt || ''}
                      loading="lazy"
                      className="aspect-[2/3] w-full rounded object-cover shadow-[0_10px_30px_#000]"
                      style={p.imagePosition ? { objectPosition: p.imagePosition } : undefined}
                    />
                  )}
                  <h2 className="mt-4 text-[1.35rem] leading-snug">{p.title}</h2>
                </Link>
                {p.summary && <p className="mt-2 text-[0.95rem] leading-relaxed text-[#d8cdb6]">{p.summary}</p>}
                <p className="mt-3 text-[0.95rem] leading-relaxed">
                  <a className={inline} href={p.epub!.colour.href}>
                    EPUB ({p.epub!.colour.mb} MB)
                  </a>
                  {p.epub!.eink && (
                    <>
                      {' · '}
                      <a className={inline} href={p.epub!.eink.href}>
                        Kindle and e-ink ({p.epub!.eink.mb} MB)
                      </a>
                    </>
                  )}
                  {' · '}
                  <Link className={inline} href={`/articles/${p.slug}`}>
                    read online
                  </Link>
                </p>
              </li>
            ))}
          </ul>

          <p className="mt-14 text-center text-[0.95rem] leading-relaxed text-[#a8977a]">
            On an iPhone or iPad, tap a book and choose “Open in Books”. For a Kindle, send the e-ink edition at{' '}
            <a className={inline} href="https://www.amazon.com/sendtokindle">
              amazon.com/sendtokindle
            </a>
            . Text and translations: CC BY-NC-SA 4.0.
          </p>
        </div>
      </main>
    </div>
  );
}
