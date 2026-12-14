import Link from 'next/link';
import SiteHeader from '@/components/layout/SiteHeader';
import { formatUpdateShort, type SiteUpdate } from '@/lib/site-updates';

/**
 * The top of the update log: a picture from the library behind the title, and a line saying how fresh the log is.
 * The picture is Stradanus's printing shop ("Impressio librorum", from the Nova Reperta, the "new discoveries"),
 * as reproduced in a book we hold; the credit links to that page. Server-rendered from the same entries as the
 * list (no fetch), so the freshness line is as current as the build.
 *
 * PRIOR ART: ContentHeader (src/components/layout/ContentPageLayout.tsx) draws a title over a background picture,
 * but puts any extra content (here, the freshness line and the credit) below the picture, outside the band. This
 * keeps its band, gradient and type and places both inside it.
 */

const PICTURE = '/images/updates-hero-impressio-librorum.jpg';
// Ferdinando Ongania, Early Venetian Printing Illustrated (1889), the page with the plate.
const PICTURE_SOURCE = '/book/699200cd7c226bdd25f9805f?page=30';

export default function UpdatesHero({ all }: { all: SiteUpdate[] }) {
  const newest = all[0];
  // "This week" is the seven days ending on the newest entry, so the line never goes stale between releases.
  const since = newest ? new Date(Date.parse(`${newest.date}T00:00:00Z`) - 6 * 86_400_000).toISOString().slice(0, 10) : '';
  const thisWeek = all.filter((e) => e.date >= since).length;

  return (
    <>
      <SiteHeader />
      <div className="relative overflow-hidden text-white min-h-[300px] md:min-h-[380px] flex flex-col justify-end">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={PICTURE}
          alt="A sixteenth-century printing shop: compositors setting type, a pressman at the press, printed sheets hung to dry"
          className="absolute inset-0 w-full h-full object-cover object-[center_45%]"
        />
        <div className="absolute inset-0" style={{ background: 'rgba(26,22,18,0.45)' }} />
        <div className="absolute inset-0" style={{ background: 'linear-gradient(to top, rgba(26,22,18,0.95) 0%, rgba(26,22,18,0.8) 35%, rgba(26,22,18,0.35) 70%, rgba(26,22,18,0.2) 100%)' }} />

        <div className="relative w-full max-w-[var(--container-narrow)] mx-auto px-6 md:px-12 pt-20 pb-10 md:pb-12 animate-fade-in-up">
          {newest && (
            <p className="m-0 mb-4 text-xs font-semibold uppercase tracking-[0.14em] text-accent-gold drop-shadow-[0_1px_4px_rgba(0,0,0,0.6)]">
              Updated <time dateTime={newest.date}>{formatUpdateShort(newest.date)}</time>
              <span className="text-stone-300"> · {thisWeek} {thisWeek === 1 ? 'change' : 'changes'} this week</span>
            </p>
          )}
          <h1 className="font-serif text-4xl md:text-5xl tracking-tight mb-4 drop-shadow-[0_2px_12px_rgba(0,0,0,0.4)]">What’s new</h1>
          <p className="m-0 text-lg md:text-xl text-stone-300 font-body leading-relaxed drop-shadow-[0_1px_6px_rgba(0,0,0,0.3)]">
            New pages, collections and tools, and what we changed or fixed, each with a link to where you can see it.
          </p>
        </div>

        <p className="absolute right-3 bottom-2 m-0 text-[11px] text-stone-400">
          <Link href={PICTURE_SOURCE} className="hover:text-white hover:underline">
            The printing shop, after Stradanus, <i>Nova Reperta</i>
          </Link>
        </p>
      </div>
    </>
  );
}
