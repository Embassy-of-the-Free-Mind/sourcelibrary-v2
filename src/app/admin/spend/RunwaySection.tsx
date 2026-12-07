import type { ReactNode } from 'react';
import type { BookLedgerDoc, BookLedgerSummary, RunwayDoc, RunwayLine } from '@/lib/spend-report';
import { LINE_STAGES } from '@/lib/pipeline-line';

/**
 * "Cost per book and runway" on /admin/spend (v3 #1577). Renders the weekly `pipeline-runway` rows that
 * scripts/maintenance/pipeline-runway.mjs writes; computes nothing but sums for display. A line with no metered call
 * on a priced plan shows "not counted", never $0: subscription work is never free, it is a share of a paid week.
 */

const int = (v: number | null | undefined) => (v == null ? '·' : Math.round(v).toLocaleString('en-US'));
const usd = (v: number | null | undefined) => {
  if (v == null) return '·';
  const a = Math.abs(v);
  const d = a >= 100 ? 0 : a >= 1 ? 2 : a >= 0.01 ? 3 : 4;
  return '$' + v.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
};
const mega = (v: number) => (v >= 1e9 ? `${(v / 1e9).toFixed(1)}B` : v >= 1e6 ? `${(v / 1e6).toFixed(1)}M` : v >= 1e3 ? `${Math.round(v / 1e3)}K` : String(v));
const pct = (v: number | null) => (v == null ? '·' : `${Math.round(v * 100)}%`);
const day = (d: string) => new Date(d + 'T00:00:00Z').toLocaleString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
const NC = <span className="text-amber-700">not counted</span>;

const TH = 'px-2 py-1 font-medium text-left';
const TD = 'px-2 py-1 border-b border-stone-100 whitespace-nowrap tabular-nums';
const TDW = 'px-2 py-1 border-b border-stone-100';

function Table({ head, children }: { head: string[]; children: ReactNode }) {
  return (
    <div className="overflow-x-auto rounded border border-stone-200 bg-white">
      <table className="text-sm min-w-full">
        <thead><tr className="text-xs text-stone-500 bg-stone-50">{head.map(h => <th key={h} className={TH}>{h}</th>)}</tr></thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  );
}

function Tiles({ tiles }: { tiles: { v: string; l: string; n?: string }[] }) {
  return (
    <div className="grid gap-3" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))' }}>
      {tiles.map(t => (
        <div key={t.l} className="rounded border border-stone-200 bg-white px-4 py-3 grid gap-0.5 content-start">
          <div className="text-2xl font-semibold text-stone-900 tabular-nums">{t.v}</div>
          <div className="text-sm text-stone-700">{t.l}</div>
          {t.n && <div className="text-xs text-stone-500">{t.n}</div>}
        </div>
      ))}
    </div>
  );
}

const SIDE_LABEL: Record<RunwayLine['side'], string> = {
  ocr: 'every page', translation: 'pages translated', book: 'every page (per-book work)', outside: 'not put on a book',
};

function plans(l: RunwayLine): string {
  return Object.entries(l.by_plan)
    .filter(([, p]) => p.calls > 0)
    .map(([k, p]) => `${k} ${int(p.calls)}${p.usd_week == null ? ' (not priced)' : ''}`)
    .join(' · ') || '·';
}

const stamp = (d: string | null | undefined) => (d ? new Date(d).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'UTC' }) + 'Z' : '·');

function SummaryRows({ rows }: { rows: (BookLedgerSummary & { key: string })[] }) {
  return (
    <>
      {rows.map(g => (
        <tr key={g.key}>
          <td className={TDW}>{g.key}</td>
          <td className={`${TD} text-right`}>{int(g.n)}</td>
          <td className={`${TD} text-right`}>{usd(g.median_usd)}</td>
          <td className={`${TD} text-right`}>{usd(g.p90_usd)}</td>
          <td className={`${TD} text-right`}>{usd(g.per_1k_pages_usd)}</td>
          <td className={`${TD} text-right`}>{g.median_days ?? '·'}</td>
        </tr>
      ))}
    </>
  );
}

/**
 * New books, priced from their own calls (v3 #1585): the `book-cost-ledger:latest` row of
 * scripts/maintenance/book-cost-ledger.mjs. Shown beside the weekly one-pass figure above, which divides a week's spend
 * by a week's pages; this follows each book from its first call to readable in English.
 */
export function BookCohortBlock({ l, bottomUp }: { l: BookLedgerDoc; bottomUp: RunwayDoc['headline'] | null }) {
  const c = l.counts, s = l.summary, o = l.overhead;
  const missing = l.coverage.filter(x => x.days_missing.length);
  return (
    <div id="book-cohort" className="grid gap-3 scroll-mt-4">
      <h3 className="text-sm font-semibold text-stone-900">New books, priced from their own calls (since {stamp(l.cohort.start)})</h3>
      <p className="text-xs text-stone-500 max-w-3xl leading-snug">
        Cohort: {l.cohort.rule}. Finished: {l.finished_rule}. A book&apos;s total is every call a lane log ties to it, on every box, priced as above
        (agy {usd(l.prices.agy.usd_per_mtok)} per 1M tokens, {l.prices.agy.status}); judges, evals and job preflights are not put on a book.
        Ledger as of {stamp(String(l.generated_at))}.
      </p>
      {missing.length > 0 && (
        <p className="text-sm text-amber-800 max-w-3xl">
          Partial: no book rows from {missing.map(x => `${x.box} (${x.days_missing.join(', ')})`).join('; ')}. A book worked on there is missing those calls, so its total is a floor,
          and a book read only there is not in the cohort yet.
        </p>
      )}
      <Tiles tiles={[
        { v: int(c.cohort), l: 'New books in the cohort', n: `${int(c.finished)} finished, ${int(c.in_progress)} in progress (${usd(c.in_progress_usd)} so far)` },
        { v: s.n ? usd(s.median_usd) : '·', l: 'Median $ per finished book', n: s.n ? `p90 ${usd(s.p90_usd)} · n ${s.n} · with overhead ${usd(s.loaded_median_usd)}` : 'no finished book with metered OCR yet' },
        { v: s.n ? usd(s.per_1k_pages_usd) : '·', l: 'Per 1,000 pages of finished books',
          n: `${s.n ? `with overhead ${usd(s.loaded_per_1k_pages_usd)} · ` : ''}one-pass figure above ${usd(bottomUp?.one_pass_per_1k_non_english_usd)} (not English)` },
        { v: s.n && s.median_days != null ? `${s.median_days} days` : '·', l: 'Median days, first call to finished', n: s.n ? `p90 ${s.p90_days ?? '·'} days` : '' },
        { v: o.unattributed_share == null ? '·' : pct(o.unattributed_share), l: 'Pipeline calls tied to no book', n: `${usd(o.unattributed_usd)} of ${usd(o.counted_usd)} counted since ${day(o.since)}; older books ${usd(o.older_books_usd)}, new ${usd(o.cohort_usd)}` },
      ]} />
      {s.n > 0 && (
        <div className="grid gap-3 lg:grid-cols-2">
          <Table head={['Language', 'Finished', 'Median', 'p90', 'Per 1,000 pages', 'Median days']}><SummaryRows rows={l.by_language} /></Table>
          <Table head={['Route (OCR → English)', 'Finished', 'Median', 'p90', 'Per 1,000 pages', 'Median days']}><SummaryRows rows={l.by_route} /></Table>
        </div>
      )}
      {l.books.length > 0 && (
        <Table head={['Finished', 'Book', 'Language', 'Pages', '$ total', '$ per 1,000 pages', 'Days', 'Route', 'After finish']}>
          {l.books.map(b => b.frozen && (
            <tr key={b.book_id}>
              <td className={TD}>{stamp(b.frozen.finished_at)}</td>
              <td className={TDW}><a className="underline" href={`/book/${b.book_id}`}>{b.title || b.book_id}</a>{!b.frozen.ocr_metered && <div className="text-xs text-amber-700">OCR not metered (GPU or IA): not in the median</div>}</td>
              <td className={TD}>{b.language ?? '·'}</td>
              <td className={`${TD} text-right`}>{int(b.pages)}</td>
              <td className={`${TD} text-right`}>{usd(b.frozen.usd)}</td>
              <td className={`${TD} text-right`}>{usd(b.frozen.per_1k_pages_usd)}</td>
              <td className={`${TD} text-right`}>{b.frozen.days ?? '·'}</td>
              <td className={`${TD} text-stone-500`}>{b.frozen.route ?? '·'}</td>
              <td className={`${TD} text-right`}>{b.usd_after_finish ? usd(b.usd_after_finish) : '·'}</td>
            </tr>
          ))}
        </Table>
      )}
      <p className="text-xs text-stone-500 max-w-3xl leading-snug">
        {o.note} Books whose OCR came from a GPU or IA engine ({int(c.finished_ocr_unmetered)} finished) are left out of the median: their OCR has no metered call.
        Not counted here, as above: GPU box rent, paid API calls, the import preview, non-model steps. Written by scripts/maintenance/book-cost-ledger.mjs, v3 #1585.
      </p>
    </div>
  );
}

export function RunwaySection({ docs, ledger = null }: { docs: RunwayDoc[]; ledger?: BookLedgerDoc | null }) {
  const r = docs[0];
  if (!r) {
    return (
      <section id="runway" className="grid gap-3 content-start min-w-0 scroll-mt-4">
        <h2 className="text-base font-semibold text-stone-900">Cost per book and runway</h2>
        <p className="text-sm text-stone-600">No weekly row yet. It is written by <code className="font-mono text-xs">scripts/maintenance/pipeline-runway.mjs --apply</code> (weekly on main, v3 #1577).</p>
        {ledger && <BookCohortBlock l={ledger} bottomUp={null} />}
      </section>
    );
  }
  const h = r.headline;
  const L = r.backlog.live;
  const counted = new Set(r.lines.filter(l => l.counted && l.stage).map(l => l.stage));
  // Chapters and the index are written in the summary's call (pipeline-line.ts `inside`), so they are counted with it.
  for (const k of ['chapters', 'index']) if (counted.has('enrich')) counted.add(k);
  const stagesNotCounted = LINE_STAGES.filter(s => !counted.has(s.key)).map(s => s.label);
  const agy = r.prices.agy;
  const cl = r.prices.claude.list_usd_per_account_week;
  const intro =
    `Week ${day(r.window.since)} to ${day(r.window.until)} (${r.window.days} days). Subscription work is priced as the plan fee times the share of an ` +
    `account-week it used ($${r.prices.fee_week_usd} an account-week). agy (Gemini): ${(agy.share_per_mtok * 100).toPrecision(3)}% of a week per 1M tokens, ` +
    `${usd(agy.usd_per_mtok)} per 1M (${agy.status}, ${agy.window}). Claude: list price of the tokens over ${cl ? `$${cl.mid.toLocaleString('en-US')}` : '?'} of list calls an account-week. ` +
    `Per 1,000 pages divides a stage's week by the pages first read (${int(r.base.first_read_pages)}) or translated (${int(r.base.translated_pages)}) in the same week, on every box.`;

  return (
    <section id="runway" className="grid gap-3 content-start min-w-0 scroll-mt-4">
      <h2 className="text-base font-semibold text-stone-900">Cost per book and runway, week to {day(r.window.until)}</h2>
      <p className="text-xs text-stone-500 max-w-3xl leading-snug">{intro}</p>
      {!r.complete && (
        <p className="text-sm text-amber-800 max-w-3xl">
          Partial week: no token rows from {r.coverage.filter(c => c.days_with_rows < r.window.days).map(c => `${c.box} (${c.days_with_rows} of ${r.window.days} days)`).join(', ')}.
          Their calls are missing while their pages are in the base, so every dollar figure below is a floor.
        </p>
      )}
      <Tiles tiles={[
        { v: usd(h.one_pass_per_1k_non_english_usd), l: 'Per 1,000 pages, one pass (not English)',
          n: `OCR ${usd(h.ocr_per_1k_usd)} + per-book work ${usd(h.book_overhead_per_1k_usd)} + translation ${usd(h.translation_per_1k_usd)}; English ${usd(h.one_pass_per_1k_english_usd)}` },
        { v: usd(h.per_avg_book_non_english_usd), l: `Average live book (${int(h.avg_live_book_pages)} pages)`, n: `English book ${usd(h.per_avg_book_english_usd)}. One pass, not the finished-book cost` },
        { v: usd(L.usd), l: 'Live backlog, at these rates', n: `${mega(L.ocr_pages)} pages to OCR, ${mega(L.translate_pages)} to translate · ${L.account_weeks ?? '·'} account-weeks` },
        { v: L.weeks_at_pools == null ? '·' : `${L.weeks_at_pools} weeks`, l: `To finish live books at ${r.pools.n} agy pools`,
          n: `At this week's page pace: OCR ${L.weeks_at_page_pace_ocr ?? '·'} weeks, translation ${L.weeks_at_page_pace_translation ?? '·'} weeks` },
        { v: usd(h.week_usd), l: 'Counted this week', n: `${h.week_account_weeks ?? '·'} account-weeks of subscription work, all stages below` },
      ]} />

      {ledger && <BookCohortBlock l={ledger} bottomUp={h} />}

      <Table head={['Stage', 'Divided by', 'Calls', 'Tokens', 'Measured', '$ this week', '$ per 1,000', 'Pages per call (agy)', 'Calls by plan']}>
        {r.lines.map(l => (
          <tr key={l.key}>
            <td className={TDW}>{l.label}{l.not_counted_why && <div className="text-xs text-stone-500">{l.not_counted_why}</div>}</td>
            <td className={`${TD} text-stone-500`}>{SIDE_LABEL[l.side]}</td>
            <td className={`${TD} text-right`}>{int(l.calls)}</td>
            <td className={`${TD} text-right`}>{l.tokens ? mega(l.tokens) : '·'}</td>
            <td className={`${TD} text-right`}>{pct(l.measured_share)}</td>
            <td className={`${TD} text-right`}>{l.counted ? usd(l.usd_week) : NC}</td>
            <td className={`${TD} text-right`}>{l.counted ? usd(l.per_1k_base_usd) : NC}</td>
            <td className={`${TD} text-right`}>{l.base && Object.keys(l.units).some(u => u.startsWith('pages')) ? (l.by_plan.agy?.pages_per_call ?? '·') : '·'}</td>
            <td className={`${TD} text-stone-500`}>{plans(l)}{l.unpriced_tokens ? ` · ${mega(l.unpriced_tokens)} tokens not priced` : ''}</td>
          </tr>
        ))}
      </Table>
      <p className="text-xs text-stone-500 max-w-3xl leading-snug">
        Measured = share of the tokens the lanes logged themselves; the rest are ledger calls priced at the measured mean of the same stage
        (spend-vs-output.mjs). Pages per call = pages written by agy over agy calls, as the lanes send them. {h.note}
      </p>

      <Table head={['Backlog', 'Books', 'Pages to OCR', 'Pages to translate', 'At these rates', 'Account-weeks']}>
        {r.backlog.rows.map(b => (
          <tr key={`${b.scope}-${b.part}`}>
            <td className={TDW}>{b.scope === 'live' ? 'Live books' : 'All books'}, {b.part === 'ready' ? 'in the line' : 'blocked or held'}</td>
            <td className={`${TD} text-right`}>{int(b.books)}</td>
            <td className={`${TD} text-right`}>{int(b.ocr_pages)}</td>
            <td className={`${TD} text-right`}>{int(b.translate_pages)}</td>
            <td className={`${TD} text-right`}>{usd(b.usd)}</td>
            <td className={`${TD} text-right`}>{b.account_weeks ?? '·'}</td>
          </tr>
        ))}
      </Table>

      <div className="grid gap-1 text-sm text-stone-700 max-w-3xl">
        <div className="font-medium text-stone-900">Not in the figures above</div>
        <ul className="list-disc pl-5 grid gap-1">
          {stagesNotCounted.length > 0 && <li>Stages of the line with no priced call this week: {stagesNotCounted.join(', ')}. {NC}.</li>}
          {r.not_counted.map(n => <li key={n.what}>{n.what}: {NC}, {n.why}.</li>)}
          {r.fixed && <li>Fixed: Source Library boxes {usd(r.fixed.boxes_week_usd)} a week ({r.fixed.boxes} boxes, {r.fixed.source}). Not put on a book.</li>}
          {r.waste && <li>Unused subscription capacity, the week to {String(r.waste.week?.to ?? '').slice(0, 10)}: {usd(r.waste.unused_usd)} ({r.waste.source}).</li>}
        </ul>
      </div>

      {docs.length > 1 && (
        <Table head={['Week to', 'Complete', 'Per 1,000 pages (not English)', 'Average book', 'Live backlog', 'Weeks at pools']}>
          {docs.map(d => (
            <tr key={d._id}>
              <td className={TD}>{day(d.window.until)}</td>
              <td className={TD}>{d.complete ? 'yes' : `no (${d.missing_boxes.join(', ')})`}</td>
              <td className={`${TD} text-right`}>{usd(d.headline.one_pass_per_1k_non_english_usd)}</td>
              <td className={`${TD} text-right`}>{usd(d.headline.per_avg_book_non_english_usd)}</td>
              <td className={`${TD} text-right`}>{usd(d.backlog.live.usd)}</td>
              <td className={`${TD} text-right`}>{d.backlog.live.weeks_at_pools ?? '·'}</td>
            </tr>
          ))}
        </Table>
      )}

      <p className="text-xs text-stone-500 max-w-3xl leading-snug">
        Sources: tokens, ops_reports spend-vs-output:&lt;box&gt;:&lt;day&gt; ({r.coverage.map(c => `${c.box} ${c.days_with_rows}/${r.window.days}`).join(', ')});
        pages, {r.base.source}; agy rate, {agy.source} (n {agy.n}); Claude, {r.prices.claude.source}; backlog, {r.backlog.source};
        pools, {r.pools.source} ({r.pools.names.join(', ') || 'none'}). Written by scripts/maintenance/pipeline-runway.mjs, v3 #1577.
      </p>
    </section>
  );
}
