import Link from 'next/link';
import HomeAbout from '@/components/home/HomeAbout';
import HomeJoin from '@/components/home/HomeJoin';
import HeroSection from '@/components/layout/HeroSection';
import AskTheSourceBand from '@/components/home/AskTheSourceBand';
import HomePageSchema from '@/components/seo/HomePageSchema';
import EditorialSpread, { featuredBookHref } from '@/components/prototype/EditorialSpread';
import BookSlider, { type MiniBook } from '@/components/BookSlider';
import GalleryMasonry from '@/components/GalleryMasonry';
import PictureMapSpread from '@/components/home/PictureMapSpread';
import ResearchNotesSlider from '@/components/home/ResearchNotesSlider';
import { listedPosts as ARTICLES } from '@/app/articles/posts';
import RecentlyRead from '@/components/home/RecentlyRead';
import CuratedShowcase from '@/components/home/CuratedShowcase';
import SubjectIndex from '@/components/home/SubjectIndex';
import { type HomeData } from '@/lib/home-data';
import CollectionCardImage from '@/components/collections/CollectionCardImage';
import { HOME_STRINGS, NATIVE_SHELF_LANGUAGE, NATIVE_SUBJECT_SHELVES, type HomeLang, collectionName } from '@/lib/home-i18n';
import { localePath, readsOriginal } from '@/lib/locale-path';

// The newest twelve articles for the homepage slider (posts.ts is the one list).
// Only the kinds drawn from the books (stories, reading tours, interactive
// pieces): research notes and "from the library" posts are about how the
// library is run — reading costs, counts — and sat between the stories as if
// they were stories (#1898). They stay on /articles.
const HOME_ARTICLE_KINDS = new Set(['stories', 'tours', 'interactive']);
const NEWEST_ARTICLES = [...ARTICLES]
  .filter((post) => HOME_ARTICLE_KINDS.has(post.kind))
  .sort((a, b) => (Date.parse(b.date) || 0) - (Date.parse(a.date) || 0))
  .slice(0, 12);

// Shared homepage body. The English `/` route renders it with lang="en"; the
// Spanish `/es` route with lang="es". Keeping a single component means the two
// language editions can never silently diverge in structure.

export default function HomeView({ data, lang }: { data: HomeData; lang: HomeLang }) {
  const t = HOME_STRINGS[lang];
  // Every link on this page that HAS a twin keeps the locale; the rest (gallery,
  // catalog, browse, podcast, blog…) are returned untouched by localePath and go
  // to their English page rather than a 404. See .claude/docs/i18n.md rule 5.
  const lp = (href: string) => localePath(href, lang);
  const { featuredItems, discoverBooks, recentlyTranslated, mostLiked, galleryPlates, counts, collections, curatedShowcase, spanishCollection, localizedCollectionCounts, nativeShelf, nativeShelfTotal, beginnerShelf, untranslatedShelf, subjectShelves } = data;
  const subjectShelvesText = NATIVE_SUBJECT_SHELVES[lang];
  const hasShowcase = curatedShowcase.items.length > 0;
  // The hero's "Start reading" link (#76) opens the lead book of the featured
  // collection draw: a curated, translated pick (its band shows on the other
  // language homepages; see below). None loaded, no link.
  const leadBook = featuredItems[0]?.books[0];
  const startReadingHref = leadBook ? featuredBookHref(leadBook, lang) : undefined;
  const nf = (n: number) => n.toLocaleString(t.locale);
  // The subject index's count. On /es it also says how many of the collection's
  // books can actually be READ in Spanish — the same thing /es/collections
  // tells you, and the only number there a Spanish visitor can act on. Empty
  // suffix on `/`, where every book is already in the page's language. A
  // collection of artworks rather than books (Leonardo's notebooks) counts
  // its artworks instead of reading "0 books".
  const indexCount = (col: { slug: string; book_count: number; total_book_count?: number; artwork_count?: number }) => {
    const localized = localizedCollectionCounts[col.slug] ?? 0;
    // `book_count` is the books READABLE IN ENGLISH; `total_book_count` is every
    // visible member (visibility-and-stats.md). A Spanish edition is made from
    // the English, so its count is a part of `book_count`. A Latin book is
    // Latin whether or not it has been translated, so on /la the whole it is a
    // part of is every member: against `book_count` the line read "1,730 libri
    // · 2,839 Latine" (#6254).
    const books = readsOriginal(lang) ? Math.max(col.total_book_count ?? 0, col.book_count) : col.book_count;
    const base = books > 0
      ? `${nf(books)} ${t.booksLabel}`
      : (col.artwork_count ?? 0) > 0 ? `${nf(col.artwork_count ?? 0)} ${t.artworksLabel}` : '';
    // A part larger than its whole means the stored counter is stale; show the
    // whole alone rather than a line that contradicts itself.
    return localized > 0 && localized <= books ? `${base} · ${nf(localized)} ${t.inThisLanguage}` : base;
  };

  return (
    // `lang` on the wrapper, as the book page does: the root layout's <html> is
    // always "en", and a screen reader or a translator needs to know this page
    // is Spanish or Latin.
    <div className="min-h-screen" lang={lang === 'en' ? undefined : lang}>
      <HomePageSchema books={discoverBooks} bookCount={counts.totalBooks} translatedCount={counts.readableInEnglish} />

      {/* Video Hero */}
      <HeroSection lang={lang} startReadingHref={startReadingHref} />

      {/* Read in Spanish — the first thing under the hero on /es, because it is
          the one section whose BOOKS (not just chrome) are in the visitor's
          language. One card, the same block /es/collections leads with, opening
          the full Spanish list; the `/es` prefix on the link is the only thing
          that decides reading language (.claude/docs/i18n.md rule 6).
          spanishCollection is null on the English homepage, so nothing renders there. */}
      {spanishCollection && (
        <section className="bg-white py-10 md:py-14">
          <div className="px-6 md:px-12 max-w-[1500px] mx-auto">
            <Link
              href={lp(`/collections/${spanishCollection.slug}`)}
              className="group grid sm:grid-cols-[minmax(0,1fr)_minmax(0,2fr)] gap-0 overflow-hidden rounded-lg border border-border-light bg-white hover:border-accent-rust/40 hover:shadow-md transition-[border-color,box-shadow]"
            >
              <div className="relative aspect-square sm:aspect-auto sm:min-h-[220px]">
                <CollectionCardImage candidates={spanishCollection.imageCandidates} alt="" sizes="(max-width: 640px) 100vw, 33vw" priority />
              </div>
              <div className="p-6 sm:p-8 flex flex-col justify-center">
                <p className="text-xs uppercase tracking-[0.2em] text-accent-rust mb-2">{t.spanishHeading}</p>
                <h2 className="text-2xl sm:text-3xl font-serif text-primary mb-2 group-hover:text-accent-rust transition-colors">{spanishCollection.name}</h2>
                <p className="text-muted leading-relaxed mb-4">{t.spanishSubtitle}</p>
                <p className="text-sm text-secondary">{nf(spanishCollection.bookCount)} {t.booksLabel} &rarr;</p>
              </div>
            </Link>
          </div>
        </section>
      )}

      {/* Libri Latini — the first thing under the hero on /la, for the same
          reason the Spanish card leads /es: it is the one section whose BOOKS
          are in the visitor's language (#6254). Every card opens `/la/book/…`,
          where the reader shows the Latin text first. Empty, so unrendered, on
          the other homepages. */}
      {nativeShelf.length > 0 && (
        <section className="bg-white py-10 md:py-14">
          <div className="px-6 md:px-12 max-w-[1500px] mx-auto">
            <div className="flex items-end justify-between gap-4 mb-3">
              <h2 className="text-3xl md:text-4xl text-primary font-serif">
                {t.nativeShelfHeading}
              </h2>
              <Link
                href={lp(`/search?language=${NATIVE_SHELF_LANGUAGE[lang] ?? ''}`)}
                className="text-sm text-muted hover:text-accent-rust transition-colors whitespace-nowrap hidden sm:inline-flex"
              >
                {t.nativeShelfAll} &rarr;
              </Link>
            </div>
            <p className="text-muted mb-6 max-w-2xl">
              {nativeShelfTotal > 0 && t.nativeShelfTotal ? t.nativeShelfTotal(nativeShelfTotal) : t.nativeShelfSubtitle}
            </p>
            <BookSlider books={nativeShelf as unknown as MiniBook[]} lang={lang} />
          </div>
        </section>
      )}

      {/* Tironibus — readable Latin, hand-picked and ordered easiest first
          (#6278). The anchor is the link a teacher shares with a class:
          sourcelibrary.org/la#tironibus. */}
      {beginnerShelf.length > 0 && (
        <section id="tironibus" className="bg-white pb-10 md:pb-14 scroll-mt-20">
          <div className="px-6 md:px-12 max-w-[1500px] mx-auto">
            <h2 className="text-3xl md:text-4xl text-primary font-serif mb-3">
              {t.beginnerShelfHeading}
            </h2>
            <p className="text-muted mb-6 max-w-2xl">
              {t.beginnerShelfSubtitle}
            </p>
            <BookSlider books={beginnerShelf as unknown as MiniBook[]} lang={lang} />
          </div>
        </section>
      )}

      {/* Nondum conversi — the Latin books not readable in English, most read
          first, with the live count (#6278). For a neo-Latinist the list of
          work not yet done here. Scans-only books are in: a Latinist reads the
          scan. Only `/la` fills it. Anchor: sourcelibrary.org/la#nondum-conversi. */}
      {untranslatedShelf && untranslatedShelf.books.length > 0 && (
        <section id="nondum-conversi" className="bg-white pb-10 md:pb-14 scroll-mt-20">
          <div className="px-6 md:px-12 max-w-[1500px] mx-auto">
            <h2 className="text-3xl md:text-4xl text-primary font-serif mb-3">
              {t.untranslatedShelfHeading}
            </h2>
            <p className="text-muted mb-6 max-w-2xl">
              {t.untranslatedShelfSubtitle(untranslatedShelf.total)}
            </p>
            <BookSlider books={untranslatedShelf.books as unknown as MiniBook[]} lang={lang} />
          </div>
        </section>
      )}

      {/* Collections — two jobs, kept apart. The showcase leads: four curated
          exhibitions with a one-line hook each, one large and three beside it,
          because a small argued selection is what makes someone open a
          collection. The subject index follows as plain navigation: every
          top-level collection with its count, in the pinned reading order, no
          images, so the whole library is one glance away without competing
          with the showcase. The corpus stats belong to the index (they describe
          the whole library), not to the section heading. */}
      <section id="library" className="bg-gradient-to-b from-[#f6f3ee] to-[#f3ede6] py-16 md:py-24">
        <div className="px-6 md:px-12 max-w-[1500px] mx-auto">
          <div className="flex items-end justify-between gap-4 mb-8 md:mb-10">
            <div>
              {hasShowcase && (
                <p className="text-xs uppercase tracking-[0.2em] text-accent-rust mb-2">{t.showcaseEyebrow}</p>
              )}
              <h2 className="text-3xl md:text-4xl text-primary font-serif">
                {t.collectionsHeading}
              </h2>
              {hasShowcase && (
                <p className="text-muted mt-2 max-w-2xl">{t.showcaseSubtitle}</p>
              )}
            </div>
            {hasShowcase && (
              <Link
                href="/curated"
                className="text-sm text-muted hover:text-accent-rust transition-colors whitespace-nowrap hidden sm:inline-flex"
              >
                {t.allExhibitions(curatedShowcase.total)} &rarr;
              </Link>
            )}
          </div>

          {hasShowcase && (
            <>
              <CuratedShowcase
                // The one-line hooks are English prose. On an original-text site
                // the card carries its name in the page's language alone rather
                // than a translated title over an English sentence (#6278).
                items={readsOriginal(lang)
                  ? curatedShowcase.items.map((item) => ({ ...item, name: collectionName(lang, item.slug, item.name), subtitle: '' }))
                  : curatedShowcase.items}
                lang={lang}
                countLabel={(item) => `${nf(item.book_count)} ${t.booksLabel}`}
              />
              <div className="mt-6 sm:hidden">
                <Link href="/curated" className="text-sm text-accent-rust hover:underline">
                  {t.allExhibitions(curatedShowcase.total)} &rarr;
                </Link>
              </div>
            </>
          )}

          {/* Subject index */}
          <div className={hasShowcase ? 'mt-14 md:mt-20 pt-10 md:pt-12 border-t border-border-light' : ''}>
            <div className="flex items-end justify-between gap-4 mb-6">
              <div>
                <h3 className="text-2xl md:text-3xl text-primary font-serif">
                  {t.bySubjectHeading}
                </h3>
                <p className="text-muted mt-2">
                  {t.bySubjectLead}{' '}
                  <Link href="/library" className="hover:text-accent-rust transition-colors">{nf(counts.totalBooks)} {t.booksLabel}</Link>
                  {' '}&middot;{' '}
                  <Link href={lp('/search?has_translation=true')} className="hover:text-accent-rust transition-colors">{nf(counts.readableInEnglish)} {t.translationsLabel}</Link>
                  {' '}&middot;{' '}
                  <Link href={lp('/search?first_translation=true')} className="hover:text-accent-rust transition-colors">{nf(counts.firstTranslationCount)} {t.firstTimeLabel}</Link>
                  {counts.artworkCount > 0 && (
                    <>
                      {' '}&middot;{' '}
                      <Link href="/artwork" className="hover:text-accent-rust transition-colors">{nf(counts.artworkCount)} {t.artworksLabel}</Link>
                    </>
                  )}
                  {counts.illustrationCount > 0 && (
                    <>
                      {' '}&middot;{' '}
                      <Link href="/browse/subjects" className="hover:text-accent-rust transition-colors">{nf(counts.illustrationCount)} {t.illustrationsLabel}</Link>
                    </>
                  )}
                </p>
              </div>
              <Link
                href="/library"
                className="hidden md:inline-flex h-11 items-center gap-2 px-5 bg-primary text-sm font-medium text-white hover:bg-primary/80 transition-colors whitespace-nowrap"
              >
                {t.browseCatalog}
                <span className="text-xs">&rarr;</span>
              </Link>
            </div>

            <SubjectIndex
              items={collections.map((col) => ({
                slug: col.slug,
                href: lp(`/collections/${col.slug}`),
                name: collectionName(lang, col.slug, col.name),
                count: indexCount(col),
              }))}
              initialCount={12}
              showMoreLabel={t.seeMore(Math.max(0, collections.length - 12))}
            />

            <div className="mt-6 flex items-center justify-between">
              <Link
                href="/curated"
                className="group inline-flex items-center gap-2 text-sm text-accent-rust hover:text-accent-rust/80 transition-colors"
              >
                {t.curatedExhibitions}
                <span className="group-hover:translate-x-0.5 transition-transform">&rarr;</span>
              </Link>
              <Link
                href={lp('/collections')}
                className="text-sm text-muted hover:text-accent-rust transition-colors"
              >
                {t.allCollections} &rarr;
              </Link>
            </div>
          </div>
        </div>
      </section>

      {/* Recently looked at — personalized slider from the signed-in reader's
          history, tucked right under the collections grid. Self-hides for
          anonymous visitors and readers with no history. */}
      <RecentlyRead lang={lang} />

      {/* Recently translated — the same slider as the Mycology collection's
          "First translations" band, auto-filled with the 15 works most recently
          brought into a modern translation site-wide (Supabase last_translation_at).
          Hidden if the catalog query returns nothing. */}
      {recentlyTranslated.length > 0 && (
        <section className="bg-white py-16 md:py-24">
          <div className="px-6 md:px-12 max-w-[1500px] mx-auto">
            <div className="flex items-end justify-between gap-4 mb-3">
              <h2 className="text-3xl md:text-4xl text-primary font-serif">
                {t.recentlyTranslatedHeading}
              </h2>
              <Link
                // On /es the band holds Spanish editions, so "see all" is the
                // Spanish list, not the English catalog (#7496).
                href={spanishCollection ? lp(`/collections/${spanishCollection.slug}`) : '/library?sort=last_translated'}
                className="hidden sm:inline-flex h-11 items-center gap-2 px-5 bg-primary text-sm font-medium text-white hover:bg-primary/80 transition-colors whitespace-nowrap"
              >
                {t.browseCatalog}
                <span className="text-xs">&rarr;</span>
              </Link>
            </div>
            <p className="text-muted mb-6 max-w-2xl">
              {t.recentlyTranslatedSubtitle}
              {!spanishCollection && (
                <>
                  {' '}
                  <Link href="/new-in-english" className="underline hover:text-primary">
                    See everything new this week
                  </Link>
                </>
              )}
            </p>
            <BookSlider books={recentlyTranslated as unknown as MiniBook[]} lang={lang} />
          </div>
        </section>
      )}

      {/* Ask the source — the librarian's front door. Placed after the
          collections grid so the invitation lands once the visitor has seen
          the breadth of the library, and so it doesn't stack a second input
          box right under the hero sign-up. */}
      <AskTheSourceBand lang={lang} />

      {/* Subject shelves — native-first homepages only (`/zh`), in the slot the
          featured band fills elsewhere: one row per subject, every book written
          in the page's language. Empty, so unrendered, on the other homepages. */}
      {subjectShelves.length > 0 && subjectShelvesText && (
        <section className="bg-white py-16 md:py-24">
          <div className="px-6 md:px-12 max-w-[1500px] mx-auto">
            <h2 className="text-3xl md:text-4xl text-primary font-serif mb-10">
              {subjectShelvesText.heading}
            </h2>
            <div className="space-y-12">
              {subjectShelves.map((shelf) => (
                <div key={shelf.slug}>
                  <div className="flex items-end justify-between gap-4 mb-4">
                    <h3 className="text-2xl text-primary font-serif">{shelf.heading}</h3>
                    <Link
                      href={lp(`/collections/${shelf.slug}`)}
                      className="text-sm text-muted hover:text-accent-rust transition-colors whitespace-nowrap"
                    >
                      {subjectShelvesText.allLabel} &rarr;
                    </Link>
                  </div>
                  <BookSlider books={shelf.books as unknown as MiniBook[]} lang={lang} />
                </div>
              ))}
            </div>
          </div>
        </section>
      )}

      {/* Featured Collection — editorial spread. Not on the English homepage: it
          was a second collection feature, drawn at random every minute, six
          screens below the collections showcase that already does this job
          (#1898). The other homepages keep it: on /es it is the band of books
          with a Spanish edition (#7098, #7496). */}
      {lang !== 'en' && featuredItems.length > 0 && (
        <EditorialSpread
          collection={featuredItems[0].collection}
          books={featuredItems[0].books}
          lang={lang}
        />
      )}

      {/* Gallery — true-height masonry (Mycology-style), capped and faded into
          the page, filled with high-quality illustrations from across the whole
          library. */}
      {galleryPlates.length > 0 && (
        <section className="bg-warm py-16 md:py-24">
          <div className="px-6 md:px-12 max-w-[1500px] mx-auto">
            <h2 className="text-3xl md:text-4xl text-primary mb-3 font-serif">
              {t.galleryHeading}
            </h2>
            <p className="text-muted mb-10 max-w-2xl">
              {t.gallerySubtitle}
            </p>
            <div
              className="relative max-h-[560px] sm:max-h-[1000px] lg:max-h-[1200px] overflow-hidden"
              style={{
                maskImage: 'linear-gradient(to bottom, #000 80%, transparent)',
                WebkitMaskImage: 'linear-gradient(to bottom, #000 80%, transparent)',
              }}
            >
              <GalleryMasonry plates={galleryPlates} />
            </div>
            {counts.illustrationCount > 0 && (
              <div className="mt-8 flex justify-center">
                <Link
                  href="/gallery"
                  className="h-11 inline-flex items-center gap-2 px-5 bg-primary text-sm font-medium text-white hover:bg-primary/80 transition-colors"
                >
                  {t.galleryViewAll(counts.illustrationCount)}
                  <span className="text-xs">&rarr;</span>
                </Link>
              </div>
            )}
          </div>
        </section>
      )}

      {/* The Picture Map, featured like a collection, right after the gallery band:
          the reader has just seen a wall of pictures, and this is all of them (#1574).
          English only, as the map's own page is. */}
      {lang === 'en' && <PictureMapSpread />}

      {/* Readers' favorites — the most-liked books, each card showing its ♥
          count, with an invitation to like. Placed after the gallery, not
          beside "Recently translated", so two book sliders never stack. Hidden
          until at least a few books clear the minimum (MOST_LIKED_MIN in
          home-data.ts), so the shelf never shows a row of lonely single votes. */}
      {mostLiked.length >= 5 && (
        <section className="bg-white py-16 md:py-24">
          <div className="px-6 md:px-12 max-w-[1500px] mx-auto">
            <div className="flex items-end justify-between gap-4 mb-3">
              <h2 className="text-3xl md:text-4xl text-primary font-serif">
                {t.mostLikedHeading}
              </h2>
            </div>
            <p className="text-muted mb-6 max-w-2xl">
              {t.mostLikedSubtitle}
            </p>
            <BookSlider books={mostLiked as unknown as MiniBook[]} lang={lang} />
          </div>
        </section>
      )}

      {/* Articles: the newest twelve */}
      <section className="bg-gradient-to-b from-[#f6f3ee] to-[#f3ede6] py-16 md:py-24">
        <div className="px-6 md:px-12 max-w-[1500px] mx-auto">
          <ResearchNotesSlider
            posts={NEWEST_ARTICLES}
            heading={t.blogHeading}
            subtitle={t.blogSubtitle}
            allLabel={t.blogAllPosts}
          />
        </div>
      </section>

      {/* About, then support: the why, then the how */}
      <HomeAbout lang={lang} />
      <HomeJoin lang={lang} />

    </div>
  );
}
