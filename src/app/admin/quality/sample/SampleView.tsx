'use client';
/**
 * The interactive half of /admin/quality/sample (v3#550): the window selector (last 8 weeks / this month / all time) and
 * the language drill-down. It only picks among figures the snapshot already holds (ops_reports/quality-sample); it
 * computes no estimate. The book list is filtered by date and language, which is a lookup, not an aggregate.
 */
import { useState } from 'react';
import type { QualitySampleReport, SampleSeries, WindowKey, BookRow, Controls } from '@/lib/quality-sample-report';
import { Section, Table, NoMeasurement } from '../QualityUi';
import { ShareRow, ShareRowsHead, KindSplit, VerdictBar, HeadlineOverTime, pc, ciText } from './SampleCharts';
import FactorPanels, { ModelGapLine } from './FactorPanels';

const band = (c?: [number, number] | null) => (c ? `${pc(c[0])}–${pc(c[1])}` : 'no interval');
const pts = (x: number) => `${x >= 0 ? '+' : '−'}${Math.abs(Math.round(100 * x))} points`;

const WINDOWS: { key: WindowKey; label: string }[] = [
  { key: 'w8', label: 'Last 8 weeks' },
  { key: 'month', label: 'This month' },
  { key: 'all', label: 'All time' },
];
const FORM: Record<string, string> = { print: 'Print', ms: 'Manuscript' };
const formLabel = (f: string) => FORM[f] ?? f;
const day = (iso: string | Date | null | undefined) =>
  iso ? new Date(iso).toLocaleString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' }) : '–';
const n0 = (n: number | null | undefined) => (n == null ? '–' : n.toLocaleString('en-US'));
const KIND: Record<string, string> = { transcription: 'T', english: 'E', break: 'B' };

function windowStart(key: WindowKey, generated: Date): number {
  if (key === 'w8') return generated.getTime() - 56 * 864e5;
  if (key === 'month') return Date.UTC(generated.getUTCFullYear(), generated.getUTCMonth(), 1);
  return -Infinity;
}

function controlsText(c: Controls) {
  if (!c) return 'none run';
  return Object.entries(c).map(([kind, t]) => `${kind.replace('_', '-')} ${t.caught} of ${t.planted}`).join(' · ');
}

function BookList({ books }: { books: BookRow[] }) {
  if (!books.length) return <p className="text-xs q-muted">No books in this window.</p>;
  return (
    <ul className="grid gap-1 text-xs">
      {books.map(b => (
        <li key={b.book_id} className="leading-snug" style={b.in_frame_now ? undefined : { color: 'var(--q-muted)' }}>
          <a href={`/book/${b.book_id}`}>{b.title || b.book_id}</a>{' '}
          <span className="q-muted">· {formLabel(b.form)} · {b.era} · {b.verdict}{b.in_frame_now ? '' : ' · not in today’s frame, left out of the figures'}</span>
          {b.finding_pages.length > 0 && (
            <span> · {b.finding_pages.map((p, i) => (
              <span key={p.page}>{i > 0 && ', '}<a href={`/book/${b.book_id}?page=${p.page}`}>p.{p.page}</a> <span className="q-muted">{p.kinds.map(k => KIND[k]).join('+')}</span></span>
            ))}</span>
          )}
        </li>
      ))}
    </ul>
  );
}

export default function SampleView({ doc, S }: { doc: QualitySampleReport; S: SampleSeries }) {
  const [win, setWin] = useState<WindowKey>('all');
  const [openLang, setOpenLang] = useState<string | null>(null);
  const [showSmall, setShowSmall] = useState(false);
  const W = S.windows[win];
  const generated = new Date(doc.generated_at);
  const from = windowStart(win, generated);
  const books = S.book_rows.filter(b => +new Date(b.checked_at) >= from);
  const minN = doc.indicative_below;
  const markers = doc.method_changes.slice(1).map(m => ({ at: m.first, label: `method v${m.method_version}` }));
  const over = win === 'w8'
    ? { pts: S.rolling.map(r => ({ at: r.window_end, n: r.n, share: r.fix })), label: 'Rolling 8 weeks, one point a week, each weighted inside its own window' }
    : win === 'month'
      ? { pts: S.months.map(m => ({ at: `${m.month}-15T00:00:00Z`, n: m.n, share: m.fix })), label: 'One point a calendar month, each weighted inside its own month' }
      : { pts: S.cumulative.map(r => ({ at: r.window_end, n: r.n, share: r.fix })), label: 'Everything read up to each week: the band narrows as books accumulate' };
  const fa = doc.form_audit;
  // Fable review M4: books read earlier that today's frame no longer holds are left out of the figures; say how many, and how they read.
  const outRows = S.book_rows.filter(b => !b.in_frame_now);
  const outside = outRows.length ? { n: outRows.length, fix: outRows.filter(b => b.fix).length } : null;
  // Sorted by share, as the slides; languages read on fewer than the floor follow, greyed, behind a toggle.
  const langs = W ? [...W.languages].sort((a, b) => Number(a.indicative) - Number(b.indicative) || (a.fix.est ?? 0) - (b.fix.est ?? 0) || b.n - a.n) : [];
  const smallN = langs.filter(l => l.indicative).length;
  // By model, by processing date, other factors (v3 #581): computed over all time only, whatever the window.
  const F = S.windows.all?.factors ?? null;

  return (
    <>
      <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Window">
        {WINDOWS.map(w => (
          <button key={w.key} type="button" onClick={() => setWin(w.key)} aria-pressed={win === w.key}
            className="q-card px-3 py-1 text-sm cursor-pointer"
            style={win === w.key ? { background: 'var(--q-text)', color: 'var(--q-bg)', borderColor: 'var(--q-text)' } : undefined}>
            {w.label}{S.windows[w.key] ? ` · ${S.windows[w.key]!.headline.n}` : ' · none'}
          </button>
        ))}
      </div>

      <p className="text-sm leading-snug">
        {S.what_changed ?? <span className="q-muted">{S.change
          ? `No change detected against the 8 weeks before, over the ${S.change.cells} cells read in both (${S.change.n_prev} and ${S.change.n_cur} books): ${pc(S.change.prev)} then ${pc(S.change.cur)}, a difference of ${pts(S.change.diff)} that could be anywhere within ± ${Math.round(100 * S.change.half)} points.`
          : 'Nothing to compare yet: no books were read in the 8 weeks before the last 8.'}</span>}
      </p>
      {F && <ModelGapLine F={F} issue={doc.paired_arm_issue} />}

      {!W ? <NoMeasurement what={`no books read in “${WINDOWS.find(w => w.key === win)!.label.toLowerCase()}”`} /> : (
        <>
          <div className="grid gap-4 md:grid-cols-2">
            <div className="q-card px-4 py-3 grid gap-1 content-start">
              <div className="text-sm">Books with a page to fix, somewhere in 10 pages</div>
              <div className="flex items-baseline gap-3 flex-wrap">
                <span className="text-4xl font-semibold tabular-nums">{pc(W.headline.fix.est)}</span>
                <span className="text-sm q-muted tabular-nums">95% {ciText(W.headline.fix)}</span>
              </div>
              <div className="text-xs q-muted leading-snug">
                {n0(W.headline.n)} books read in {W.headline.cells_read} cells; design effect {W.headline.deff ?? '–'} (effective n {W.headline.n_eff}).
                {W.headline.thin ? <> <strong>Thin window:</strong> a median of {W.headline.median_per_cell} books a cell, so this interval is rough.</> : null}
                {' '}It stands for the {n0(doc.population.eligible_books)} books the check can read, {pc(doc.population.eligible_books / doc.population.served_books)} of
                the {n0(doc.population.served_books)} books served (the rest have under 80% of their pages transcribed); the cells read hold {pc(W.headline.coverage)} of those.
                {outside ? <> {outside.n} books read earlier are now outside it and left out; {outside.fix} of them had a page to fix.</> : null}
                Any serious error, fix or caveat: {pc(W.headline.serious.est)} ({ciText(W.headline.serious)}).
              </div>
              {W.headline.page_level ? (
                <div className="text-xs leading-snug">
                  <b>By page:</b> {pc(W.headline.page_level.any.est)} of pages carry a serious finding (95% {band(W.headline.page_level.any.ci)}),{' '}
                  {pc(W.headline.page_level.transcription.est)} in the transcription. <span className="q-muted">Each book weighted by its cell and by its
                  length, its {n0(W.headline.page_level.pages_read)} pages read standing for its pages; the interval resamples books.</span>
                </div>
              ) : null}
              {doc.text_coverage ? (
                <div className="text-xs q-muted leading-snug">
                  By text: the books the check can read hold {pc(doc.text_coverage.share)} of the {n0(doc.text_coverage.served_text_pages)} transcribed
                  pages served. {n0(doc.text_coverage.partial_books)} partly transcribed books ({n0(doc.text_coverage.partial_pages)} pages) are in no draw.
                  {doc.text_coverage.left_frame.cells.length ? <> Not covered: {doc.text_coverage.left_frame.cells.join(', ')} ({n0(doc.text_coverage.left_frame.books)} books),
                    where the check could pair no book in 5 rounds running.</> : null}
                </div>
              ) : null}
            </div>
            <div className="q-card px-4 py-3 grid gap-2 content-start">
              <div className="text-sm">What the check found</div>
              <VerdictBar v={W.headline.verdicts} />
              <p className="text-xs q-muted leading-snug">
                One AI reader (Claude Opus) reads two facing pages from each fifth of a book against the scans. No person has
                checked these verdicts; the planted controls below are how we know the reader still catches a wrong leaf.
              </p>
            </div>
          </div>

          <div className="grid gap-8 lg:grid-cols-[3fr_2fr]">
            <Section n={1} title="By language" sub={<>Dot: weighted share of books with a page to fix; band: 95% interval; then books read. Grey: an effective n under {minN} books, indicative only. Tap a language for its cuts and its books.</>}>
              <div className="grid gap-1">
                <ShareRowsHead label="Language" />
                {langs.filter(l => showSmall || !l.indicative).map(l => (
                  <div key={l.language} className="grid gap-1">
                    <ShareRow label={l.language} d={l} open={openLang === l.language} onClick={() => setOpenLang(openLang === l.language ? null : l.language)} sub={<KindSplit d={l} />} />
                    {openLang === l.language && (
                      <div className="q-card px-3 py-2 grid gap-2 my-1">
                        <div className="grid gap-1">
                          <ShareRowsHead label="Hand" />
                          {l.by_form.map(f => <ShareRow key={f.form} label={formLabel(f.form)} d={f} />)}
                        </div>
                        <div className="grid gap-1">
                          <ShareRowsHead label="Date" />
                          {l.by_era.map(e => <ShareRow key={e.era} label={e.era} d={e} />)}
                        </div>
                        <div className="text-xs"><b>Books read ({books.filter(b => b.language === l.language).length})</b>; each finding links to its page. <span className="q-muted">T transcription · E English · B page break or wrong leaf</span></div>
                        <BookList books={books.filter(b => b.language === l.language)} />
                      </div>
                    )}
                  </div>
                ))}
                {smallN > 0 && (
                  <button type="button" onClick={() => setShowSmall(!showSmall)} aria-expanded={showSmall} className="text-xs text-left q-muted underline cursor-pointer mt-1">
                    {showSmall ? 'Hide' : 'Show'} the {smallN} {smallN === 1 ? 'language' : 'languages'} with an effective n under {minN} books (indicative only)
                  </button>
                )}
              </div>
            </Section>

            <div className="grid gap-8 content-start">
              <Section n={2} title="By hand" sub={fa
                ? <>Print or manuscript is a catalogue rule. Claude Opus judged one page image of each of {fa.n} audited books without seeing the label.
                  {fa.weighted && fa.by_label?.print?.rate != null && fa.by_label?.ms?.rate != null
                    ? <> Weighted to the frame, {pc(fa.by_label.print.rate)} of books labelled print are handwritten (95% {band(fa.by_label.print.ci)}, {fa.by_label.print.n} audited) and {pc(fa.by_label.ms.rate)} labelled manuscript are printed ({band(fa.by_label.ms.ci)}, {fa.by_label.ms.n} audited).
                        {fa.top_cells?.[0] ? <> Most of it is {fa.top_cells[0].cell}: {fa.top_cells[0].misclassified} of {fa.top_cells[0].audited} audited were handwritten copies.</> : null}</>
                    : <> {fa.misclassified} labelled wrongly ({pc(fa.rate)}).</>}
                  {fa.approximate ? ' Above 10%: treat this cut as approximate.' : ''}</>
                : <>Print or manuscript is a catalogue rule; its error rate has not been measured yet, so treat this cut as approximate.</>}>
                <div className="grid gap-1">
                  <ShareRowsHead label="Hand" />
                  {W.hands.map(h => <ShareRow key={h.form} label={formLabel(h.form)} d={h} sub={<KindSplit d={h} />} />)}
                </div>
              </Section>
              <Section n={3} title="By date" sub={<>The catalogue date. Inside each cell the draw is spread over the dates in proportion to the books. Shown where {minN} or more books were read; the rest are grey.</>}>
                <div className="grid gap-1">
                  <ShareRowsHead label="Date" />
                  {W.eras.map(e => <ShareRow key={e.era} label={e.era} d={e} />)}
                </div>
              </Section>
            </div>
          </div>

          <Section n={4} title="Over time" sub={<>{over.label}. Band: 95% interval; n: books behind the point. A dashed line marks a new method version (series never pool across versions).</>}>
            <HeadlineOverTime points={over.pts} label={`Share of books with a page to fix: ${over.label}`} markers={markers} />
          </Section>

          <Section n={5} title="Does the sample look like the library?" sub="For the cells read, today's readable books (frame) beside the sample, weighted. SE: the gap in standard errors at the sample's effective n; beyond 2 (red) the draw may have a hole.">
            <div className="grid gap-3 md:grid-cols-3">
              {W.balance.map(b => (
                <Table key={b.dim} head={[b.dim === 'provider' ? 'Library' : b.dim === 'pages' ? 'Pages' : 'Date', 'Frame', 'Sample', 'Gap', 'SE']}>
                  {b.rows.map(r => (
                    <tr key={r.cat} style={r.z != null && Math.abs(r.z) > 2 ? { color: 'var(--q-bad)' } : undefined}>
                      <td>{r.cat}</td><td>{pc(r.frame)}</td><td>{pc(r.sample)}</td><td>{r.diff > 0 ? '+' : ''}{pc(r.diff)}</td><td>{r.z ?? '–'}</td>
                    </tr>
                  ))}
                </Table>
              ))}
            </div>
          </Section>

          <Section n={6} title="Cells" sub="The draw's strata, language × hand. Inside a cell every book has the same weight: readable books in the cell over books read.">
            <Table head={['Cell', 'Readable books', 'Read', 'Page to fix', 'Any serious']}>
              {W.cells.map(c => (
                <tr key={c.cell} style={c.indicative ? { color: 'var(--q-muted)' } : undefined}>
                  <td>{c.cell}</td><td>{n0(c.frame_books)}</td><td>{c.n}</td>
                  <td>{pc(c.fix.est)} <span className="q-muted text-xs">({ciText(c.fix)})</span></td>
                  <td>{pc(c.serious.est)}</td>
                </tr>
              ))}
            </Table>
          </Section>
        </>
      )}

      {F ? (
        <>
          <p className="text-xs q-muted -mb-4">Sections 7 to 9 are over all books read{win !== 'all' ? ', whatever window is chosen above' : ''}: a cell needs every book it has.</p>
          <FactorPanels F={F} minN={minN} first={7} />
        </>
      ) : null}

      <Section n={F ? 10 : 7} title="Rounds" sub="Each round: how it allocated, how many books the 30-day rule excluded, how many it could not pair, and its planted controls (a wrong leaf or a carry-over the reader must catch).">
        <Table head={['Round', 'Read', 'Allocation', 'Books', 'To fix', 'Excluded', 'Not pairable', 'Controls caught']}>
          {[...S.rounds].reverse().map(r => (
            <tr key={r.round}>
              <td>{r.round}</td><td className="whitespace-nowrap">{day(r.first)}</td><td>{r.allocation ?? 'not recorded'}</td>
              <td>{r.books}</td><td>{r.fix}</td><td>{n0(r.excluded_recent)}</td><td>{n0(r.not_drawable)}</td><td>{controlsText(r.controls)}</td>
            </tr>
          ))}
        </Table>
      </Section>

      <RepeatReads doc={doc} n={F ? 11 : 8} />
    </>
  );
}

/** v3#811 items 7 and 9: how often two reads of the same pages agree, inside a version and across two. */
function RepeatReads({ doc, n }: { doc: QualitySampleReport; n: number }) {
  const rr = Object.entries(doc.repeat_reads ?? {}).sort((a, b) => Number(b[0]) - Number(a[0]));
  const vp = doc.version_pairs ?? [];
  if (!rr.length && !vp.length) return null;
  return (
    <Section n={n} title="Does the reader say the same thing twice?" sub="Two reads of one book on the same pages, fix or not. Inside a version: every read of any stratum against the read before it; a deliberate second read is 5% of the uniform books since #811. Across versions: the latest read under each, the evidence for pooling the two series.">
      {rr.length ? (
        <Table head={['Version', 'Pairs', 'Agree', 'Kappa', 'Fix, then not', 'Not, then fix', 'Deliberate']}>
          {rr.map(([v, a]) => (
            <tr key={v}><td>v{v}</td><td>{a.pairs}</td><td>{a.agree} ({pc(a.agreement, 1)})</td><td>{a.kappa ?? '–'}</td><td>{a.fix_to_not}</td><td>{a.not_to_fix}</td><td>{a.deliberate}</td></tr>
          ))}
        </Table>
      ) : null}
      {vp.length ? (
        <Table head={['Versions', 'Books', 'Agree', 'Fix only before', 'Fix only after', 'Shift in fix', '95%', 'Of them uniform']}>
          {vp.map(p => (
            <tr key={`${p.from}-${p.to}`}>
              <td>v{p.from} to v{p.to}</td><td>{p.pairs}</td><td>{pc(p.agreement, 1)}</td><td>{p.fix_only_from}</td><td>{p.fix_only_to}</td>
              <td>{pts(p.shift)}</td><td>{pts(p.ci[0])} to {pts(p.ci[1])}</td><td>{p.uniform?.pairs ?? 0}</td>
            </tr>
          ))}
        </Table>
      ) : <p className="text-xs q-muted">No book read on the same pages under two versions yet.</p>}
    </Section>
  );
}
