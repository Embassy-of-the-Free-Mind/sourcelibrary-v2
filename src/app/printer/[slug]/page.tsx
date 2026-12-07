import { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import SiteHeader from '@/components/layout/SiteHeader';
import AuthorBibliography from '@/components/browse/AuthorBibliography';
import { getReadDb } from '@/lib/mongodb';
import { getBookThumbnailUrl } from '@/lib/utils';
import { translationPercent } from '@/lib/translation-completeness';
import { ftRenderProps } from '@/lib/first-translation/render';
import { siteOgImage } from '@/lib/og-locale';
import { citableUstcId } from '@/lib/ustc-citation';
import { getPrinter, listPrintersSameSurname, printerUrl, printerYears, type PrinterDoc } from '@/lib/printers';

// Printer page (#1870): everything we hold from one press, by USTC's heading.
// ISR like /author: the data changes only when the printers build runs. Errors
// throw (no rendered fallback), so a failed render never freezes the page.
export const revalidate = 86400;
export const dynamicParams = true;
export async function generateStaticParams() {
  return [];
}

interface PageProps {
  params: Promise<{ slug: string }>;
}

/** The slug as stored, or null for a malformed escape (a crafted `%` URL 404s, never 500s). */
function slugParam(slug: string): string | null {
  try { return decodeURIComponent(slug); } catch { return null; }
}

const BOOK_PROJECTION = {
  ustc_id: 1, 'edition_external_ids.ustc_scope': 1, 'edition_external_ids.ustc': 1,
  _id: 0, id: 1, slug: 1, title: 1, display_title: 1, author: 1, language: 1, published: 1, year: 1,
  thumbnail: 1, thumbnail_blob: 1, image_display: 1, image_thumb: 1,
  pages_count: 1, pages_ocr: 1, pages_translated: 1, pages_blank: 1, pages_translatable: 1,
  is_first_translation: 1, preview: 1,
  'translation_verification.disposition': 1,
  'first_translation.verdict': 1, 'first_translation.evidence_strength': 1,
  'first_translation.our_completeness': 1,
  'source_language_screen.verdict': 1, 'translator_author_screen.verdict': 1,
  publisher: 1, place_of_publication: 1, publication_place: 1, place_published: 1, place: 1,
};

async function loadPrinter(slug: string) {
  const db = await getReadDb();
  const key = slugParam(slug);
  if (!key) return null;
  const printer = await getPrinter(db, key);
  if (!printer) return null;
  const refs = new Map(printer.books.map(b => [b.id, b]));
  const [raw, sameSurname] = await Promise.all([
    // Live books only: the build is a snapshot, and a book hidden since then
    // must not reappear here.
    db.collection('books').find(
      { id: { $in: [...refs.keys()] }, visible: true, pages_count: { $gt: 0 } },
      { projection: BOOK_PROJECTION, maxTimeMS: 10000 },
    ).toArray(),
    listPrintersSameSurname(db, printer),
  ]);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const books = (raw as Record<string, any>[])
    // Re-check the USTC link at render: a book whose link was demoted or moved
    // to another edition since the build must not stay under this press.
    .filter((b) => { const ref = refs.get(b.id as string); return !!ref && citableUstcId(b) === String(ref.sn); })
    .map((b) => {
    const ft = ftRenderProps(b);
    const {
      first_translation: _ft, translation_verification: _tv,
      source_language_screen: _sls, translator_author_screen: _tas,
      ustc_id: _ui, edition_external_ids: _eei,
      ...rest
    } = b;
    const ref = refs.get(b.id as string);
    return {
      ...(rest as Record<string, unknown>),
      id: b.id as string,
      title: (b.title as string) || '',
      display_title: (b.display_title as string) || undefined,
      author: (b.author as string) || '',
      language: (b.language as string) || '',
      published: (b.published as string) || '',
      // Our catalogue year first; USTC's year for the edition when we have none.
      year: (b.year as number | undefined) ?? ref?.year ?? undefined,
      pages_count: (b.pages_count as number) || 0,
      pages_translated: (b.pages_translated as number) || 0,
      translation_percent: translationPercent(b),
      ft_disposition: ft.disposition,
      ft_claim: ft.claim,
      thumbnail: getBookThumbnailUrl(b) || undefined,
      thumbnail_blob: (b.thumbnail_blob as string) || undefined,
      _role: ref?.role,
    };
  }).sort((a, b) => (a.year ?? 9999) - (b.year ?? 9999) || a.title.localeCompare(b.title));
  return { printer, books, sameSurname };
}

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const { slug } = await params;
  const db = await getReadDb();
  const key = slugParam(slug);
  const p = key ? await getPrinter(db, key) : null;
  if (!p) return { title: 'Printer not found | Source Library' };
  const years = printerYears(p);
  const place = p.places[0]?.place;
  const title = `${p.name}, printer | Source Library`;
  const description = `${p.book_count} book${p.book_count === 1 ? '' : 's'} printed by ${p.name}${place ? ` (${place}${years ? `, ${years}` : ''})` : ''} to read in Source Library, with page images, transcriptions and translations.`;
  return {
    title,
    description,
    alternates: { canonical: printerUrl(p.slug) },
    openGraph: { title, description, images: [siteOgImage('en')] },
    twitter: { card: 'summary_large_image', title, description, images: [siteOgImage('en')] },
  };
}

function placesLine(p: PrinterDoc): string | null {
  if (!p.places.length) return null;
  return p.places.map(pl => pl.place).join(' · ');
}

export default async function PrinterPage({ params }: PageProps) {
  const { slug } = await params;
  const data = await loadPrinter(slug);
  if (!data || data.books.length === 0) notFound();
  const { printer, books, sameSurname } = data;

  const years = printerYears(printer);
  const places = placesLine(printer);
  const variants = (printer.variants ?? []).filter(v => v !== printer.name);
  const secondNamed = books.filter(b => b._role === 'printer_2').length;
  const languages = [...books.reduce((m, b) => m.set(b.language, (m.get(b.language) || 0) + 1), new Map<string, number>())]
    .filter(([l]) => l)
    .sort((a, b) => b[1] - a[1])
    .map(([l]) => l);

  return (
    <div className="min-h-screen" style={{ background: 'var(--bg-cream)' }}>
      <SiteHeader variant="light" breadcrumbs={[{ label: 'Printers', href: '/printer' }]} />

      <div className="bg-gradient-to-b from-stone-800 to-stone-900 text-white">
        <div className="max-w-5xl mx-auto px-4 py-12 sm:py-16">
          <p className="text-stone-400 text-xs uppercase tracking-wide">Printer</p>
          <h1 className="text-3xl sm:text-4xl font-serif font-bold mt-1">{printer.name}</h1>
          {(places || years) && (
            <p className="text-stone-400 mt-2 text-lg">
              {places}{places && years ? ', ' : ''}{years}
            </p>
          )}
          {variants.length > 0 && (
            <p className="text-stone-500 mt-2 text-xs">Also catalogued as: {variants.join(' · ')}</p>
          )}
          <div className="flex flex-wrap items-center gap-4 mt-5 text-sm">
            <span className="text-accent-gold font-medium">
              {books.length} book{books.length !== 1 ? 's' : ''} in the library
            </span>
            {languages.length > 0 && <span className="text-stone-400">{languages.join(', ')}</span>}
          </div>
          <p className="text-stone-400 mt-4 text-sm max-w-2xl leading-relaxed">
            The printer, place and dates are those of the Universal Short Title Catalogue (USTC) for each
            edition, listed here only where we have checked that our copy is that edition.
            {years && ' The years are those of the books we hold, not the whole career.'}
            {secondNamed > 0 && ` In ${secondNamed} of them USTC names this press second, after another printer.`}
          </p>
          {sameSurname.length > 0 && (
            <p className="text-stone-400 mt-4 text-sm max-w-3xl leading-relaxed">
              <span className="text-stone-500">Other printers named {printer.surname}: </span>
              {sameSurname.slice(0, 12).map((s, i) => (
                <span key={s.slug}>
                  {i > 0 && ' · '}
                  <Link href={printerUrl(s.slug)} className="text-accent-gold hover:underline">{s.name}</Link>
                  <span className="text-stone-500"> ({s.book_count})</span>
                </span>
              ))}
            </p>
          )}
        </div>
      </div>

      <main className="max-w-6xl mx-auto px-6 md:px-12 py-8 md:py-12 space-y-12">
        <AuthorBibliography
          heading={`Books printed by ${printer.name}`}
          defaultView="grid"
          showAuthor
          books={books.map(({ _role: _r, ...b }) => b)}
        />

        <p className="text-sm" style={{ color: 'var(--text-muted)' }}>
          <Link href="/printer" className="hover:underline" style={{ color: 'var(--accent-rust)' }}>All printers</Link>
        </p>
      </main>
    </div>
  );
}
