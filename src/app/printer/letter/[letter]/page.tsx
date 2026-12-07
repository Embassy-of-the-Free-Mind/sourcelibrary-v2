import { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import SiteHeader from '@/components/layout/SiteHeader';
import { getReadDb } from '@/lib/mongodb';
import { siteOgImage } from '@/lib/og-locale';
import { listPrintersByLetter, printerUrl, printerYears } from '@/lib/printers';
import PrinterLetters from '../../PrinterLetters';

// Every printer under one letter (#1870). ISR; errors throw.
export const revalidate = 86400;
export const dynamicParams = true;
export async function generateStaticParams() {
  return [];
}

interface PageProps {
  params: Promise<{ letter: string }>;
}

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const { letter } = await params;
  const l = letter.toUpperCase();
  const title = `Printers: ${l} | Source Library`;
  const description = `Printers and firms beginning with ${l} whose books we hold, from the Universal Short Title Catalogue.`;
  return {
    title,
    description,
    alternates: { canonical: `/printer/letter/${l}` },
    openGraph: { title, description, images: [siteOgImage('en')] },
    twitter: { card: 'summary_large_image', title, description, images: [siteOgImage('en')] },
  };
}

export default async function PrintersByLetter({ params }: PageProps) {
  const { letter } = await params;
  const l = letter.toUpperCase();
  if (!/^[A-Z]$/.test(l)) notFound();
  const printers = await listPrintersByLetter(await getReadDb(), l);

  return (
    <>
      <SiteHeader variant="light" breadcrumbs={[{ label: 'Printers', href: '/printer' }]} />
      <div className="max-w-4xl mx-auto px-6 md:px-12 py-12 md:py-20">
        <h1 className="text-3xl md:text-4xl font-serif mb-2" style={{ color: 'var(--text-primary)' }}>
          Printers: {l}
        </h1>
        <p className="text-sm mb-8" style={{ color: 'var(--text-muted)' }}>
          {printers.length.toLocaleString('en-US')} {printers.length === 1 ? 'printer' : 'printers'}
        </p>
        <div className="mb-10"><PrinterLetters current={l} /></div>
        {printers.length === 0 ? (
          <p style={{ color: 'var(--text-muted)' }}>No printers under {l}.</p>
        ) : (
          <ul>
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
          </ul>
        )}
        <p className="mt-10 text-sm">
          <Link href="/printer" className="hover:underline" style={{ color: 'var(--accent-rust)' }}>Printers by holdings</Link>
        </p>
      </div>
    </>
  );
}
