import { Metadata } from 'next';
import type { ReactNode } from 'react';
import Link from 'next/link';
import ContentPageLayout, { ContentHeader } from '@/components/layout/ContentPageLayout';
import { WORK_LEVEL, WL_WORKS, WL_CATALOGUED } from '@/lib/work-level-census';

export const revalidate = false;

export const metadata: Metadata = {
  title: 'The Translation Gap | Source Library Research',
  description:
    'Of about 855,000 works printed 1400–1700 in Latin and five European vernaculars, how many have an English translation in the catalogues? Per-language floors from a federated, authority-reconciled census.',
  alternates: { canonical: '/research/translation-gap' },
  openGraph: {
    images: [{ url: 'https://sourcelibrary.org/og-image.jpg', alt: 'Source Library: Digitizing and translating ancient texts' }],
    title: 'The Translation Gap',
    description:
      'Of about 855,000 works printed 1400–1700 in six European languages, the catalogues record an English translation for about 0.5%; for Latin, 1.4%.',
  },
};

// Per-language table: the phase-11 work grouping (#7751), the same table /census
// shows (src/lib/work-level-census.ts). Until December 2026 this page showed a
// May 2026 table on ustc_editions.work_cluster_id (surname + first six title
// words), which split much-printed works: Latin 444,120 "works", 1.95% (#1872).
// tr = works with a catalogued English translation (a floor).
const LANGS = WORK_LEVEL.languages.map((l) => ({
  lang: l.language,
  works: l.works,
  tr: l.catalogued,
  pct: (100 * l.catalogued) / l.works,
}));
const MAXPCT = Math.max(...LANGS.map((d) => d.pct));
const LATIN = LANGS.find((d) => d.lang === 'Latin')!;
const ALL_PCT = (100 * WL_CATALOGUED) / WL_WORKS;
const fmt = (n: number) => n.toLocaleString('en-US');

function Stat({ n, unit, label }: { n: string; unit?: string; label: string }) {
  return (
    <div className="px-5 py-6 border-stone-200 [&:not(:last-child)]:border-r max-sm:[&:nth-child(odd)]:border-r max-sm:[&:nth-child(-n+2)]:border-b">
      <div className="font-serif text-3xl md:text-4xl text-stone-900 tracking-tight">
        {n}
        {unit && <span className="text-amber-800 text-2xl">{unit}</span>}
      </div>
      <div className="font-body text-sm text-stone-500 mt-1.5 leading-snug">{label}</div>
    </div>
  );
}

function Section({ kicker, title, children }: { kicker: string; title: string; children: ReactNode }) {
  return (
    <section className="py-12 border-b border-stone-200">
      <div className="font-body text-xs tracking-[0.16em] uppercase text-amber-700 font-semibold mb-3">{kicker}</div>
      <h2 className="font-serif text-2xl md:text-3xl text-stone-900 mb-4 tracking-tight">{title}</h2>
      {children}
    </section>
  );
}

export default function TranslationGapPage() {
  return (
    <ContentPageLayout
      header={
        <ContentHeader
          title="The Translation Gap"
          subtitle="The Universal Short Title Catalogue records the books printed in Europe before 1700. In Latin and the five largest vernaculars we group its editions from 1400 to 1700 into about 855,000 works. How many can a modern reader find in English? We matched them against a federated, authority-reconciled catalogue of translations. The catalogues record one for about one work in two hundred."
        />
      }
    >
      <div className="max-w-3xl mx-auto font-body text-stone-700 text-lg leading-relaxed">
        {/* stat band */}
        <div className="grid grid-cols-2 md:grid-cols-4 border border-stone-200 rounded-sm bg-stone-50 my-8">
          <Stat
            n={`${Math.round(WL_WORKS / 1000)}`}
            unit="K"
            label={`works printed 1400 to 1700 in Latin and five vernaculars (${WORK_LEVEL.date})`}
          />
          <Stat n={ALL_PCT.toFixed(2)} unit="%" label={`have a catalogued English translation (${fmt(WL_CATALOGUED)} works)`} />
          <Stat n={LATIN.pct.toFixed(2)} unit="%" label={`of ${fmt(LATIN.works)} Latin works, the largest language`} />
          <Stat n="30+" label="catalogues & publishers federated to count translations" />
        </div>

        <Section kicker="The map of the gap" title="What share of each language has been translated?">
          <p className="mb-6 text-stone-600">
            Each bar is the share of works in that language, printed 1400 to 1700, for which the catalogues record an
            English translation. Bars are scaled to the highest rate; the number of works is shown under each language and
            the number translated after each share. Works grouped {WORK_LEVEL.date}; {fmt(WL_WORKS)} works in all.
          </p>
          <div className="space-y-2.5">
            {LANGS.map((d) => (
              <div key={d.lang} className="grid grid-cols-[7rem_1fr_6.5rem] items-center gap-3">
                <div className="text-right font-body text-sm text-stone-800">
                  {d.lang}
                  <span className="block text-[11px] text-stone-400">{fmt(d.works)} works</span>
                </div>
                <div className="h-5 bg-stone-200 rounded-sm overflow-hidden">
                  <div
                    className="h-full rounded-sm bg-gradient-to-r from-amber-800 to-amber-900"
                    style={{ width: `${Math.max((d.pct / MAXPCT) * 100, 1.5)}%` }}
                  />
                </div>
                <div className="font-body text-sm font-semibold text-amber-800">
                  {d.pct.toFixed(2)}% <span className="text-stone-400 font-normal">· {fmt(d.tr)}</span>
                </div>
              </div>
            ))}
          </div>
          <div className="mt-6 bg-stone-50 border-l-2 border-amber-600 rounded-r-sm px-5 py-4 text-base text-stone-700">
            <div className="font-body text-xs tracking-wider uppercase text-amber-700 font-semibold mb-1">Read this carefully</div>
            These are <strong>floors, not ceilings</strong>: they count translations the catalogues list and we could
            match to a work. Outside Latin the catalogues are too thin to read as a rate. Searching a random sample of
            works one by one finds far more: about 1.3% of the works in these six languages were written in their language
            and have been published in English, and 13.75% of Latin works printed 1480 to 1620, classics included (November
            2026; see the <Link href="/census" className="text-amber-800 underline hover:text-amber-900">census</Link>).
            Greek, Czech and Polish, in this page&rsquo;s earlier table, have no work grouping yet and are left out.
          </div>
        </Section>

        <Section kicker="How it was built" title="Method">
          <p className="mb-4">
            <strong>The denominator: USTC.</strong> The Universal Short Title Catalogue is the standard census of
            early-modern European print. We take its editions printed 1400 to 1700 in Latin, German, French, Dutch,
            Italian and Spanish and group them into works: within each author, an edition joins a work when the rare
            words of its title match that work&rsquo;s own title ({WORK_LEVEL.date}). That gives {fmt(LATIN.works)} Latin
            works and {fmt(WL_WORKS)} in the six languages, the same figures as the{' '}
            <Link href="/census" className="text-amber-800 underline hover:text-amber-900">census</Link> table by language.
            These counts keep each newspaper issue as its own work and do not merge works split across several records;
            the census headline, which does both, counts about 678,000 works in the six languages. The first version
            of this page (May 2026) grouped editions with a key built from the author&rsquo;s surname and the first six
            words of the title. That key split much-printed works into many pieces (252 editions of the{' '}
            <em>Imitation of Christ</em> became 69 &ldquo;works&rdquo;) and gave 1,391,970 works, 444,120 of them Latin,
            with 1.95% of Latin translated.
          </p>
          <p className="mb-4">
            <strong>The numerator: a federated catalogue.</strong> Rather than trust any single source (each mislabels
            facsimiles, misses scholarly editions, or has coverage holes), we pooled <strong>26,855 translation records
            from 30+ sources</strong> (May 2026; the census counts them live): UNESCO Index Translationum, Library of Congress MARC, OpenLibrary, HathiTrust, the
            Loeb Classical Library, Harvard&rsquo;s I Tatti and DOML, Brill, OUP, CUP, Yale, Chicago, Penguin, and curated
            specialist series.
          </p>
          <p>
            <strong>The hard part: reconciliation.</strong> A translation titled <em>&ldquo;Atalanta Fugiens: an edition
            of the fugues, emblems and epigrams&rdquo;</em> shares almost no words with the Latin original{' '}
            <em>&ldquo;Atalanta fugiens, hoc est, Emblemata nova&hellip;&rdquo;</em>. We match on Latin incipits and
            reconcile author names through 80,912 VIAF / Wikidata / GND / CERL authority clusters (so &ldquo;Geber&rdquo;,
            &ldquo;Jabir&rdquo;, and &ldquo;pseudo-Geber&rdquo; resolve to one identity), and grade every match on a tiered
            completeness scale rather than a brittle yes/no.
          </p>
        </Section>

        <Section kicker="What this is not" title="Caveats">
          <ul className="list-disc pl-5 space-y-2.5">
            <li><strong>Lower bounds.</strong> Every figure counts only translations we could locate and verify; true rates are higher, by a wide margin where the catalogues are thin.</li>
            <li><strong>&ldquo;Translation&rdquo; is graded, not binary.</strong> A few captions in English is not a complete scholarly edition; the headline counts lean toward substantial translations.</li>
            <li><strong>USTC scope.</strong> The denominator is printed European books, 1400–1700, in six languages; manuscripts, post-1700 editions, other languages, and non-European printing are out of frame.</li>
            <li><strong>Residual name variants.</strong> Some pseudonymous and classical authors still resist reconciliation, and translated classics hide under titles that share few words with the original, nudging the true count up.</li>
          </ul>
        </Section>

        <Section kicker="The other side of the count" title="What has been translated, and by whom">
          <p className="mb-5">
            The same census that measures the gap also records the works that <em>have</em> been Englished, and credits the
            translators who did it. The companion <strong>Translation Registry</strong> is a searchable, work-level catalogue
            of those translations (period, historical, and modern), linking to the original where Source Library holds it.
          </p>
          <Link
            href="/research/translation-registry"
            className="inline-block font-body text-sm font-semibold bg-stone-800 hover:bg-stone-900 text-stone-50 px-6 py-3 rounded-sm transition-colors"
          >
            Browse the Translation Registry →
          </Link>
        </Section>

        <Section kicker="Help close it" title="Collaborate">
          <p className="mb-6">
            We&rsquo;re sharing the full per-language census and inviting catalogues, publishers, and scholars to add
            sources and correct records. If you maintain translation data, or spot a work we&rsquo;ve miscounted, we want
            to hear from you.
          </p>
          <div className="flex flex-wrap gap-3">
            <a
              href="/data/ustc-translation-census.csv"
              download
              className="font-body text-sm font-semibold bg-amber-800 hover:bg-amber-900 text-stone-50 px-6 py-3 rounded-sm transition-colors"
            >
              Download the May 2026 data (CSV, 181 languages, earlier grouping)
            </a>
            <a
              href="mailto:team@sourcelibrary.org?subject=The%20Translation%20Gap%20%E2%80%94%20collaboration"
              className="font-body text-sm font-semibold border border-amber-800 text-amber-800 hover:bg-amber-50 px-6 py-3 rounded-sm transition-colors"
            >
              Get in touch
            </a>
          </div>
        </Section>

        <p className="py-8 font-body text-sm text-stone-500 leading-relaxed">
          A data study by Source Library, first published May 2026; the language table restated in December 2026 on the
          work grouping of {WORK_LEVEL.date}. Denominator: the Universal Short Title Catalogue (University of St
          Andrews). Translation census federated from 30+ catalogues and publishers; author reconciliation via
          VIAF, Wikidata, GND, and CERL. Figures are conservative lower bounds and will be updated as sources are added.
          Contact: <a className="text-amber-800 underline" href="mailto:team@sourcelibrary.org">team@sourcelibrary.org</a>.
        </p>
      </div>
    </ContentPageLayout>
  );
}
