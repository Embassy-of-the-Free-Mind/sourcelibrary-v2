import { Metadata } from 'next';
import Link from 'next/link';
import { headers } from 'next/headers';
import SiteHeader from '@/components/layout/SiteHeader';

export const metadata: Metadata = {
  title: 'Browse - Source Library',
  description: 'Browse the Source Library collection alphabetically by title, author, or publication year.',
  alternates: { canonical: '/browse' },
};

const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('');
const CENTURIES = [
  { label: 'Ancient', slug: 'ancient', range: 'Before 500 CE' },
  { label: 'Medieval', slug: 'medieval', range: '500–1400' },
  { label: '15th century', slug: '1400s', range: '1400–1499' },
  { label: '16th century', slug: '1500s', range: '1500–1599' },
  { label: '17th century', slug: '1600s', range: '1600–1699' },
  { label: '18th century', slug: '1700s', range: '1700–1799' },
  { label: '19th century', slug: '1800s', range: '1800–1899' },
  { label: '20th century', slug: '1900s', range: '1900–1930' },
];

export default async function BrowsePage() {
  const h = await headers();
  const tenantSlug = h.get('x-tenant-slug');
  const base = tenantSlug ? `/${tenantSlug}/browse` : '/browse';

  return (
    <>
      <SiteHeader variant="light" />
      <div className="max-w-[var(--container-wide)] mx-auto px-6 md:px-12 py-12 md:py-20">
        <h1 className="text-3xl md:text-4xl font-serif mb-2" style={{ color: 'var(--text-primary)' }}>
          Browse the Collection
        </h1>
        <p className="text-lg mb-12" style={{ color: 'var(--text-muted)' }}>
          Pre-built indexes for browsing without search.
        </p>

        {/* By Title */}
        <section className="mb-12">
          <h2 className="text-xl font-serif mb-4" style={{ color: 'var(--text-primary)' }}>
            By Title
          </h2>
          <div className="flex flex-wrap gap-2">
            {LETTERS.map(letter => (
              <Link
                key={letter}
                href={`${base}/titles/${letter}`}
                className="w-10 h-10 flex items-center justify-center rounded-lg text-sm font-medium transition-colors hover:opacity-80"
                style={{ background: 'var(--bg-warm)', color: 'var(--text-primary)', border: '1px solid var(--border-light)' }}
              >
                {letter}
              </Link>
            ))}
            {!tenantSlug && (
              <Link
                href={`${base}/titles/other`}
                className="h-10 px-3 flex items-center justify-center rounded-lg text-sm font-medium transition-colors hover:opacity-80"
                style={{ background: 'var(--bg-warm)', color: 'var(--text-primary)', border: '1px solid var(--border-light)' }}
              >
                Other scripts &amp; numbers
              </Link>
            )}
          </div>
        </section>

        {/* By Author */}
        <section className="mb-12">
          <h2 className="text-xl font-serif mb-4" style={{ color: 'var(--text-primary)' }}>
            By Author
          </h2>
          <div className="flex flex-wrap gap-2">
            {LETTERS.map(letter => (
              <Link
                key={letter}
                href={`${base}/authors/${letter}`}
                className="w-10 h-10 flex items-center justify-center rounded-lg text-sm font-medium transition-colors hover:opacity-80"
                style={{ background: 'var(--bg-warm)', color: 'var(--text-primary)', border: '1px solid var(--border-light)' }}
              >
                {letter}
              </Link>
            ))}
          </div>
        </section>

        {/* By Artist */}
        <section className="mb-12">
          <h2 className="text-xl font-serif mb-4" style={{ color: 'var(--text-primary)' }}>
            By Artist
          </h2>
          <p className="text-sm mb-4" style={{ color: 'var(--text-muted)' }}>
            Painters, engravers, and printmakers in the collection.
          </p>
          <div className="flex flex-wrap gap-2">
            {LETTERS.map(letter => (
              <Link
                key={letter}
                href={`${base}/artists/${letter}`}
                className="w-10 h-10 flex items-center justify-center rounded-lg text-sm font-medium transition-colors hover:opacity-80"
                style={{ background: 'var(--bg-warm)', color: 'var(--text-primary)', border: '1px solid var(--border-light)' }}
              >
                {letter}
              </Link>
            ))}
          </div>
        </section>

        {/* By Printer — global only: /printer is refused on tenant hosts (#1870) */}
        {!tenantSlug && (
          <section className="mb-12">
            <h2 className="text-xl font-serif mb-4" style={{ color: 'var(--text-primary)' }}>
              By Printer
            </h2>
            <p className="text-sm mb-4" style={{ color: 'var(--text-muted)' }}>
              The presses behind our early printed books: Aldus, Froschauer, Estienne, Plantin and thousands more.
            </p>
            <Link
              href="/printer"
              className="inline-flex items-center gap-2 rounded-lg px-4 py-3 text-sm font-medium transition-colors hover:opacity-80"
              style={{ background: 'var(--bg-warm)', color: 'var(--text-primary)', border: '1px solid var(--border-light)' }}
            >
              Browse by Printer →
            </Link>
          </section>
        )}

        {/* By Subject */}
        <section className="mb-12">
          <h2 className="text-xl font-serif mb-4" style={{ color: 'var(--text-primary)' }}>
            By Subject
          </h2>
          <p className="text-sm mb-4" style={{ color: 'var(--text-muted)' }}>
            Browse the illustrations in our books by what they show: alchemy, botany, geometry, emblems and more.
          </p>
          <Link
            href={`${base}/subjects`}
            className="inline-flex items-center gap-2 rounded-lg px-4 py-3 text-sm font-medium transition-colors hover:opacity-80"
            style={{ background: 'var(--bg-warm)', color: 'var(--text-primary)', border: '1px solid var(--border-light)' }}
          >
            Browse by Subject →
          </Link>
        </section>

        {/* By Period */}
        <section className="mb-12">
          <h2 className="text-xl font-serif mb-4" style={{ color: 'var(--text-primary)' }}>
            By Period
          </h2>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            {CENTURIES.map(c => (
              <Link
                key={c.slug}
                href={`${base}/years/${c.slug}`}
                className="rounded-lg p-4 transition-colors hover:opacity-80"
                style={{ background: 'var(--bg-warm)', border: '1px solid var(--border-light)' }}
              >
                <p className="font-medium text-sm" style={{ color: 'var(--text-primary)' }}>{c.label}</p>
                <p className="text-xs" style={{ color: 'var(--text-muted)' }}>{c.range}</p>
              </Link>
            ))}
          </div>
        </section>
      </div>
    </>
  );
}
