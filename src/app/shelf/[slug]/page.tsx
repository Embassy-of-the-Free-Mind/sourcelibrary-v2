import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import SiteHeader from '@/components/layout/SiteHeader';
import { getShelfBook, type ShelfBook } from '@/lib/shelf';
import { posts } from '@/app/articles/posts';
import DeviceFirst from './DeviceFirst';

/**
 * A book's share page: the address to send a friend. The cover is the link preview in chat apps; below it, how to
 * open the book on an iPhone, an Android phone or a Kindle, the reader's own device first.
 *
 * The books come from the shelf manifest in R2 (src/lib/shelf.ts), so a new or rebuilt book appears here with no
 * deploy: the page is rendered on first request and kept for an hour, and the builder asks for it to be rendered
 * again when it uploads a book (POST /api/admin/revalidate). The EPUB links are content-hashed, so a cached copy of
 * this page never points at a file that has changed underneath it.
 *
 * No loading.tsx in this segment: an unknown slug must be a real 404 (rendering-and-seo.md).
 * `openGraph` is declared, so `images` and a `twitter` block are set explicitly (same doc, social cards).
 */
export const revalidate = 3600;
export const dynamicParams = true;

export function generateStaticParams() {
  return [];
}

type Props = { params: Promise<{ slug: string }> };

const description = (b: ShelfBook) =>
  `${b.subtitle ? b.subtitle.replace(/\.?$/, '. ') : ''}A book from Source Library, with every page it quotes.`;

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { slug } = await params;
  const book = await getShelfBook(slug);
  if (!book) return { title: 'Not found | Source Library' };
  const desc = description(book);
  return {
    title: `${book.title} | Source Library`,
    description: desc,
    alternates: { canonical: `/shelf/${book.slug}` },
    openGraph: {
      type: 'book',
      siteName: 'Source Library',
      title: book.title,
      description: desc,
      url: `/shelf/${book.slug}`,
      images: book.cover ? [{ url: book.cover, width: 1600, height: 2560, alt: `${book.title}: the cover` }] : [],
    },
    twitter: {
      card: 'summary_large_image',
      title: book.title,
      description: desc,
      images: book.wide ? [book.wide] : book.cover ? [book.cover] : [],
    },
  };
}

const button =
  'block mx-auto my-3 max-w-xs rounded-md px-4 py-3.5 text-center text-[1.05rem] no-underline transition-colors';
const primary = `${button} bg-accent-rust text-white hover:bg-[#b25a48]`;
const secondary = `${button} border border-accent-gold text-[#f1e9da] hover:bg-white/5`;
const how = 'text-[0.95rem] leading-relaxed text-[#a8977a]';
const inline = 'text-[#e0b48f] underline underline-offset-2';

function Device({ id, name, children }: { id: string; name: string; children: React.ReactNode }) {
  return (
    <section data-device={id} className="mt-6 border-t border-[#4a4036] pt-3">
      <h2 className="my-2 text-[1.05rem] tracking-[0.08em] text-accent-gold">{name}</h2>
      {children}
    </section>
  );
}

export default async function ShelfBookPage({ params }: Props) {
  const { slug } = await params;
  const book = await getShelfBook(slug);
  if (!book) notFound();

  const colour = book.colour ?? book.eink!;
  const eink = book.eink ?? book.colour!;
  const hasEssay = posts.some((p) => p.slug === book.slug);

  return (
    <div className="min-h-screen bg-[#1b1814] text-[#f1e9da] flex flex-col">
      <SiteHeader variant="dark" />
      <main className="flex-1 px-5 pt-8 pb-16 text-center font-serif">
        <div className="mx-auto max-w-[30rem]">
          {book.cover && (
            /* eslint-disable-next-line @next/next/no-img-element */
            <img
              src={book.cover}
              alt={`${book.title}: the cover`}
              width={1600}
              height={2560}
              className="mx-auto h-auto w-full max-w-[22rem] rounded shadow-[0_10px_40px_#000]"
            />
          )}
          <h1 className="mt-5 mb-1 text-[2rem] leading-tight">{book.title}</h1>
          {book.subtitle && <p className="leading-relaxed text-[#d8cdb6]">{book.subtitle}</p>}
          <p className="mt-3 leading-relaxed text-[#d8cdb6]">The essay, then every page it quotes, with the scans.</p>

          <DeviceFirst>
            <Device id="ios" name="iPhone and iPad">
              <a className={primary} href={colour.url}>
                Open in Books ({colour.mb} MB)
              </a>
              <p className={how}>Tap, then “Open in Books”.</p>
            </Device>
            <Device id="android" name="Android">
              <a className={primary} href={colour.url} download>
                Download for Android ({colour.mb} MB)
              </a>
              <p className={how}>
                Then open the file in{' '}
                <a className={inline} href="https://play.google.com/store/apps/details?id=com.google.android.apps.books">
                  Google Play Books
                </a>{' '}
                (Library → ⋮ → Upload EPUB) or a free reader such as{' '}
                <a className={inline} href="https://play.google.com/store/apps/details?id=org.readera">
                  ReadEra
                </a>
                .
              </p>
            </Device>
            <Device id="kindle" name="Kindle and e-ink readers">
              <a className={secondary} href={eink.url} download>
                Download the e-ink edition ({eink.mb} MB)
              </a>
              <p className={how}>
                Send it to your Kindle at{' '}
                <a className={inline} href="https://www.amazon.com/sendtokindle">
                  amazon.com/sendtokindle
                </a>
                , or copy it to a Kobo or other e-reader.
              </p>
            </Device>
          </DeviceFirst>

          <p className="mt-8 border-t border-[#4a4036] pt-5">
            {hasEssay && (
              <>
                <Link className={inline} href={`/articles/${book.slug}`}>
                  Read the essay online
                </Link>
                {' · '}
              </>
            )}
            <Link className={inline} href="/shelf">
              All our books
            </Link>
          </p>
        </div>
      </main>
    </div>
  );
}
