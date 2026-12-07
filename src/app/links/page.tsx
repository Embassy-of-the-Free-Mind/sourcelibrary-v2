import Link from 'next/link';
import { posts, listedPosts, postHref } from '@/app/articles/posts';

// The "link in bio" page. Instagram (and Threads, Facebook, LinkedIn) point
// their one profile link here, so changing what readers see from a social
// profile is an edit to this file, not a trip to the phone app: Instagram only
// lets bio links be edited on mobile.
//
// To feature something new, change FEATURED_SLUG to an article slug from
// src/app/articles/posts.ts. Visits arrive tagged utm_content=link_in_bio by
// Instagram, so they show in analytics_pageviews under that tag.

const FEATURED_SLUG = 'first-thanksgiving-ceres-horn-of-plenty';

const LINKS: { title: string; note: string; href: string }[] = [
  {
    title: 'Source Library',
    note: 'Rare books on alchemy, Hermetica, Kabbalah and early science, with page images and English translations',
    href: '/',
  },
  {
    title: 'Podcast with Agrippa’s Diary',
    note: 'A conversation about the library (YouTube)',
    href: 'https://youtu.be/MBSFA2FmOj0',
  },
  {
    title: 'Beta launch of Source Library',
    note: 'Video (YouTube)',
    href: 'https://youtu.be/rovEIpwwT-w',
  },
  {
    title: 'Most of the Renaissance has never been read',
    note: 'Internet Archive Europe on Source Library',
    href: 'https://www.internetarchive.eu/2026/06/17/most-of-the-renaissance-has-never-been-read-source-library-is-opening-it/',
  },
];

export const metadata = {
  title: 'Links · Source Library',
  description: 'The current article and the main links for Source Library.',
  alternates: { canonical: '/links' },
};

export default function LinksPage() {
  const featured = posts.find((p) => p.slug === FEATURED_SLUG);
  const recent = listedPosts.filter((p) => p.slug !== FEATURED_SLUG).slice(0, 3);

  return (
    <main className="min-h-screen bg-[#fdfcf9]">
      <div className="max-w-[480px] mx-auto px-4 py-10">
        <header className="text-center mb-8">
          <Link href="/" className="text-2xl font-serif text-[#1a1612]" style={{ fontWeight: 400 }}>
            Source Library
          </Link>
          <p className="mt-2 text-[14px] font-body text-[#6b6560] leading-relaxed">
            Rare historical books, read and translated.
          </p>
        </header>

        {featured && (
          <Link
            href={postHref(featured)}
            className="block rounded-xl overflow-hidden border border-[#e8e4dc] hover:border-[#c9a86c] transition-colors bg-white mb-6"
          >
            {featured.image && (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={featured.image}
                alt={featured.imageAlt ?? ''}
                className="w-full aspect-[16/9] object-cover"
              />
            )}
            <div className="p-4">
              <p className="text-[11px] uppercase tracking-wider font-sans text-[#8a8480] mb-1">New article</p>
              <h1 className="text-[20px] font-serif text-[#1a1612] leading-snug" style={{ fontWeight: 400 }}>
                {featured.title}
              </h1>
              {featured.subtitle && (
                <p className="mt-1.5 text-[14px] font-body text-[#6b6560] leading-relaxed">{featured.subtitle}</p>
              )}
            </div>
          </Link>
        )}

        <ul className="space-y-3">
          {LINKS.map((l) => (
            <li key={l.href}>
              <a
                href={l.href}
                className="block rounded-xl border border-[#e8e4dc] hover:border-[#c9a86c] transition-colors bg-white px-4 py-3"
              >
                <span className="block text-[16px] font-serif text-[#1a1612]">{l.title}</span>
                <span className="block text-[13px] font-body text-[#8a8480] mt-0.5">{l.note}</span>
              </a>
            </li>
          ))}
        </ul>

        {recent.length > 0 && (
          <section className="mt-8">
            <h2 className="text-[11px] uppercase tracking-wider font-sans text-[#8a8480] mb-3">Recent articles</h2>
            <ul className="space-y-2">
              {recent.map((p) => (
                <li key={p.slug}>
                  <Link href={postHref(p)} className="text-[15px] font-serif text-[#1a1612] hover:text-[#9e4a3a]">
                    {p.title}
                  </Link>
                </li>
              ))}
            </ul>
            <Link href="/articles" className="inline-block mt-3 text-[13px] font-sans text-[#9e4a3a]">
              All articles
            </Link>
          </section>
        )}
      </div>
    </main>
  );
}
