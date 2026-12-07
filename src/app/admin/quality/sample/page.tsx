import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import { getQualitySampleReport } from '@/lib/quality-sample-report';
import { getQaStreamsReport } from '@/lib/qa-streams-report';
import QualityLoopLinks from '../../QualityLoopLinks';
import { THEME, NoMeasurement } from '../QualityUi';
import SampleView from './SampleView';
import QaStreamsPanel from './QaStreamsPanel';

/**
 * /admin/quality/sample — the continuous quality sample (v3#550): what share of readable books has a page to fix on
 * the paired-fifths check, design-weighted to the library, by language, hand and era, and over time, in the form of
 * the 2026-11-19 slides. SampleView adds the window selector and the language drill-down (client state only).
 *
 * Renderer only. Every figure, label and date comes from ops_reports/quality-sample, written daily by
 * scripts/audit/quality-sample-snapshot.mjs --apply; the page aggregates nothing (request-path-queries.md).
 * QaStreamsPanel (v3#604) is the week's Opus checks by stream, from ops_reports/qa-streams, written by the same run.
 * Gate: the admin layout's requireAdmin(); noindex like /admin/quality.
 */
export const metadata: Metadata = {
  title: 'Quality sample',
  robots: { index: false, follow: false, nocache: true, googleBot: { index: false, follow: false } },
};
export const dynamic = 'force-dynamic';
export const revalidate = 0;

const SRC = 'https://github.com/Embassy-of-the-Free-Mind/sourcelibrary-v3/blob/main';
const day = (iso: string | Date | null | undefined) =>
  iso ? new Date(iso).toLocaleString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' }) : '–';
const n0 = (n: number | null | undefined) => (n == null ? '–' : n.toLocaleString('en-US'));
const pc = (v: number | null | undefined) => (v == null ? '–' : `${(100 * v).toFixed(1)}%`);

export default async function QualitySamplePage() {
  const doc = await getQualitySampleReport();
  // Its own document; a failed read leaves the sample page standing and the panel says there is no report.
  const streams = await getQaStreamsReport().catch(() => null);
  const shell = (body: ReactNode) => (
    <main className="q-root px-4 sm:px-6 py-8 max-w-6xl mx-auto grid gap-8 min-h-screen" style={{ background: 'var(--q-bg)', color: 'var(--q-text)' }}>
      <style>{THEME}</style>
      <QualityLoopLinks current="/admin/quality/sample" />
      {body}
    </main>
  );
  const S = doc?.series?.[0];
  if (!doc || !S?.windows) {
    return shell(
      <>
        <h1 className="text-2xl font-semibold">Quality sample</h1>
        <NoMeasurement what="no snapshot yet: run scripts/audit/quality-sample-snapshot.mjs --apply" />
        <QaStreamsPanel doc={streams} />
      </>,
    );
  }
  const older = doc.series.slice(1);
  const P = S.provenance;
  // The client view gets the current series and the document's header, not the older series.
  const head = { ...doc, series: [], generated_at: new Date(doc.generated_at).toISOString() };

  return shell(
    <>
      <header className="grid gap-2">
        <p className="text-xs font-semibold tracking-widest uppercase" style={{ color: 'var(--q-s1)' }}>
          {n0(S.books)} random books, 10 pages each, read against the scans
        </p>
        <h1 className="text-2xl sm:text-3xl font-semibold">Quality sample</h1>
        <p className="text-sm q-muted max-w-3xl leading-snug">
          Readable books ({doc.frame_def}) drawn at random inside each language × print/manuscript cell, and read by the
          paired-fifths check. Each book is weighted by its cell&apos;s readable books, so the figures stand for the{' '}
          {n0(doc.population.eligible_books)} books the check can read ({Math.round((100 * doc.population.eligible_books) / doc.population.served_books)}% of the{' '}
          {n0(doc.population.served_books)} served), not for the draw. Snapshot {day(doc.generated_at)} · method {S.method_id} v{S.method_version} ·{' '}
          <a href={`${SRC}/scripts/eval/methods/paired-fifths-check.md`}>method</a> ·{' '}
          <a href={`${SRC}/scripts/audit/quality-sample-snapshot.mjs`}>snapshot script</a>
        </p>
      </header>

      <SampleView doc={head} S={S} />

      {/* v3#604: which Opus checks ran this week, what each cost and feeds (its own ops_reports document). */}
      <QaStreamsPanel doc={streams} />

      <section className="grid gap-1 text-xs q-muted max-w-3xl leading-snug">
        <h2 className="text-sm font-semibold" style={{ color: 'var(--q-text)' }}>How these figures were made</h2>
        <p>
          The headline is the sum over the cells read of each cell&apos;s share of readable books times its share with a page to
          fix, pooled across the rounds in the window. Intervals: a rescaled bootstrap that resamples books (never pages)
          inside each cell, with the finite-population correction; cells read only once are pooled with each other for the
          variance; where every book of a cell agrees, a smoothed binomial term stands in for the variance a resample cannot
          show. The 95% interval is a Wilson interval at the sample size that variance implies. The design effect beside n is
          how much the weighting widens the interval against an unweighted sample of the same size, and a row whose
          effective n is under {doc.indicative_below} is greyed. A change between windows is reported only when the difference,
          over the cells both read, is outside ± 1.96 standard errors.
        </p>
        <p>
          Assumptions: books the check could not pair (counted per round) are taken to read like the books of their cell it
          could; the interval is sampling error only, not the reader&apos;s own misses or false alarms. The weekly round gives
          later books to cells whose recent share is less certain (Neyman), with a floor of 12 books a cell over 30 days.
          The hand cut and the era cut overlap by construction: the catalogue rule calls any book dated before 1450 a
          manuscript, so print before 1501 means 1450–1500. Rounds before 20 November 2026 also skipped any book another
          check had read in the 30 days before (at most 2,202 books, about 6% of the frame, measured 2026-11-19), mostly
          books the risk queue chose as likely bad; those rounds may read a little low. Later rounds skip only books this
          sample read.
        </p>
        <p>
          Era: {n0(P.era_from_draw)} books carry the era recorded at the draw; for {n0(P.era_from_catalogue_now)} read before
          the draw recorded it, the era is computed from today&apos;s catalogue date. Weights: {n0(P.population_from_draw)} books
          carry their cell&apos;s readable books frozen at the draw; for {n0(P.population_current)} read before that, today&apos;s
          count of the cell stands in. {n0(P.outside_frame_now)} books read earlier are no longer in the frame (hidden, or less
          than 80% transcribed) and are left out of every figure; they stay in the book lists, greyed.
          {P.post_stratified > 0 && <> {n0(P.post_stratified)} books changed cell since their draw and are counted in today&apos;s cell.</>}
        </p>
        <p>
          One model reader, one read per page. A book read twice counts once (its latest read). Rows of different method
          versions are never pooled: a new version starts a new series.
          {older.length > 0 && <> Earlier series: {older.map(o => `v${o.method_version} (${o.books} books, ${pc(o.windows?.all?.headline.fix.est)})`).join('; ')}.</>}
        </p>
      </section>
    </>,
  );
}
