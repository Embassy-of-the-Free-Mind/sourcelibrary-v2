import { Metadata } from 'next';
import type { ReactNode } from 'react';
import Link from 'next/link';
import ContentPageLayout from '@/components/layout/ContentPageLayout';
import SiteHeader from '@/components/layout/SiteHeader';
import BarChart, { type BarRow } from '@/app/articles/training-our-own-models/BarChart';
import {
  AS_OF,
  COLLECTIONS,
  FABLE_1752,
  GRID,
  HAVE,
  HEBREW_734,
  HOLDINGS,
  JAPANESE_845,
  JUDGE_7263,
  LATIN_BY_CENTURY,
  LEAVES,
  MALAYALAM_5935,
  MONGOLIAN_5664,
  NEED,
  NOT_MIRRORED,
  PERIODS,
  PUBLIC_ISSUES,
  RECORDS,
  SET_A,
  SHARADA_5795,
  SYRIAC_4746,
  type GridCell,
  type Kind,
} from './data';

// How well AI reads handwriting, by language and by century (#1761; Derek 2026-12-03: what data do we hold to show
// how good AI is at handwriting across languages and periods). Two readers: Derek showing a partner, funder or
// scholar in a few minutes ("how good is it, in my language and my century?"), and a scholar deciding whether to
// quote one of our manuscript pages. So the page opens with one picture that answers the first question, then the
// proof under it, then the failures and limits. Every figure is in ./data.ts beside the record it comes from; the
// prose follows .claude/docs/quality-statements.md. Static data only, so `revalidate = false` freezes nothing.
export const revalidate = false;

export const metadata: Metadata = {
  title: 'Reading Handwriting: Where It Stands | Source Library',
  description:
    'How well AI reads handwritten manuscripts, by language and century: character error against people’s transcriptions, against typed editions, and model judgements, with the failures, the specialist readers we use and the ones we lack.',
  alternates: { canonical: '/quality/handwriting' },
};

const GH = 'https://github.com/Embassy-of-the-Free-Mind/sourcelibrary-v2/';
const BLOB = `${GH}blob/main/`;
const LINK = 'text-amber-800 underline decoration-amber-800/30 underline-offset-2 hover:decoration-amber-800';

function A({ href, children }: { href: string; children: ReactNode }) {
  return href.startsWith('/') ? <Link href={href} className={LINK}>{children}</Link> : <a href={href} className={LINK}>{children}</a>;
}

/** Issues in the public tracker are linked; later ones are in a private tracker and are cited as text. */
function Issue({ n }: { n: number }) {
  if (!PUBLIC_ISSUES.has(n)) return <span className="font-mono whitespace-nowrap">#{n}</span>;
  return <a href={`${GH}issues/${n}`} className={`${LINK} font-mono whitespace-nowrap`}>#{n}</a>;
}

function Rec({ k, children }: { k: keyof typeof RECORDS; children?: ReactNode }) {
  if (NOT_MIRRORED.has(k)) return <span title="Not yet in the public repository">{children ?? 'record'}</span>;
  return <A href={`${BLOB}${RECORDS[k]}`}>{children ?? 'record'}</A>;
}

function Section({ id, title, children, wide = false }: { id: string; title: string; children: ReactNode; wide?: boolean }) {
  return (
    <section id={id} className={`mt-14 scroll-mt-24 ${wide ? '' : 'max-w-3xl'}`}>
      <h2 className="font-serif text-2xl md:text-3xl text-stone-900 mb-4 border-t border-stone-300 pt-5 text-balance max-w-3xl">{title}</h2>
      <div className="space-y-4 text-stone-700 leading-relaxed">{children}</div>
    </section>
  );
}

/** Wilson 95% interval for k of n, in percent. */
function wilson(k: number, n: number): [number, number] {
  const z = 1.96, p = k / n, d = 1 + (z * z) / n;
  const c = (p + (z * z) / (2 * n)) / d, h = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / d;
  return [100 * Math.max(0, c - h), 100 * Math.min(1, c + h)];
}

function share(k: number, n: number, label: string, note: string, strong = false): BarRow {
  const [lo, hi] = wilson(k, n);
  return { label, v: (100 * k) / n, lo, hi, note: `${k} of ${n} pages${note ? `, ${note}` : ''}`, strong };
}

const num = (n: number) => n.toLocaleString('en-US');
const pct = (x: number, d = 1) => `${(100 * x).toFixed(d)}%`;

// ---- The overview grid ------------------------------------------------------------------------------------------

const KIND: Record<Kind, { label: string; mark: string; box: string; badge: string }> = {
  people: {
    label: 'Scored against people’s transcriptions',
    mark: 'P',
    box: 'bg-emerald-50 border border-emerald-700/40',
    badge: 'bg-emerald-800 text-white',
  },
  edition: {
    label: 'Scored against a typed edition (a floor)',
    mark: 'E',
    box: 'bg-sky-50 border border-sky-700/40',
    badge: 'bg-sky-800 text-white',
  },
  judge: {
    label: 'Judged by a model against the image',
    mark: 'J',
    box: 'bg-stone-100 border border-dashed border-stone-500',
    badge: 'bg-stone-600 text-white',
  },
};

function cellValue(c: GridCell): { big: string; small: string } {
  if (c.text) return { big: c.text, small: `${c.reader} · ${c.n} ${c.unit}` };
  if (c.err !== undefined) {
    const vs = c.vs ? ` · ${c.vs.reader} ${pct(c.vs.err, 0)}` : '';
    return { big: `${pct(c.err)} wrong`, small: `${c.reader} · ${c.n} ${c.unit}${vs}` };
  }
  const second = c.k2 !== undefined ? ` · second judge ${c.k2} of ${c.n}` : '';
  return { big: `${c.k} of ${c.n} accepted`, small: `${c.reader}${second}` };
}

function Grid() {
  let row = 2;
  const placed = GRID.map((r) => ({ r, row: row++ }));
  return (
    <figure className="mt-2">
      <div className="overflow-x-auto pb-2 -mx-4 px-4 md:mx-0 md:px-0" tabIndex={0} aria-label="Grid of results by language and century; scrolls sideways on a narrow screen">
        <div
          className="grid min-w-[960px] gap-1 text-xs"
          style={{ gridTemplateColumns: `11rem repeat(${PERIODS.length}, minmax(0, 1fr))` }}
          role="table"
          aria-label="Best measured reading of handwriting, by language and century"
        >
          <div role="columnheader" className="text-stone-500 font-medium self-end pb-1" style={{ gridColumn: 1, gridRow: 1 }}>
            Language · material
          </div>
          {PERIODS.map((p, i) => (
            <div key={p} role="columnheader" className="text-stone-500 font-medium text-center self-end pb-1 border-b border-stone-300" style={{ gridColumn: i + 2, gridRow: 1 }}>
              {p === 'undated' ? 'undated' : `${p} c.`}
            </div>
          ))}
          {placed.map(({ r, row: gr }) => (
            <div key={`${r.language}-${r.what}`} role="row" className="contents">
              <div role="rowheader" className="py-1 pr-2 leading-tight" style={{ gridColumn: 1, gridRow: gr }}>
                <span className="font-semibold text-stone-900 text-sm">{r.language}</span>
                <span className="block text-stone-500">{r.what}</span>
              </div>
              {r.cells.map((c) => {
                const k = KIND[c.kind];
                const v = cellValue(c);
                return (
                  <a
                    key={`${c.from}-${c.to}`}
                    role="cell"
                    href={NOT_MIRRORED.has(c.record) ? undefined : `${BLOB}${RECORDS[c.record]}`}
                    title={NOT_MIRRORED.has(c.record) ? `${k.label}. The record is not yet public.` : `${k.label}. Opens the record.`}
                    className={`relative rounded px-2 py-1.5 leading-tight hover:ring-2 hover:ring-amber-700/50 focus:ring-2 focus:ring-amber-700 outline-none ${k.box}`}
                    style={{ gridColumn: `${c.from + 2} / ${c.to + 3}`, gridRow: gr }}
                  >
                    <span className={`absolute top-1 right-1 rounded-sm px-1 text-[10px] font-bold ${k.badge}`} aria-label={k.label}>
                      {k.mark}
                    </span>
                    <span className={`block pr-4 font-semibold ${c.fails ? 'text-stone-900 italic' : 'text-stone-900'} text-[13px]`}>{v.big}</span>
                    <span className="block text-stone-600">{v.small}</span>
                  </a>
                );
              })}
            </div>
          ))}
        </div>
      </div>
      <figcaption className="text-sm text-stone-600 mt-3 space-y-2">
        <ul className="flex flex-wrap gap-x-5 gap-y-1">
          {(Object.keys(KIND) as Kind[]).map((kk) => (
            <li key={kk} className="flex items-center gap-1.5">
              <span className={`inline-block rounded-sm px-1 text-[10px] font-bold ${KIND[kk].badge}`}>{KIND[kk].mark}</span>
              <span className={`inline-block w-6 h-3 rounded-sm ${KIND[kk].box}`} aria-hidden />
              {KIND[kk].label}
            </li>
          ))}
        </ul>
        <p>
          Each box is one test: the best reader we measured on that material, placed under the centuries its manuscripts
          are dated to. <strong className="text-stone-800">Wrong</strong> is the share of characters (or, for Syriac,
          Dutch and Tibetan, of lines or syllables) that differ from the reference, so lower is better.{' '}
          <strong className="text-stone-800">Accepted</strong> is pages a model judge passed as a faithful reading of
          the image. The three kinds are not on one scale and cannot be compared with each other. Dates are the
          catalogue&rsquo;s or the dataset&rsquo;s, not checked against the leaves. Each box links to its record; records from the last two weeks are linked once they are public.
        </p>
      </figcaption>
    </figure>
  );
}

// ---- Charts -----------------------------------------------------------------------------------------------------

const SETA_ROWS: BarRow[] = SET_A.readers.map((r) => ({
  label: r.reader,
  v: r.all[0],
  lo: r.all[1],
  hi: r.all[2],
  note: r.note,
  strong: 'strong' in r && r.strong,
}));

const LATIN_SERVED_ROWS: BarRow[] = LATIN_BY_CENTURY.served.map((c) =>
  share(c.k, c.n, `${c.period} century`, `${c.books} books`, false),
);

const L = LATIN_BY_CENTURY;
const LATIN_READER_ROWS: BarRow[] = L.reader.flatMap((c) => [
  share(c.opus, c.n, `${c.period} c. · Opus 5.5 reading`, `${c.books} books`, true),
  share(c.stored, c.n, `${c.period} c. · text we served`, `${c.books} books`),
]);

const JUDGED_ROWS: BarRow[] = [
  share(22, 26, 'Arabic · Opus 5.5 (stricter of two judges)', '13 books', true),
  share(25, 30, 'Persian · Opus 5.5 read twice · Opus judge', 'mostly undated', true),
  share(2, 30, 'Persian · same pages · Gemini judge', ''),
  share(20, 44, 'Hebrew · Opus 5.5 · Opus judge', '13th–20th c.', true),
  share(9, 44, 'Hebrew · same pages · Gemini judge', ''),
  share(JAPANESE_845.ndlOpus.opusJudge, JAPANESE_845.leaves, 'Japanese · NDL draft, then Opus · Opus judge', '1450–1649', true),
  share(JAPANESE_845.ndlOpus.geminiJudge, JAPANESE_845.leaves, 'Japanese · same pages · Gemini judge', ''),
  share(21, 29, 'Korean · Flash-Lite, corrected by Opus', '14th–19th c.', true),
  share(11, 30, 'Greek · Opus 5.5 alone', '9th–18th c.', true),
];

export default function HandwritingPage() {
  const S = SET_A;
  const fable = S.readers[3], opus = S.readers[2], lite = S.readers[0];
  const H = HOLDINGS;
  return (
    <ContentPageLayout header={<SiteHeader variant="light" />} bg="bg-cream" maxWidth="wide">
      {/* Exempt from the site's scroll reveal, as on /quality/fraktur. */}
      <div data-reveal-skip="">
        <header className="max-w-3xl">
          <p className="text-sm uppercase tracking-wider text-stone-600">
            <Link href="/quality" className="hover:text-amber-800">Quality Center</Link>
          </p>
          <h1 className="font-serif text-4xl md:text-5xl text-stone-900 mt-2">Reading handwriting: where it stands</h1>
          <p className="text-lg text-stone-700 leading-relaxed mt-4">
            On {S.pages} manuscript pages that scholars transcribed by hand, the best model we tested, Fable 5.2, got{' '}
            {fable.all[0]}% of characters wrong; the model that first read most of our pages got {lite.all[0]}% on the pages it read. On clear
            hands of the 16th to 19th centuries, in English and French, the best general models get 3&ndash;5% wrong. Medieval
            Latin with its abbreviations, and Maghrebi Arabic, are harder. Syriac and early Japanese cursive need
            specialist readers, and for Sanskrit on palm leaf, Sharada and Mongolian we have found nothing that reads
            them. For most languages we have only a model&rsquo;s judgement, not a measurement against a person&rsquo;s
            transcription, and that judge is weak on handwriting.
          </p>
          <p className="text-base text-stone-600 mt-3">
            <a href="#grid" className={LINK}>By language and century</a> {'·'} <a href="#people" className={LINK}>Against people&rsquo;s transcriptions</a>{' '}
            {'·'} <a href="#leaves" className={LINK}>The hands</a> {'·'} <a href="#edition" className={LINK}>Against editions</a>{' '}
            {'·'} <a href="#judged" className={LINK}>Judged by a model</a> {'·'} <a href="#fails" className={LINK}>What fails</a>{' '}
            {'·'} <a href="#holdings" className={LINK}>What we hold</a> {'·'} <a href="#specialists" className={LINK}>Specialist readers</a>{' '}
            {'·'} <a href="#unknown" className={LINK}>Not yet measured</a>
          </p>
          <p className="text-xs text-stone-500 mt-4">
            Text as of {AS_OF}. No page was read or judged for this page: it gathers tests run from September to December
            2026. Every figure names the record of the test it comes from.
          </p>
        </header>

        <Section id="grid" title="How good is it, by language and century" wide>
          <Grid />
        </Section>

        <Section id="people" title={`The strongest evidence: ${S.pages} pages transcribed by scholars`}>
          <p>
            Four open datasets publish expert transcriptions of whole manuscript pages: Jeremy Bentham&rsquo;s papers
            (English, 18th&ndash;19th century), French manuscripts of the BnF (16th&ndash;17th), medieval Latin
            manuscripts (12th&ndash;16th) and Maghrebi Arabic manuscripts of the BULAC (17th&ndash;19th). We gave the same{' '}
            {S.pages} pages, from {S.works} manuscripts, to four models and counted the characters each got wrong, in{' '}
            {S.dates} (<Issue n={6544} />, <Issue n={92} />).
          </p>
          <BarChart
            rows={SETA_ROWS}
            max={25}
            ticks={[0, 5, 10, 15, 20, 25]}
            unit="%"
            decimals={1}
            title={`Characters wrong on ${S.pages} expert-transcribed manuscript pages, the same pages given to every model`}
            hint="Shorter is better. Whiskers are 95% intervals, counted by manuscript. Hover, tap or tab to a row for the figure."
            measure="of characters differ from the scholars’ transcription (mean page)"
            source={
              <>
                Scored against people&rsquo;s transcriptions. Records: <Rec k="mss6544">manuscripts-thinking-gemini-6544</Rec>,{' '}
                <Rec k="fable92">fable-manuscripts-92</Rec>.
              </>
            }
          />
          <div className="overflow-x-auto">
            <table className="w-full text-sm mt-2 min-w-[520px]">
              <caption className="text-left text-stone-600 text-sm mb-2">
                The same, by collection: mean share of characters wrong, 95% interval in brackets.
              </caption>
              <thead>
                <tr className="text-left text-stone-500 border-b border-stone-300">
                  <th className="py-1 pr-2 font-medium">Collection</th>
                  {S.readers.map((r) => (
                    <th key={r.reader} className="py-1 px-2 font-medium text-right">{r.reader}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {COLLECTIONS.map((c) => (
                  <tr key={c.key} className="border-b border-stone-200">
                    <td className="py-1.5 pr-2">
                      {c.name}
                      <span className="block text-xs text-stone-500">{c.source}, {c.pages} pages</span>
                    </td>
                    {S.readers.map((r) => {
                      const v = r.by[c.key];
                      const read = r.read[c.key];
                      return (
                        <td key={r.reader} className={`py-1.5 px-2 text-right tabular-nums ${'strong' in r && r.strong ? 'font-semibold text-stone-900' : ''}`}>
                          {v[0].toFixed(1)}%<span className="block text-xs text-stone-500">({v[1].toFixed(1)}&ndash;{v[2].toFixed(1)}){read !== c.pages ? ` · ${read} read` : ''}</span>
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p>
            On the English and French hands every model is within a few points: Fable {fable.by.bentham[0]}% and{' '}
            {fable.by.htromance[0]}%, Opus {opus.by.bentham[0]}% and {opus.by.htromance[0]}%. The gap opens on Maghrebi Arabic
            ({fable.by.rasam[0].toFixed(1)}% for Fable, {lite.by.rasam[0].toFixed(1)}% for Flash-Lite) and on medieval Latin ({fable.by.cremma[0]}%
            against {lite.by.cremma[0]}%). On the same pages Fable got {Math.abs(S.fableMinusOpus.points)} points fewer
            characters wrong than Opus (95% interval {Math.abs(S.fableMinusOpus.hi)} to {Math.abs(S.fableMinusOpus.lo)},{' '}
            {S.fableMinusOpus.n} pages), almost all of it on those two collections.
          </p>
          <p>
            <strong className="text-stone-900">What these numbers leave out.</strong> The Latin transcriptions keep the
            scribes&rsquo; abbreviations as written ({S.cremmaAbbrevShare}% of their characters are abbreviation marks),
            and a model that writes the words out in full is charged for it; Gemini does so more than Opus or Fable.
            Each mean is over the pages a model read; a page it did not read is left out, not counted as wrong. Character
            error also does not show what kind of error it is. Checked against the image by an AI reviewer, in {S.fableFills.k} of {S.fableFills.n}{' '}
            readings of the five Latin pages where Fable and Opus differed most (two per page), Fable filled an illegible
            spot with fluent Latin that is not on the page, once a single word; each time its other reading of that page
            read the spot correctly or nearly so. These are
            four collections chosen because a transcription exists; they are not a sample of our library. A fifth set, {num(33)}{' '}
            Bentham pages scored the same way in October, gave Opus 4.3% (<Rec k="bentham6547">record</Rec>).
          </p>
        </Section>

        <section id="leaves" className="mt-14 scroll-mt-24">
          <h2 className="font-serif text-2xl md:text-3xl text-stone-900 mb-4 border-t border-stone-300 pt-5 max-w-3xl">The hands, one leaf per script</h2>
          <p className="text-stone-700 leading-relaxed max-w-3xl mb-6">
            One page from a manuscript in our library for each script on this page, each from a book in one of the tests.
            Each links to that page in our reader, with whatever text we hold for it. Dates are the catalogue&rsquo;s.
          </p>
          <ul className="grid gap-6 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5">
            {LEAVES.map((l) => {
              const href = `/book/${l.bookId}?page=${l.page}`;
              return (
                <li key={l.script}>
                  <figure>
                    <a href={href} className="block bg-stone-200 border border-stone-200 overflow-hidden">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img src={l.image} alt={l.alt} width={l.width} height={l.height} loading="lazy" className="w-full h-56 object-contain bg-stone-800/90" />
                    </a>
                    <figcaption className="text-sm mt-2 leading-snug">
                      <span className="font-semibold text-stone-900">{l.script}</span>
                      <span className="text-stone-600">
                        {' '}· <A href={href}><em>{l.title}</em></A>, {l.date}, {l.library}.
                      </span>
                      <span className="block text-stone-600 mt-1">
                        {l.result} <Issue n={l.issue} />
                      </span>
                    </figcaption>
                  </figure>
                </li>
              );
            })}
          </ul>
        </section>

        <Section id="edition" title="Scored against a typed edition">
          <p>
            For Greek, Tibetan and Chinese we have no transcription of the manuscript itself, but we do have a typed
            edition of the same text. Scoring against it counts every place the edition differs from the manuscript as
            an error, so a perfect reading still scores above zero. These figures are a floor on the reader&rsquo;s
            error, not the error alone.
          </p>
          <ul className="list-disc pl-5 space-y-3">
            <li>
              <strong className="text-stone-900">Greek.</strong> Gemini 4 Argon, the best of five readers, differed from the
              printed edition on 18.2% of characters on 30 pages of two 14th-century codices and 27.5% on 15 pages of one
              15th-century codex. The text we served on the same pages differed on 56% and 35%. A model trained on one
              Greek hand (619 pages) could not read another: its error was 100% off its training codex (<Issue n={6731} />,{' '}
              <Issue n={5730} />, <Rec k="greek6731" />).
            </li>
            <li>
              <strong className="text-stone-900">Tibetan.</strong> On Kangyur leaves of the British Library, a specialist
              reader matched the printed Derge Kangyur on 94.6% of syllables (median leaf, 38 leaves of the 17th century)
              and 97.3% (60 leaves of the 18th). Where a Gemini model corrects its draft, 2.9% of syllables differ (29
              folios). On one Nyingma collection the match is 77%, and the test could not tell whether the manuscripts or the reference cause the gap (<Issue n={60} />,{' '}
              <Issue n={1028} />, <Rec k="tibetan60" />).
            </li>
            <li>
              <strong className="text-stone-900">Chinese.</strong> The Siku Quanshu, the imperial library copied by hand
              in 1773&ndash;1782, is written in a regular, trained hand. With PaddleOCR-VL as a draft and Opus correcting
              it, 1.8% of characters differ from the typed Kanripo text (median, 33 pages dated to the 18th century). On the 40
              pages where the first reading disagreed most with Kanripo, 5.8% differ, against an edition floor of 5.5%
              (<Issue n={7263} />, <Issue n={1028} />, <Rec k="siku7263" />).
            </li>
          </ul>
        </Section>

        <Section id="judged" title="Judged by a model: most languages, and our own pages">
          <p>
            For Latin and Arabic manuscripts in our library, and for Hebrew, Persian, Japanese, Korean and held Greek
            manuscripts, the evidence is a model looking at the page image beside a reading and deciding whether a reader
            would be served by it: every line, in order, the right words and numbers. This is a judgement, not a count.
          </p>
          <p>
            <strong className="text-stone-900">The judge is weak on handwriting.</strong> Checked against people&rsquo;s
            transcriptions of {JUDGE_7263.pages} manuscript pages in Latin, Greek and Italian ({JUDGE_7263.verdicts} verdicts), the Opus judge agreed with them at a
            kappa of {JUDGE_7263.kappa} (95% interval {JUDGE_7263.lo} to {JUDGE_7263.hi}), where 1 is full agreement and
            0 is chance. And it accepted a manuscript reading written by Opus {JUDGE_7263.ownFamily} points more often
            than the transcriptions warranted ({JUDGE_7263.ownLo} to {JUDGE_7263.ownHi}) (<Issue n={7263} />,{' '}
            <Rec k="judge7263" />). Most of the readers below are Opus, so where a second judge from another family
            (Gemini) was run, both are shown. They disagree by 25 to 77 points.
          </p>
          <BarChart
            rows={JUDGED_ROWS}
            max={100}
            ticks={[0, 25, 50, 75, 100]}
            unit="%"
            decimals={0}
            title="Pages accepted by a model judge, best reader tested, our own manuscripts"
            hint="Gold bars are the Opus judge (or, for Arabic, the stricter of two), grey bars a Gemini second judge on the same pages. Whiskers are 95% intervals; pages of one book are not independent, so they are too narrow. Hover, tap or tab to a row for the figure."
            measure="of pages accepted by the judge"
            source={
              <>
                Judged by a model against the image, October to December 2026. Records:{' '}
                <Rec k="jabir7341">Arabic</Rec>, <Rec k="persian851">Persian</Rec>, <Rec k="hebrew8632">Hebrew</Rec>,{' '}
                <Rec k="japanese845">Japanese</Rec>, <Rec k="korean1409">Korean</Rec>, <Rec k="greek1026">Greek</Rec>.
              </>
            }
          />
          <h3 className="font-serif text-xl text-stone-900 pt-4">Latin, by century</h3>
          <p>
            In November we drew 109 Latin books, print and manuscript, and had the text we served judged page by page; the manuscript pages below come from 47 of them. Cut by the century of
            the manuscript, the served text is accepted least on the oldest hands. These pages had been read by Gemini Flash-Lite or Gemini 3 Flash. Each century rests on 4 to 14 books, so a single hard book moves a bar.
          </p>
          <BarChart
            rows={LATIN_SERVED_ROWS}
            max={100}
            ticks={[0, 25, 50, 75, 100]}
            unit="%"
            decimals={0}
            title="Latin manuscript pages: the text we served, accepted by the judge, by century"
            hint="Whiskers are 95% intervals and too narrow, since pages of one book are not independent. Hover, tap or tab to a row for the figure."
            measure="of pages accepted (Opus judge, second reader on serious calls)"
            source={<>Judged by a model; dated by catalogue. Records: <Rec k="latinStrata7947">latin-strata-7947</Rec>, <Rec k="dates1761">dates-by-century-1761</Rec>.</>}
          />
          <BarChart
            rows={LATIN_READER_ROWS}
            max={100}
            ticks={[0, 25, 50, 75, 100]}
            unit="%"
            decimals={0}
            title="Latin manuscript pages: Opus reading the page against the text we served, same pages"
            hint="Gold bars Opus 5.5, grey bars the served text. Centuries with fewer than 10 pages are not shown. Hover, tap or tab to a row for the figure."
            measure="of pages accepted (Opus judge)"
            source={<>Judged by a model of the same family as the reader. Record: <Rec k="latinReader7947">latin-manuscript-reader-test-7947</Rec>.</>}
          />
          <p>
            Opus reading the page was accepted on {L.readerAll.opus} of {L.readerAll.n} pages from {L.readerAll.books} Latin
            manuscripts; the text we served on {L.readerAll.stored}. In December, on 30 more pages first read by Flash-Lite,
            Opus correcting the stored text was accepted on {L.lite1409.opus} and the stored text on {L.lite1409.stored}{' '}
            (<Issue n={1409} />, <Rec k="latinLite1409" />). The judge in both tests is Opus, so these figures favour Opus;
            on the scholars&rsquo; pages above, which no judge touches, Opus is also ahead of Gemini on medieval Latin
            ({opus.by.cremma[0]}% of characters wrong against {S.readers[1].by.cremma[0]}% for Gemini 3.1 Pro).
          </p>
        </Section>

        <Section id="fails" title="What fails">
          <ul className="list-disc pl-5 space-y-3">
            <li>
              <strong className="text-stone-900">Syriac on general models.</strong> On {SYRIAC_4746.pages} pages of two
              manuscripts with published transcriptions, Gemini 3 Flash got {pct(SYRIAC_4746.flash, 0)} of each line wrong
              (median) and Flash-Lite {pct(SYRIAC_4746.lite, 0)}, looping on {SYRIAC_4746.liteLoops} pages. A Kraken model
              trained on Syriac manuscripts got {pct(SYRIAC_4746.sophro, 1)} (<Issue n={4746} />, <Rec k="syriac4746" />).
            </li>
            <li>
              <strong className="text-stone-900">Early Japanese cursive.</strong> On {JAPANESE_845.leaves} leaves of
              1450&ndash;1649, the NDL&rsquo;s classical-Japanese reader was accepted on {JAPANESE_845.ndlAccepted} and put
              lines that are not on the page on {JAPANESE_845.ndlInvented}. Its training material is later. With Opus
              correcting its draft, one judge accepted {JAPANESE_845.ndlOpus.opusJudge} and the other{' '}
              {JAPANESE_845.ndlOpus.geminiJudge} (<Issue n={845} />, <Rec k="japanese845" />).
            </li>
            <li>
              <strong className="text-stone-900">Sanskrit in Malayalam script, on palm leaf.</strong> Given a whole
              leaf of {MALAYALAM_5935.manuscript}, Opus 5.5 and Fable 5.1 both declined to read it, without inventing
              text. Read half a leaf at a time and scored row by row, their text differed from the typed edition on{' '}
              {pct(MALAYALAM_5935.tileCer.fable, 0)} and {pct(MALAYALAM_5935.tileCer.opus, 0)} of characters on{' '}
              {MALAYALAM_5935.leavesScored} of {MALAYALAM_5935.leaves} leaves (each declined two); shuffled letters score{' '}
              {pct(MALAYALAM_5935.noiseFloor, 0)}. One manuscript only (<Issue n={5935} />,{' '}
              <Rec k="whish5935" />, <Rec k="whishLines5935">re-score</Rec>).
            </li>
            <li>
              <strong className="text-stone-900">Sharada.</strong> On {SHARADA_5795.pages} Sanskrit manuscript pages in
              Sharada script, Flash-Lite looped on {SHARADA_5795.loops} and invented text on {SHARADA_5795.invented} of
              those checked. The checkers, Claude models, could not read Sharada word for word either (<Issue n={5795} />,{' '}
              <Rec k="hidden5795" />).
            </li>
            <li>
              <strong className="text-stone-900">Mongolian.</strong> Not a hand but a woodblock print, the Mongolian
              Kanjur, and the same result: 0 of {MONGOLIAN_5664.pages} pages matched the Tibetan parallel on any of{' '}
              {MONGOLIAN_5664.reads} readings by Gemini 4 Argon and Opus; Argon wrote fluent wrong text and Opus declined
              (<Issue n={5664} />, <Rec k="mongol5664" />).
            </li>
            <li>
              <strong className="text-stone-900">Hebrew cursive.</strong> Read freely, {HEBREW_734.invented} of{' '}
              {HEBREW_734.nonSquare} pages in semi-cursive or cursive hands carried text that is not on the page; read
              against an edition, 5 of 23 (<Issue n={734} />, <Rec k="collate734" />).
            </li>
          </ul>
        </Section>

        <Section id="holdings" title="What we hold">
          <p>
            On {H.at} the library had {num(H.totals.books)} live books whose page images we class as handwritten:{' '}
            {num(H.totals.pages)} pages, of which {num(H.totals.read)} have been read and {num(H.totals.translated)}{' '}
            translated. {num(H.unclassed)} live books have no image class yet and are not counted. Most of the handwritten
            pages are Chinese and Tibetan; most Chinese books carry no date in their catalogue record (
            <Rec k="dates1761">record</Rec>).
          </p>
          <div className="overflow-x-auto">
            <table className="w-full text-sm min-w-[520px]">
              <thead>
                <tr className="text-left text-stone-500 border-b border-stone-300">
                  <th className="py-1 pr-2 font-medium">Language</th>
                  <th className="py-1 px-2 font-medium text-right">Books</th>
                  <th className="py-1 px-2 font-medium text-right">Undated</th>
                  <th className="py-1 px-2 font-medium text-right">Pages</th>
                  <th className="py-1 px-2 font-medium text-right">Read</th>
                  <th className="py-1 px-2 font-medium text-right">Translated</th>
                </tr>
              </thead>
              <tbody className="tabular-nums">
                {H.rows.map((r) => (
                  <tr key={r.language} className="border-b border-stone-200">
                    <td className="py-1 pr-2">{r.language}</td>
                    <td className="py-1 px-2 text-right">{num(r.books)}</td>
                    <td className="py-1 px-2 text-right text-stone-500">{num(r.undated)}</td>
                    <td className="py-1 px-2 text-right">{num(r.pages)}</td>
                    <td className="py-1 px-2 text-right">{num(r.read)}</td>
                    <td className="py-1 px-2 text-right">{num(r.translated)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="text-sm text-stone-500">
            Thirteen largest languages shown. &ldquo;Undated&rdquo; includes Arabic and Persian years that may be Hijri
            rather than Common Era. Read and translated pages are not checked pages.
          </p>
        </Section>

        <Section id="specialists" title="Specialist readers: what we have, what we need">
          <p>
            A specialist reader is a model trained on one script or one kind of hand. In these tests a specialist
            scored ahead of a general model on Syriac and on Dutch VOC hands, and on 23 pages of a Tibetan Kanjur;
            on Greek minuscule a general model scored ahead of the specialist. On early Japanese cursive the specialist alone passed no leaf; on
            Chinese and Persian a specialist serves as a draft that a general model corrects. On the English and French pages no specialist
            was tested; the general models there are within a few points of each other.
          </p>
          <h3 className="font-serif text-xl text-stone-900 pt-2">Have, measured on handwriting</h3>
          <div className="overflow-x-auto">
            <table className="w-full text-sm min-w-[640px]">
              <thead>
                <tr className="text-left text-stone-500 border-b border-stone-300">
                  <th className="py-1 pr-2 font-medium">Script</th>
                  <th className="py-1 px-2 font-medium">Reader</th>
                  <th className="py-1 px-2 font-medium">Result</th>
                  <th className="py-1 pl-2 font-medium">State</th>
                </tr>
              </thead>
              <tbody>
                {HAVE.map((h) => (
                  <tr key={h.script} className="border-b border-stone-200 align-top">
                    <td className="py-1.5 pr-2 text-stone-900">{h.script}</td>
                    <td className="py-1.5 px-2">{h.reader}</td>
                    <td className="py-1.5 px-2">
                      {h.result} (<Issue n={h.issue} />, <Rec k={h.record} />)
                    </td>
                    <td className="py-1.5 pl-2 text-stone-600">{h.state}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <h3 className="font-serif text-xl text-stone-900 pt-4">Need, in order of what it would unlock</h3>
          <p>
            The candidates named here are open models with published weights, checked on {AS_OF}. None has been tested by
            us. Each test would start with a set of pages a person has transcribed, because for Latin, Greek, Arabic,
            Persian and Hebrew manuscripts we have no transcription of our own pages yet.
          </p>
          <ol className="list-decimal pl-5 space-y-3">
            {NEED.map((n) => (
              <li key={n.script}>
                <strong className="text-stone-900">{n.script}.</strong> {n.why}{' '}
                {n.candidate && n.url ? (
                  <>
                    Candidate: <A href={n.url}>{n.candidate}</A>.
                  </>
                ) : (
                  <span className="text-stone-600">No open candidate named.</span>
                )}
              </li>
            ))}
          </ol>
          <p>
            <strong className="text-stone-900">Training our own.</strong> We looked at training a reader on our own
            pages in December (<Issue n={1734} />, <Rec k="train1734" />). A model trained on one hand does not transfer to
            another: the Greek model trained on 619 pages of one codex could not read the next. And no manuscript language
            yet has typed, leaf-checked pages to train or score against. So for manuscripts the next step is reference
            pages, not training; the one training run planned is for Latin print.
          </p>
        </Section>

        <Section id="unknown" title="What we do not know yet">
          <ul className="list-disc pl-5 space-y-3">
            <li>
              <strong className="text-stone-900">Most languages have no measurement against a person.</strong> For
              Hebrew, Persian, Japanese, Korean and our own Latin, Arabic and Greek manuscripts, every figure is a
              model&rsquo;s judgement, and two judges disagree by 25 to 77 points. A transcription by a person who reads
              the language would settle it.
            </li>
            <li>
              <strong className="text-stone-900">German handwriting has never been tested.</strong> Nor Italian, Dutch
              outside the VOC archive, or English before the 18th century.
            </li>
            <li>
              <strong className="text-stone-900">Century effects are leads, not findings.</strong> Each century rests on a
              few books, the dates are the catalogue&rsquo;s, and {num(331)} of the {num(1979)} tested pages have no date we
              could source (<Rec k="dates1761">record</Rec>).
            </li>
            <li>
              <strong className="text-stone-900">Fable on our own manuscripts.</strong> A test of Fable 5.2 on the
              manuscript cells still undecided has been running since {FABLE_1752.since} (<Issue n={FABLE_1752.issue} />).
              Its result will be added here.
            </li>
          </ul>
          <p>
            More on how we measure:{' '}
            <A href="/quality/methods">How we measure quality</A>; German print: <A href="/quality/fraktur">Reading Fraktur</A>.
          </p>
        </Section>
      </div>
    </ContentPageLayout>
  );
}
