import { Metadata } from 'next';
import Link from 'next/link';
import ContentPageLayout, { ContentHeader } from '@/components/layout/ContentPageLayout';
import PageFigure from '@/components/articles/PageFigure';
import { withArticleMeta } from '@/lib/article-metadata';
import { ByLanguageChart, LatinShareChart } from './Charts';

const HERO = 'https://images.sourcelibrary.org/archived/6a19bfb49b13f9ea2b27283f/13.jpg';
const HERO_ALT =
  'Title page of The Divine Pymander of Hermes Mercurius Trismegistus (London, 1650), in a printed border: translated formerly out of the Arabick into Greek, thence into Latine and Dutch, and now into English by Doctor Everard.';
const TITLE = 'How Many Old Books Have Been Translated into English?';
const DESCRIPTION =
  'Of about 678,000 works printed in six European languages from 1400 to 1700, about 8,900 have been published in English: 1.3%. How we counted, and what it leaves out.';

export const metadata: Metadata = withArticleMeta('how-many-translated-into-english', {
  title: `${TITLE} - Articles - Source Library`,
  description: DESCRIPTION,
  openGraph: { images: [{ url: HERO, alt: HERO_ALT }], title: TITLE, description: DESCRIPTION },
  twitter: { card: 'summary_large_image', images: [{ url: HERO, alt: HERO_ALT }] },
  alternates: { canonical: '/articles/how-many-translated-into-english' },
});

const TH = 'text-left font-medium text-primary py-2 pr-4 border-b border-border-light';
const TD = 'py-2 pr-4 align-top border-b border-border-light text-secondary';
const P = 'text-secondary leading-relaxed mb-6 font-body';
const H2 = 'font-serif text-2xl md:text-3xl text-primary mb-6';

function Table({ head, rows }: { head: string[]; rows: string[][] }) {
  return (
    <div className="overflow-x-auto mb-8">
      <table className="w-full text-sm font-body">
        <thead>
          <tr>{head.map((h) => <th key={h} className={TH}>{h}</th>)}</tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i}>{r.map((c, j) => <td key={j} className={TD}>{c}</td>)}</tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export default function HowManyTranslatedPage() {
  return (
    <ContentPageLayout
      header={
        <ContentHeader feature headerVariant="dark"
          title={TITLE}
          subtitle="A count for the books printed in Europe from 1400 to 1700, and how fast the rest is being translated"
          image={HERO}
          imageAlt={HERO_ALT}
        >
          <p className="text-stone-400 text-sm mt-4">2 November 2026, revised 25 November 2026 &middot; 8 min read</p>
        </ContentHeader>
      }
      bg="bg-cream"
    >
      <article className="prose-content max-w-none">
        <p className="text-xl text-secondary leading-relaxed mb-8 font-body">
          Of about 678,000 works printed from 1400 to 1700 in Latin, German, French, Italian,
          Spanish and Dutch, about 8,900 were written in that language and have ever been published
          in English, whole or in a substantial part. That is 1.3%, about one work in 76. The range
          is 7,000 to 11,400. Nobody had counted this before, because there is no list to count.
          This is how we estimated it.
        </p>
        <p className={P}>
          In 1650 John Everard&apos;s{' '}
          <Link href="/book/the-divine-pymander-of-hermes-mercurius-trismegistus-in-everard?page=13">Divine Pymander</Link>{' '}
          gave English readers the Corpus Hermeticum for the first time. Its title page traces the
          text&apos;s journey &ldquo;out of the Arabick into Greek, and thence into Latine, and Dutch,
          and now out of the Original into English&rdquo;. Most of what Europe printed in its first
          two centuries of printing never made that last step.
        </p>
        <p className={P}>
          An earlier version of this article, published on 2 November, gave 18,000 to 39,000 of
          815,000. The new count is lower for three reasons, set out below: it counts works rather
          than catalogue records, it leaves out newspaper issues, and every translation the searches
          found was checked again at its source.
        </p>

        <hr className="border-border-light my-12" />

        <section className="mb-16">
          <h2 className={H2}>Why nobody knows</h2>
          <p className={P}>
            There is a good census of what was printed. The Universal Short Title Catalogue at St
            Andrews aims to list every surviving edition printed in Europe before 1700. Grouping the
            editions of the same text gives works: 266,593 in Latin and 410,977 in the five
            vernaculars, once newspaper issues are left out. The method and its limits are in{' '}
            <Link href="/articles/how-much-in-english">How Much of the Written Past Can You Read in English?</Link>
          </p>
          <p className={P}>
            There is no census of translations. UNESCO&apos;s Index Translationum, the nearest thing,
            covers only recent decades, and even there it holds only 53.8% of the Latin works with a
            1979&ndash;2009 English edition listed in some other catalogue. Library catalogues record
            many translations, but they rarely say which work a translation is of, in a form a
            computer can match to a sixteenth-century edition. A translation may also survive only
            as a chapter in an anthology or an appendix to a thesis. So the question &ldquo;has this
            ever been translated?&rdquo; cannot be answered by looking it up. It has to be searched
            for, one work at a time.
          </p>
        </section>

        <section className="mb-16">
          <h2 className={H2}>Counting by sample</h2>
          <p className={P}>
            Searching every work would take years. Searching a random sample takes days, and the
            share found in the sample, multiplied by the number of works, gives the total. We drew
            1,000 works at random in each of the five vernaculars and 3,000 in Latin, in two draws.
            Two AI search agents, each blind to the other, looked for a published English
            translation of each work and gave their source. (In the November Latin sample the second
            agent read only the first one&apos;s finds and a tenth of the rest.) A third model then opened the source for
            every work either agent called translated, and for every disagreement, and made the final
            call: is this really an English translation of this work, and was the work first
            written in this language?
          </p>
          <ByLanguageChart />
          <Table
            head={['Language', 'Works printed 1400–1700', 'Written in the language and in English', 'Share']}
            rows={[
              ['Latin', '266,593', '4,248 (2,802 to 5,821)', '1.59%'],
              ['French', '95,806', '2,189 (1,324 to 3,181)', '2.28%'],
              ['German', '144,823', '973 (258 to 2,360)', '0.67%'],
              ['Italian', '64,620', '601 (272 to 989)', '0.93%'],
              ['Dutch', '47,223', '593 (250 to 1,135)', '1.26%'],
              ['Spanish', '58,505', '328 (146 to 579)', '0.56%'],
              ['All six', '677,570', '8,932 (7,011 to 11,351)', '1.32%'],
            ]}
          />
          <p className={P}>
            The ranges are 95% intervals. They cover the sampling, an estimate of what both search
            agents missed, and the correction for catalogue records described below. They do not
            cover translations that cannot be found online at all, which comes up at the end.
          </p>
          <p className={P}>
            &ldquo;In English&rdquo; here includes translations of a substantial part, and
            translations of any date. Two thirds of the vernacular works in English were translated
            before 1800, often while the book was still current. Fewer have a complete English
            translation made since 1900: measured in a slightly different count, 0.2% of works in
            Dutch and between 0.71% and 0.82% in each of the other four vernaculars.
          </p>
        </section>

        <section className="mb-16">
          <h2 className={H2}>Three corrections</h2>
          <p className={P}>
            <strong>Works, not records.</strong> A catalogue groups editions by their title wording,
            so one famous book printed under several titles becomes several records. Famous books are
            also the translated ones, so counting records inflates the translated side most. Checking
            each translated record in the samples against the others, between about a quarter and two
            thirds of them turned out to be another record&apos;s work. In the five vernaculars the
            correction takes the count from 8,607 records to 4,684 works.
          </p>
          <p className={P}>
            <strong>No newspaper issues.</strong> The catalogue counts each issue of a newspaper as a
            separate item: 69,646 of the German items, 17,599 of the French and 20,958 of the Dutch.
            Nobody translates a newspaper issue as a work, so they are left out of the totals.
          </p>
          <p className={P}>
            <strong>Written in the language.</strong> Many editions the searches found in English
            were not works first written in that language. A German version of a Spanish devotional
            book belongs to Spanish, not German, and a French printing of the <em>London Gazette</em> was
            a translation from English to begin with. Only works first written in the language
            count for it.
          </p>
          <p className={P}>
            The Latin figure changed most. A sample of 1,000 Latin works searched in June put the
            translated share of Latin works written in the Renaissance at 6.7%. When the third model
            reopened the sources for that sample, it rejected seven of the translations in the
            largest part of it; each had been found by one search agent alone. That brought the June
            figure to 4.5%. A new sample of 2,000, searched in November and checked the same way,
            gives 2.9%. Why the two samples still differ by 1.6 points we have not been able to
            explain. This article uses the November sample, because it is larger and every
            translation in it was checked at its source.
          </p>
          <LatinShareChart />
        </section>

        <section className="mb-16">
          <h2 className={H2}>Latin: the classics and the rest</h2>
          <p className={P}>
            The presses of the period printed ancient and medieval Latin as well as new books.
            Counting every Latin work in the same sample, whoever wrote it, 13.75% are in English.
            Counting only works written by authors of the fifteenth to seventeenth centuries, the
            share is 4.03%. The classics are in English; the Renaissance mostly is not. Philemon
            Holland&apos;s{' '}
            <Link href="/book/the-historie-of-the-world-commonly-called-the-naturall-trans?page=11">Pliny</Link>{' '}
            of 1601 is the kind of translation that makes the first figure high.
          </p>
          <div className="max-w-md mx-auto">
            <PageFigure
              src="https://images.sourcelibrary.org/archived/69ee4f2e6dd925d126f430a7/11.jpg"
              alt="Title page of The Historie of the World, Commonly Called the Naturall Historie of C. Plinius Secundus, translated into English by Philemon Holland, London, Adam Islip, 1601, with an engraved oval of the heavens."
              href="/book/the-historie-of-the-world-commonly-called-the-naturall-trans?page=11"
              source={<>Pliny the Elder, <em>The Historie of the World</em>, translated by Philemon Holland (London, 1601)</>}
              credit="Digitised by Google"
            />
          </div>
          <p className={P}>
            The figure usually quoted for Renaissance Latin is Debora Shuger&apos;s &ldquo;roughly
            90%&rdquo; untranslated. By our count it is nearer 98%: of the Latin works written in the
            Renaissance, 1.7% (1.1% to 2.4%) have been published in English.
          </p>
        </section>

        <section className="mb-16">
          <h2 className={H2}>How fast the gap is closing</h2>
          <p className={P}>
            To measure the pace, we read the lists of the publishers and series that bring out
            translations (I Tatti, Dumbarton Oaks, Loeb, the Collected Works of Erasmus, the Other
            Voice and others) and added the recent first translations the samples found that those
            lists do not hold. From 1980 to 2025, about 15 Renaissance Latin works a year (7.4 to
            24.2) were published in English for the first time. At that rate the rest would take
            about 7,500 years. If the rate grew by 3% every year, it would take about 183 years; at
            5%, about 122.
          </p>
          <p className={P}>
            Most of these first translations do not come from the series. They appear in scholarly
            monographs, journals and appendices: a one-sheet riddle in a 2015 book, Thomas More&apos;s
            letter to Brixius in the Yale edition of his works. Leave out those two and one uncertain
            case, and the rate falls to about 10 a year. For the five vernaculars together the rate
            is about 30 works a year.
          </p>
        </section>

        <section className="mb-16">
          <h2 className={H2}>The same count for Chinese</h2>
          <p className={P}>
            The method works for any literature with a catalogue of its works. We applied it to the
            10,254 works in the catalogue of the Chinese imperial library compiled in 1782, the{' '}
            <em>Siku Quanshu Zongmu</em>. About 2.8% of them are in English. But they are the old
            canon: 19 of the 62 sampled works from before the Song dynasty are in English, and none
            of the 564 sampled works written from 1368 to 1700, the period of the European count.
          </p>
        </section>

        <section className="mb-16">
          <h2 className={H2}>What the count leaves out</h2>
          <p className={P}>
            It covers printed books only, and only those the catalogue holds. Manuscripts and
            everything printed after 1700 are outside it. The Latin samples were drawn from books
            first printed 1480 to 1620, and the total for 1400 to 1700 assumes the same share.
            Collected works and anthologies were left out of the samples, and they are among the most
            translated books, so leaving them out probably lowers the share.
          </p>
          <p className={P}>
            Every search depends on what can be found online. A translation in a thesis, a small
            press or a journal that no online index lists is invisible to all of them. We searched
            225 works that every method had called untranslated in two scholarly indexes and found
            none, but the same check found only 13 of 45 translations we already knew about. So the
            true count may be above the ranges given here, and we cannot yet say by how much.
          </p>
          <p className={P}>
            Every verdict was made by an AI model, and the final model&apos;s calls have not yet been
            checked against a panel of human readers. That check is the next step before these
            figures are cited as final. The same verdicts are why Source Library searches each of its
            own books individually before marking it as a first English translation.
          </p>
          <p className="font-body text-sm text-stone-500 leading-relaxed">
            Sources: Universal Short Title Catalogue (St Andrews), grouped into works by Source
            Library (2026); <em>Siku Quanshu Zongmu</em> (1782), from Chinese Wikisource. Samples,
            verdicts, arithmetic and a ledger pairing every figure with its source:{' '}
            <a href="https://github.com/Embassy-of-the-Free-Mind/sourcelibrary-v2/blob/main/docs/translation-gap-census-paper/paper-draft.md">the census paper</a>{' '}
            (draft, November 2026).
          </p>
        </section>
      </article>
    </ContentPageLayout>
  );
}
