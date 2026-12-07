import { Metadata } from 'next';
import Link from 'next/link';
import SiteHeader from '@/components/layout/SiteHeader';
import { getReadDb } from '@/lib/mongodb';
import { siteOgImage } from '@/lib/og-locale';
import { listPrintersByHoldings, printerUrl, printerYears } from '@/lib/printers';
import PrinterLetters from './PrinterLetters';

// Printers index (#1870). ISR with a numeric window; a failed read throws so
// ISR keeps serving the last good page (rendering-and-seo.md).
export const revalidate = 86400;

/** Printers with at least this many books are listed here; the rest by letter. */
const MIN_BOOKS = 5;

const title = 'Printers | Source Library';
const description = 'Browse the library by printer: Aldus Manutius, Froschauer, Estienne, Plantin, the Elzeviers and thousands more, with the books of each press we hold.';

export const metadata: Metadata = {
  title,
  description,
  alternates: { canonical: '/printer' },
  openGraph: { title, description, images: [siteOgImage('en')] },
  twitter: { card: 'summary_large_image', title, description, images: [siteOgImage('en')] },
};

export default async function PrintersIndex() {
  const db = await getReadDb();
  const [printers, total] = await Promise.all([
    listPrintersByHoldings(db, MIN_BOOKS),
    db.collection('printers').estimatedDocumentCount(), // corpus-number-ok: count of printer headings, not of books
  ]);

  return (
    <>
      <SiteHeader variant="light" breadcrumbs={[{ label: 'Browse', href: '/browse' }]} />
      <div className="max-w-4xl mx-auto px-6 md:px-12 py-12 md:py-20">
        <h1 className="text-3xl md:text-4xl font-serif mb-2" style={{ color: 'var(--text-primary)' }}>
          Printers
        </h1>
        <p className="text-lg mb-3" style={{ color: 'var(--text-muted)' }}>
          The presses behind our early printed books, from the Universal Short Title Catalogue.
        </p>
        <p className="text-sm mb-10 max-w-2xl" style={{ color: 'var(--text-muted)' }}>
          {total.toLocaleString('en-US')} printers and firms, each under USTC&apos;s own heading: heirs, firms
          and successive generations are kept apart, as USTC keeps them. A book is listed only where we have
          checked that our copy is the edition USTC describes. Places and years are those of the books we hold.
        </p>

        <section className="mb-12">
          <h2 className="text-xl font-serif mb-4" style={{ color: 'var(--text-primary)' }}>All printers, A–Z</h2>
          <PrinterLetters />
        </section>

        <section>
          <h2 className="text-xl font-serif mb-1" style={{ color: 'var(--text-primary)' }}>By holdings</h2>
          <p className="text-sm mb-6" style={{ color: 'var(--text-muted)' }}>
            {printers.length.toLocaleString('en-US')} printers with {MIN_BOOKS} or more of our books.
          </p>
          <ol>
            {printers.map(p => (
              <li key={p.slug} className="py-2.5 flex items-baseline gap-4 border-b" style={{ borderColor: 'var(--border-light)' }}>
                <Link
                  href={printerUrl(p.slug)}
                  className="flex-1 min-w-0 font-serif hover:underline"
                  style={{ color: 'var(--text-primary)' }}
                >
                  {p.name}
                  <span className="block sm:inline text-xs font-sans sm:ml-2" style={{ color: 'var(--text-faint)' }}>
                    {[p.places.map(pl => pl.place).join(', '), printerYears(p)].filter(Boolean).join(' · ')}
                  </span>
                </Link>
                <span className="text-sm tabular-nums shrink-0" style={{ color: 'var(--text-muted)' }}>
                  {p.book_count}
                </span>
              </li>
            ))}
          </ol>
        </section>
      </div>
    </>
  );
}
