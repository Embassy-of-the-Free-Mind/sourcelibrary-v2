import { Metadata } from 'next';
import Link from 'next/link';
import ContentPageLayout, { ContentHeader } from '@/components/layout/ContentPageLayout';
import SourceQuote from '@/components/articles/SourceQuote';
import { withArticleMeta } from '@/lib/article-metadata';
import TranslationChart from './TranslationChart';
import BookGrid from './BookGrid';
import {
  CenturyChart, FirstShareChart, HostsChart, LanguageChart, OursSplitChart, ShelvesHeatmap,
} from './Charts';
import { EXPERIMENTS } from './figures';

// #2119. One article from five measurements (#2094, #2102, #2110, #2111, #2121), absorbing #2111's draft
// (/articles/english-translation-over-time, which now redirects here). Every number is in ./figures.ts or
// ./data.json with its source; recomputed 2026-12-10 from the private ops repo.

const SLUG = 'what-has-reached-english';
const GEMMA_ID = '69b185b8c4be2cdd0edc40fb';
const GEMMA = 'de-radio-astronomico-et-geometrico-frisius';
// Detail of the woodcut on scan 108, cropped from the archived page at full resolution.
const HERO = "/articles/what-has-reached-english/gemma-staff-river.jpg";
const HERO_ALT =
  'Woodcut from Gemma Frisius, On the Astronomical and Geometrical Staff (1545): an observer on a tower sights across a river to a second tower, with the lines of sight and the measured distance drawn in.';
const TITLE = 'What Has Reached English';
const SUBTITLE =
  'For three in four of the old books we have translated, we could find no other English. What five centuries of translators chose, and what they left.';
const DESCRIPTION =
  'For three in four of the old works Source Library has translated, we found no other English. What five centuries of translators chose, what they left, and where the free translations are.';

export const metadata: Metadata = withArticleMeta(SLUG, {
  title: `${TITLE} - Articles - Source Library`,
  description: DESCRIPTION,
  openGraph: { images: [{ url: HERO, alt: HERO_ALT }], title: TITLE, description: DESCRIPTION },
  twitter: { card: 'summary_large_image', images: [{ url: HERO, alt: HERO_ALT }] },
  alternates: { canonical: `/articles/${SLUG}` },
});

const H2 = 'text-2xl font-serif font-bold mt-14 mb-4 text-primary';
const P = 'text-secondary leading-relaxed mb-6';

// The order is the reader's, not the order the measurements were made in: the case, how common it is, why,
// which languages and subjects, where the free English is, and what ours are. Each section says its finding
// before its chart; intervals, upper bounds and search mechanics live in "How we measured" and the captions.
export default function WhatHasReachedEnglishPage() {
  return (
    <ContentPageLayout
      header={
        <ContentHeader
          feature
          headerVariant="dark"
          title={TITLE}
          subtitle={SUBTITLE}
          image={HERO}
          imageAlt={HERO_ALT}
        >
          <p className="text-stone-400 text-sm mt-4">10 December 2026 &middot; 10 min read</p>
        </ContentHeader>
      }
      bg="bg-cream"
    >
      <article className="prose-content max-w-none">
        <p className="text-xl text-secondary leading-relaxed mb-8">
          In 1545 Gemma Frisius, the Louvain mathematician who taught Mercator, published a manual for the
          cross-staff: a marked stick with a sliding cross-piece, for taking the height of a star or a tower, or
          the width of a river you cannot cross. We looked for an English translation of it in WorldCat, the
          shared catalogue of the world&rsquo;s libraries, in Open Library and on the web. We found none but our
          own.
        </p>

        <SourceQuote
          book={GEMMA}
          page={50}
          printedPage="fol. 21v"
          src={`https://images.sourcelibrary.org/pages/${GEMMA_ID}/0050.jpg`}
          pageAlt="Page of Gemma Frisius' Latin text with a woodcut of a man at lower right sighting along a cross-staff at the front of a large Renaissance building, lines running from his eye to its corners."
          source={
            <>
              Gemma Frisius, <em>On the Astronomical and Geometrical Staff</em> (1545)
            </>
          }
        >
          I cannot pass over in silence the great ease and convenience of our Staff. An architect or a painter
          can benefit from it when they wish to draw the entire face of a building onto a tablet.
        </SourceQuote>

        <p className={P}>
          <Link href={`/book/${GEMMA}`}>On the Astronomical and Geometrical Staff</Link> is not a rare case. It
          came up in a random sample of the works Source Library has translated, and most of the sample was like
          it. We spent a week measuring how much old writing has reached English. This is what we found:
        </p>

        <ul className="list-disc pl-6 space-y-2 text-secondary leading-relaxed mb-8">
          <li>
            For about three in four of the 20,526 works we have translated, we could find no other English
            translation.
          </li>
          <li>
            English publishers have translated old books for five centuries, but since 1700 about six in ten of
            the works they printed were in English already.
          </li>
          <li>
            Most of our Greek works had English already. Most of our Latin did not, and Latin is more than half
            of our library.
          </li>
          <li>
            In eleven subjects we sampled from the world&rsquo;s catalogues, the emptiest shelves are German, and
            the 1700s are the least translated century.
          </li>
          <li>
            The free English translations that do exist are spread over a handful of libraries. We list them
            below.
          </li>
        </ul>

        <h2 className={H2}>For three in four, we found no other English</h2>

        <p className={P}>
          We drew 670 of our translated works at random and searched for each in WorldCat, in Open Library and on
          the web. Weighted by language, for 74.8% we found no other English translation of any date. For
          another 10.6% an English translation exists but cannot be read free online. For 14.6% there is a free
          one somewhere else. Put the first two together and for about six in seven (85.4%) we found no English
          that is free to read online.
        </p>

        <OursSplitChart />

        <p className={P}>
          That is about 15,000 works for which ours is the only English we could find, most of them Latin and
          German. A search that finds nothing does not prove that nothing exists, so we ran the same search on
          books known to be in English to see how often it misses; the results are under &ldquo;How we
          measured&rdquo; at the end. A partial translation counted as English, which keeps our figure on the
          cautious side.
        </p>

        <h2 className={H2}>English keeps translating the same books</h2>

        <p className={P}>
          To see how this came about, we counted the English translations of works written before 1800 that
          WorldCat records, decade by decade from 1500. The chart shows first translations: works that reached
          English for the first time in that decade. The last column is Source Library.
        </p>

        <TranslationChart />

        <p className={P}>
          WorldCat shows about 50,000 first English translations of old works in five centuries. They came in
          bursts: the 1650s, when the Civil War presses printed{' '}
          <Link href="/book/the-divine-pymander-of-hermes-mercurius-trismegistus-in-everard?page=13">
            Everard&rsquo;s <em>Divine Pymander</em>
          </Link>{' '}
          among much else, the 1780s, the 1900s and the decades after 1960. The estimate for the busiest
          decade, the 1980s, is about 3,600, and each decade&rsquo;s estimate has a wide interval. For scale,
          the column on the right is the 15,000 or so works of ours for which we found no other English.
        </p>

        <p className={P}>
          Switch the chart to <em>all editions</em> and the counts are several times higher. In the 1960s
          English publishers printed about 19,500 editions of old works in translation, and about 2,200 of them
          were works new to English. The rest were reprints, or new versions of books already translated.
        </p>

        <FirstShareChart />

        <p className={P}>
          Before 1700, about seven in ten of the old works printed in English were appearing in English for the
          first time. Since 1700 it has been about four in ten. For the Greek and Latin classics it is close to
          none: 3% from 1700 to 1849, 1% from 1850 to 1949, and none in our sample since 1950. Almost every
          English Homer, Cicero or Plato of the last three centuries replaced an earlier one.
        </p>

        <h2 className={H2}>Most of our Greek had English already, most of our Latin did not</h2>

        <p className={P}>
          Whether a work had English already varies a great deal with the language it was written in. For each language we
          drew a random sample of the works we have translated and searched for any other English translation.
        </p>

        <LanguageChart />

        <p className={P}>
          Of the 40 Greek works we sampled, 29 already had an English translation, and for 15 it was free online. French and
          Italian are near half. German, Dutch, Chinese and Tibetan are at about one in four or five. Chinese has
          English for one work in five but free English for one in forty: the translations that exist are modern
          and sold.
        </p>

        <p className={P}>
          Latin is at the bottom, and Latin is more than half of everything we have translated. Of 265 Latin
          works, 40 had any other English (15%). Inside Latin the split is sharp. More than half of our Latin is
          university print: disputations, dissertations, orations, theses and occasional verse. Of 150 of those,
          two had English. Of the rest, the manuals like Gemma&rsquo;s, the letters, poems and treatises, a third
          did.
        </p>

        <p className={P}>
          Some of what we hold was in English long before us. Oxford&rsquo;s Electronic Text Corpus of Sumerian
          Literature (ETCSL) has published free English for our Sumerian hymns, such as{' '}
          <Link href="/book/a-hymn-to-inana-for-ishme-dagan-ishme-dagan-k">A hymn to Inana for Išme-Dagan</Link>,
          since the late 1990s. The life of Milarepa in{' '}
          <Link href="/book/mi-la-ras-pa-l-rnam-thar-collection">our Tibetan copy</Link> has been in English since
          1928, in Kazi Dawa-Samdup&rsquo;s translation edited by W. Y. Evans-Wentz, which is free at the Internet
          Archive.
        </p>

        <h2 className={H2}>The emptiest shelves</h2>

        <p className={P}>
          Our library is one collection, so we also looked outside it. For eleven subjects close to ours, from
          alchemy to botany, we drew about 30 works at a time from what WorldCat files under each subject, in
          each main language, printed between 1450 and 1800, and searched for any English translation. Each
          number in the table is the percentage of works with none.
        </p>

        <ShelvesHeatmap />

        <p className={P}>
          No subject is close to fully translated. The share with no English runs from 43% for Hermetism to 75%
          for Cabala. The emptiest single shelf is German astrology: of 29 works drawn at random, none had an
          English translation that we could find. German mathematics and astronomy (1 of 30), Italian astrology
          (1 of 30) and Hebrew Cabala (4 of 29) are close behind. (The table adjusts these counts for the
          translations a search misses, which is why German astrology shows 90% and not 100%.) The fullest are the mystics in Italian, the
          Hermetic writings in Latin, and the French and Dutch versions of the Rosicrucian manifestos, which were
          in English early.
        </p>

        <p className={P}>
          These are works a cataloguer gave a subject heading to, and such works are better known than old print
          as a whole. So the figures are for comparing one shelf with another, and are not a headline for old
          print in general.
        </p>

        <CenturyChart />

        <p className={P}>
          The date of a book matters as much as its subject. The eighteenth century is the least translated. In
          the subjects at the centre of our collection, 14% of the works printed in the 1700s have English,
          against 38% of those printed in the 1500s. Among these subjects, the shelf that most needs a
          translator is late and German.
        </p>

        <h2 className={H2}>Where to read old books in English for free</h2>

        <p className={P}>
          For some traditions there is a specialist library, and that is the place to start.{' '}
          <a href="https://scaife.perseus.org/">Perseus</a> has the Greek and Latin classics: 2,699 works in all
          its languages. <a href="https://www.sefaria.org/">Sefaria</a> has Jewish texts, 461 titles with
          English. <a href="https://84000.co/">84000</a> has published 629 translations from the Tibetan Buddhist
          canon, and <a href="https://etcsl.orinst.ox.ac.uk/">ETCSL</a> has Sumerian literature. The Loeb
          Classical Library has about 520 volumes, but it is paid.
        </p>

        <p className={P}>
          For everything else, the two largest free libraries of old books are{' '}
          <a href="https://www.hathitrust.org/">HathiTrust</a> and the{' '}
          <a href="https://archive.org/">Internet Archive</a>. We read their catalogues for English translations
          of works written before 1800 that anyone can read in full, and merged editions and reprints so that
          each work is counted once.
        </p>

        <HostsChart />

        <p className={P}>
          HathiTrust holds about 5,100 such works and the Internet Archive about 8,100. Many are in both, so
          together they hold about 10,300. The closest comparison on our side is the 16,554 of our translated
          works that have an edition printed before 1800, which is more than either library holds. Very little
          of it repeats what they have. Of 200 of our works that we checked, 18 were also free at HathiTrust or
          the Internet Archive, about one in eleven.
        </p>

        <h2 className={H2}>How our translations differ</h2>

        <p className={P}>
          About 15,000 works with no other English that we could find is a large number. For scale, WorldCat
          records about 18,800 first English translations of old works for the eighty years since 1950. The two
          are not the same kind of thing. A printed translation is usually edited, annotated and reviewed. Ours are made with AI, and
          many are short works: disputations of a few leaves as well as treatises. Each one sits beside the page
          it translates, so that any reader can check it against the original.
        </p>

        <p className={P}>These are six of the books from our samples for which we found no other English:</p>

        <BookGrid />

        <p className={P}>
          Gemma&rsquo;s manual is the first. Böckler&rsquo;s{' '}
          <Link href="/book/theatrum-machinarum-novum-neuvermehrter-schauplatz-der-bockler">
            New Theater of Machines
          </Link>{' '}
          (1673) is a German engineer&rsquo;s book of mills and pumps, plate after plate. Glareanus&rsquo;s{' '}
          <Link href="/book/henrici-glareani-poetae-laureati-de-geographia-liber-unus-glareanus">On Geography</Link>{' '}
          (1528) is a Swiss humanist&rsquo;s short textbook of geography. Puteanus&rsquo;s{' '}
          <Link href="/book/modulata-pallas-sive-septem-discrimina-vocum-ad-harmonicae-puteanus">Modulated Pallas</Link>{' '}
          (1599) proposed a seven-syllable way of singing the scale. George of Trebizond&rsquo;s{' '}
          <Link href="/book/dialectica-breuis-trebizond">Brief Dialectics</Link> was a Renaissance logic textbook,
          and Paulus de Middelburgo&rsquo;s{' '}
          <Link href="/book/prognosticon-anni-1482-paulus-de-middelburg">Prognostication for the Year 1482</Link>{' '}
          an astrologer&rsquo;s forecast printed in Venice the year before.
        </p>

        <section className="not-prose mt-14 rounded-lg border border-border-medium bg-warm px-5 py-6 md:px-8 font-body text-secondary leading-relaxed">
          <h2 className="text-2xl font-serif font-bold mb-4 text-primary">How we measured</h2>
          <ul className="list-disc pl-5 space-y-3 text-[15px]">
            <li>
              <strong className="text-primary">Sampling.</strong> Every figure comes from random samples with fixed
              seeds: 520 of the 20,524 works our library had translated on the day of the draw, drawn so that small languages were not left to chance, plus
              a second sample of 150 Latin works; 2,680 WorldCat records across 53 decades; 1,470 works across 49
              subject and language cells.
            </li>
            <li>
              <strong className="text-primary">Two independent sources.</strong> Each work was searched in WorldCat,
              and every work it found no English for was searched again in Open Library and on the web, which found
              English for about one in fourteen of them. For Latin a third search looked inside anthologies,
              journals and theses.
            </li>
            <li>
              <strong className="text-primary">Tests on known translations.</strong> Works known to be in English went through
              the same steps: Boethius, Kepler, Agrippa, Erasmus and Paracelsus (all found); 18 famous translations
              from Golding&rsquo;s Ovid (1567) on (all found); Jowett&rsquo;s Plato, Legge&rsquo;s Chinese classics
              and four more at the two free hosts (five of six found at both); ten Latin works whose English is printed
              inside another book (eight found).
            </li>
            <li>
              <strong className="text-primary">Weighting and intervals.</strong> Each language&rsquo;s rate is weighted by how many
              works we hold in it, so the totals describe the library and not the sample. The 95% intervals are
              under each chart: for the share with no other English, 71.1% to 78.5%. Every figure has a date: the
              library grows each week, and the shares will drift.
            </li>
            <li>
              <strong className="text-primary">The decade counts.</strong> The WorldCat records were English-language
              books whose record says they are translated, 50 sampled per decade (80 in the 1500s). Each was
              classified by a model reader (a second reader agreed on 39 of 40), and the totals are corrected for
              the 71% of translations the search finds.
            </li>
            <li>
              <strong className="text-primary">The two free libraries.</strong> The counts for HathiTrust and the
              Internet Archive are estimates: about 5,100 works (95% interval 3,500 to 6,900), about 8,100 (5,400
              to 11,000), and about 10,300 together (7,700 to 13,100). They cover works written before 1800, so
              the fair comparison is with the 16,554 of our translated works that have an edition printed before
              1800. If every translation the count missed were a different work, HathiTrust would hold at most
              about 8,900 and the Internet Archive about 15,700, both below our 16,554; the two together could
              hold at most about 18,600.
            </li>
            <li>
              <strong className="text-primary">Limits.</strong> WorldCat counts editions and records; we count works,
              and the hosts were counted with an automatic work key, corrected by hand-checked samples. Google Books
              and paid databases were not counted. A Tibetan &ldquo;work&rdquo; in our count is a canon volume of
              up to 78 texts, counted as having English if any text in it has some, mostly through the 84000
              project. Our Sumerian texts already have free English at ETCSL. Each verdict was made once, by a model
              reader. The five Latin books in the grid above were also searched for inside anthologies, journals
              and theses.
            </li>
          </ul>
          <p className="mt-5 text-sm">
            The full methods, with every interval:{' '}
            <a href={EXPERIMENTS.ours}>our works with no other English (#2094)</a>,{' '}
            <a href={EXPERIMENTS.latin}>the second Latin sample (#2121)</a>,{' '}
            <a href={EXPERIMENTS.hosts}>free translations by host (#2102)</a>,{' '}
            <a href={EXPERIMENTS.shelves}>untranslated shelves (#2110)</a> and{' '}
            <a href={EXPERIMENTS.decades}>five centuries of English translation (#2111)</a>. Measured 10 December 2026.
          </p>
        </section>
      </article>
    </ContentPageLayout>
  );
}
