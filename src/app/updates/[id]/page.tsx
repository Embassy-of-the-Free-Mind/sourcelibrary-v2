import type { Metadata } from 'next';
import Image from 'next/image';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import ContentPageLayout from '@/components/layout/ContentPageLayout';
import SiteHeader from '@/components/layout/SiteHeader';
import ShareButton from '@/components/ui/ShareButton';
import { KIND_LABEL, findSiteUpdate, formatUpdateDay, loadSiteUpdates, updatePath } from '@/lib/site-updates';

/**
 * One update on its own page: the link to post on social media. Its share card is the entry's picture, so a post
 * about the Picture Map previews as the Picture Map, not as the generic site card. The page itself is short: the
 * picture, what changed, the way in, and a few other recent highlights for someone who arrived from a post.
 *
 * Prerendered at build for every entry, like /updates (no fetch, no request data); an unknown id is a 404.
 */

export const dynamicParams = false;

export function generateStaticParams() {
  return loadSiteUpdates().map((e) => ({ id: e.id }));
}

const LINK = 'text-accent-rust hover:underline';

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }): Promise<Metadata> {
  const { id } = await params;
  const e = findSiteUpdate(id);
  if (!e) return {};
  const title = `${e.title} | What’s New | Source Library`;
  const url = `https://sourcelibrary.org${updatePath(e)}`;
  const images = e.image ? [{ url: e.image, width: 1200, height: 630, alt: e.imageAlt }] : undefined;
  return {
    title,
    description: e.text,
    alternates: { canonical: updatePath(e) },
    openGraph: { title: e.title, description: e.text, url, type: 'article', siteName: 'Source Library', ...(images && { images }) },
    twitter: { card: 'summary_large_image', title: e.title, description: e.text, ...(images && { images }) },
  };
}

export default async function UpdateEntryPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const all = loadSiteUpdates();
  const e = all.find((x) => x.id === id);
  if (!e) notFound();
  const more = all.filter((x) => x.highlight && x.image && x.id !== e.id && x.image !== e.image).slice(0, 3);

  return (
    <ContentPageLayout maxWidth="narrow" header={<SiteHeader />}>
      <p className="text-sm mb-6">
        <Link href="/updates" className={LINK}><span aria-hidden="true">&larr;</span> What’s new</Link>
      </p>

      <article>
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1 text-sm text-muted">
          <span className="border border-accent-rust px-1.5 py-px text-xs font-semibold uppercase tracking-wide text-primary">
            {KIND_LABEL[e.kind]}
          </span>
          <time dateTime={e.date}>{formatUpdateDay(e.date)}</time>
        </div>
        <h1 className="font-serif text-4xl leading-tight text-primary mt-3 mb-5">{e.title}</h1>

        {e.image && (
          <Link href={e.href ?? '/updates'} className="block border border-light overflow-hidden mb-6">
            <Image src={e.image} alt={e.imageAlt ?? ''} width={1200} height={630} sizes="(min-width: 768px) 640px, 100vw" priority className="w-full h-auto" />
          </Link>
        )}

        <p className="text-lg text-secondary leading-relaxed m-0">{e.text}</p>

        <div className="mt-6 flex flex-wrap items-center gap-4">
          {e.href && (
            <Link href={e.href} className="inline-flex items-center gap-2 bg-accent-rust px-4 py-2 text-sm font-semibold text-white hover:opacity-90">
              {e.linkLabel} <span aria-hidden="true">&rarr;</span>
            </Link>
          )}
          <ShareButton variant="icon" label="Share" title={e.title} url={`https://sourcelibrary.org${updatePath(e)}`} surface="updates_entry" />
        </div>
      </article>

      {more.length > 0 && (
        <section className="mt-14 border-t border-light pt-8">
          <h2 className="font-sans text-sm font-semibold uppercase tracking-wide text-muted mb-5">More that is new</h2>
          <ul className="list-none p-0 m-0 grid gap-6 sm:grid-cols-3">
            {more.map((m) => (
              <li key={m.id}>
                <Link href={updatePath(m)} className="group block">
                  {m.image && (
                    <Image src={m.image} alt="" width={1200} height={630} sizes="(min-width: 640px) 200px, 100vw" className="w-full h-auto border border-light mb-2 group-hover:opacity-90" />
                  )}
                  <span className="font-sans font-semibold text-primary group-hover:text-accent-rust leading-snug">{m.title}</span>
                </Link>
              </li>
            ))}
          </ul>
          <p className="mt-6 text-sm">
            <Link href="/updates" className={LINK}>Everything that is new <span aria-hidden="true">&rarr;</span></Link>
          </p>
        </section>
      )}
    </ContentPageLayout>
  );
}
