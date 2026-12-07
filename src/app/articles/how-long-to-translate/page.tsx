import { Metadata } from 'next';
import Link from 'next/link';
import ContentPageLayout, { ContentHeader } from '@/components/layout/ContentPageLayout';
import { withArticleMeta } from '@/lib/article-metadata';

// Every figure on this page is from the translation-gap census paper
// (docs/translation-gap-census-paper/paper-draft.md, v1.1, 2026-11-25); its ledger.json
// pairs each number with the file it comes from. Revised 25 November 2026 (#974).
const TITLE = 'How Long Would It Take to Translate the Renaissance?';
const DESCRIPTION =
  'We measured how many Renaissance Latin works are published in English for the first time each year: about 15. At that pace the rest would take about 7,500 years.';

export const metadata: Metadata = withArticleMeta('how-long-to-translate', {
  title: `${TITLE} - Articles - Source Library`,
  description: DESCRIPTION,
  openGraph: {
    images: [{ url: 'https://sourcelibrary.org/og-image.jpg', alt: 'Source Library: Digitizing and translating ancient texts' }],
    title: TITLE,
    description: DESCRIPTION,
  },
  twitter: {
    card: 'summary_large_image',
    images: [{ url: 'https://sourcelibrary.org/og-image.jpg', alt: 'Source Library: Digitizing and translating ancient texts' }],
  },
  alternates: {
    canonical: '/articles/how-long-to-translate',
  },
});

const P = 'text-secondary leading-relaxed mb-6 font-body';
const H2 = 'font-serif text-2xl md:text-3xl text-primary mt-12 mb-6';

// Paper §5: first English translations a year, 1980-2025, and years to translate the
// rest at that rate (stock in the rate's own unit), 95% intervals.
const PACE = [
  { what: 'Renaissance Latin', note: 'works composed in Latin by 15th–17th-century authors, first printed 1480–1620', rate: '14.9 (7.4 to 24.2)', years: '7,506 (4,637 to 15,080)', highlight: true },
  { what: 'Five vernaculars', note: 'German, French, Italian, Spanish and Dutch, works first printed 1400–1700', rate: '31.9 (16.7 to 49.8)', years: '13,534 (8,684 to 25,922)' },
  { what: 'Chinese', note: 'the whole 1782 imperial catalogue; its recent translations are almost all of pre-Ming classics', rate: '3.8 (2.3 to 5.6)', years: '2,592 (1,768 to 4,377)' },
];

export default function HowLongToTranslatePage() {
  return (
    <ContentPageLayout
      header={
        <ContentHeader feature image="https://images.sourcelibrary.org/artwork/art-usa-national-gallery-of-art0.jpg" imageAlt={"Detail of El Greco’s Saint Jerome, translator of the Vulgate: his hand on an open book beside an inkwell."} headerVariant="dark"
          title={TITLE}
          subtitle="We measured how many Renaissance Latin works reach English for the first time each year. At that pace the rest would take about 7,500 years."
        >
          <p className="text-stone-400 text-sm mt-4">31 May 2026, revised 25 November 2026 &middot; 7 min read</p>
        </ContentHeader>
      }
      bg="bg-cream"
    >

      <article className="prose-content max-w-none">
        <p className={P}>
          We first{' '}
          <Link href="/articles/untranslated-renaissance" className="text-accent-rust hover:underline">counted how much of the Renaissance has been translated into English</Link>,
          then{' '}
          <Link href="/articles/translation-rate" className="text-accent-rust hover:underline">how many new translations appear each year</Link>.
          This article does the division: at the current rate, how long would the rest take?
        </p>

        <p className={P}>
          For Renaissance Latin the answer is about 7,500 years. The 95% interval runs from 4,637
          to 15,080 years.
        </p>

        <p className={P}>
          <strong>Revised 25 November 2026.</strong> The first version of this article, published
          on 31 May, put the rate at 20 to 40 new translations a year, from catalogue tallies and
          the output of one translation series, and the remainder at about 355,000 works, for
          about ten thousand years. This version uses the measured figures of our{' '}
          <Link href="/articles/how-many-translated-into-english" className="text-accent-rust hover:underline">census of translations into English</Link>:
          a rate of about 15 works a year, found by searching random samples of works and checking
          every translation found at its source, over a remainder of 112,077 works. The table of
          rate scenarios has been replaced, and figures the census does not support have been
          removed.
        </p>

        <h2 className={H2}>The rate</h2>

        <p className={P}>
          A first translation is the first English version, complete or of a substantial part, of
          a work that had none. Retranslations do not count. To count first translations we did
          two things. Search agents read the lists of the publishers and series that bring out
          translations (I Tatti, Dumbarton Oaks, Loeb, the Other Voice, the Collected Works of
          Erasmus and others) without seeing our samples, giving 903 candidate titles in the seven
          literatures we studied. Then the random samples of the census supplied the recent first
          translations those lists do not hold, each weighted by how many works it stands for.
        </p>

        <p className={P}>
          From 1980 to 2025, about <strong className="text-stone-800">15 Renaissance Latin works a year</strong>{' '}
          (7.4 to 24.2) were published in English for the first time. Here a Renaissance Latin work
          is one written in Latin by an author of the fifteenth to seventeenth centuries, in a
          book first printed between 1480 and 1620.
        </p>

        <p className={P}>
          Most of them do not come from the series. With the samples&apos; recent translations
          added, the series lists held 13.2% of the recent Latin first translations. The rest appear in monographs, journals and
          appendices: a one-sheet riddle in a 2015 book, Thomas More&apos;s letter to Brixius in
          the Yale edition of his works. These meet the rule, but a reader may not count them.
          Leaving out those two and one case whose date is uncertain lowers the rate to 10.5 a
          year, because each sampled work stands for 82 clusters in the window. That is also why a count of the
          series alone makes the pace look slower than it is.
        </p>

        <h2 className={H2}>What is left</h2>

        <p className={P}>
          The Universal Short Title Catalogue lists the Latin editions printed in Europe from 1400
          to 1700. Grouped by author and title they form 366,205 clusters, and once the clusters
          that are really one work are merged, about 266,593 works. In a random sample of 2,000
          clusters from the books first printed 1480 to 1620, 1.7% (1.1% to 2.4%) of the works
          written in the Renaissance have been published in English. Counted in the same unit as
          the rate, the untranslated Renaissance works in that window number 112,077.
        </p>

        <h2 className={H2}>The division</h2>

        <p className={P}>
          112,077 works, at about 15 a year. The same division for the other literatures in the
          census:
        </p>

        <div className="bg-warm rounded-lg border border-border-light p-6 md:p-8 my-8 overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-border-medium">
                <th className="text-left py-2 text-secondary font-medium">Literature</th>
                <th className="text-right py-2 text-secondary font-medium px-4">First translations a year, 1980–2025</th>
                <th className="text-right py-2 text-secondary font-medium">Years to translate the rest</th>
              </tr>
            </thead>
            <tbody>
              {PACE.map((s) => (
                <tr key={s.what} className={`border-b border-border-light ${s.highlight ? 'bg-accent-rust/5' : ''}`}>
                  <td className="py-2.5 align-top">
                    <span className={`font-medium ${s.highlight ? 'text-accent-rust' : 'text-secondary'}`}>{s.what}</span>
                    <span className="block text-muted text-xs mt-0.5">{s.note}</span>
                  </td>
                  <td className="py-2.5 px-4 text-right tabular-nums align-top text-muted">{s.rate}</td>
                  <td className={`py-2.5 text-right tabular-nums align-top ${s.highlight ? 'text-accent-rust font-medium' : 'text-muted'}`}>{s.years}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="text-xs text-muted mt-4 font-body">
            95% intervals in brackets. The vernacular rate is counted in catalogue records rather
            than works, which overstates both the rate and the remainder, the rate more.
          </p>
        </div>

        <p className={P}>
          <strong className="text-stone-800">The vernaculars</strong> are faster, about 30 works a
          year, but the remainder is larger. The interval stays wide because only 4 new recent
          first translations turned up across the 993 vernacular works sampled in November. Removing one of them, a libretto
          translated in a CD booklet by an unnamed translator, lowers the rate from 31.9 to 30.6.
        </p>

        <p className={P}>
          <strong className="text-stone-800">Chinese</strong> has no measurable pace for the same
          period. The 3.8 a year is for the whole catalogue of the imperial library compiled in
          1782, the <em>Siku Quanshu Zongmu</em>, and its translations are of the old classics.
          Neither the series lists nor the sample held a single work written from 1368 to 1700.
        </p>

        <h2 className={H2}>Has it always been this slow?</h2>

        <p className={P}>
          For the vernaculars we could date every English translation the samples found, and the
          pace has not been steady. Weighted to the size of each language, about 16.6 works a year
          (11.9 to 21.9) first reached English before 1700, 5.0 a year from 1700 to 1899, 8.6 from
          1900 to 1979, and 31.8 (14.5 to 52.4) since 1980. The figure since 1980 is the highest, but it rests on 13 translations since 2000 and its interval
          overlaps the one before 1700, so we do not claim that translators are working faster
          now.
        </p>

        <p className={P}>
          These are measurements, not forecasts. If the Latin rate grew by 3% every year without
          stopping, the rest would be done in about 183 years; at 5%, in about 122.
        </p>

        <h2 className={H2}>What the number leaves out</h2>

        <p className={P}>
          It is an estimate for printed books only. Manuscripts are outside it, and so is
          everything printed after 1700. A translation that no online index lists, in a thesis or
          a small-press book, is invisible to every method we used, so the true number of
          translations may be higher than we count. And every verdict was made by an AI model;
          they have not yet been checked against a panel of human readers. The method, the
          samples and the limits are in the{' '}
          <Link href="/articles/how-many-translated-into-english" className="text-accent-rust hover:underline">companion article</Link>{' '}
          and the paper linked below.
        </p>

        <h2 className={H2}>What changed</h2>

        <p className={P}>
          The gap never closed because the cost of a translation was fixed at a human scale:
          months of a skilled person&rsquo;s life per book, and only so many such people. That is
          the budget behind the figures above. Machine translation has removed it. A current model
          reads a page of seventeenth-century Latin and returns a serviceable English draft in
          seconds.
        </p>

        <p className={P}>
          That does not make the machine a scholar. A fast translation is not a true one, and a
          model that has learned the music of a language can perform it over an emptiness. So the
          original has to stay beside the translation, and the reading, checking and judgment are
          still human work, of which there is now far more to do. Source Library is built on that
          arrangement: every translation shown beside the page it was made from. The question used
          to be whether anyone could afford the time to translate these books. Now it is whether we
          can read them well.
        </p>

        <p className="text-sm text-muted leading-relaxed mt-10 font-body">
          Sources: Universal Short Title Catalogue (St Andrews), grouped into works by Source
          Library (2026); publisher and series lists read in November 2026; <em>Siku Quanshu
          Zongmu</em> (1782), from Chinese Wikisource. Samples, verdicts, arithmetic and a ledger
          pairing every figure with its source:{' '}
          <a href="https://github.com/Embassy-of-the-Free-Mind/sourcelibrary-v2/blob/main/docs/translation-gap-census-paper/paper-draft.md" className="text-accent-rust hover:underline">the census paper</a>{' '}
          (draft, November 2026).
        </p>
      </article>

    </ContentPageLayout>
  );
}
