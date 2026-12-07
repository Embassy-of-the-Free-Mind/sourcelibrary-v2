import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import Link from 'next/link';
import { getDb } from '@/lib/mongodb';
import { getSession } from '@/lib/auth-helpers';
import { readFreshDashboardSnapshot } from '@/lib/dashboard-snapshot';
import { getSpendReport, redactForViewer, resolveSpendViewer, type SpendData } from '@/lib/spend-report';
import {
  RATES, readHomepageStats, readLibraryDashboard, readMetricsHistory, readMetricsSnapshot,
  type Ladder, type LibraryDashboard, type Rung,
} from '@/lib/library-dashboard';
import { Bars, HBars, Legend, LineChart, Panel, PipelineCumulative } from './DashboardCharts';
import { ReadersMap } from './ReadersMap';
import { Grid2, Section, Tiles } from './dashboard-layout';
import { RAMP, SERIES, dayLabel, fmtFull, fmtK, fmtUsd, monthLabel } from './dashboard-format';

/**
 * /admin — the whole library on one page (#3943, replaces the 2026-05 GitHub-dark
 * client dashboard). Server-rendered from snapshots only (#2980): the hourly
 * dashboard_snapshot, the daily library_dashboard (Hetzner, 05:55 UTC), the daily
 * metrics_snapshot + metrics_history, homepage_stats, and the private spend
 * report for allow-listed viewers (same gate as /admin/spend). Nothing here
 * aggregates on request. Each section links to the detailed page it summarises.
 */
export const metadata: Metadata = { title: 'Dashboard', robots: { index: false, follow: false } };
export const dynamic = 'force-dynamic';
export const revalidate = 0;

const pct = (a: number, b: number) => (b ? `${((100 * a) / b).toFixed(1)}%` : '–');
const signed = (n: number) => `${n >= 0 ? '+' : '−'}${fmtK(Math.abs(n))}`;
const ago = (ms: number) => ms < 3600e3 ? `${Math.max(1, Math.round(ms / 60e3))} min ago` : ms < 48 * 3600e3 ? `${Math.round(ms / 3600e3)} h ago` : `${Math.round(ms / 86400e3)} days ago`;
const RUNG_NAME: Record<Rung, string> = { no_text: 'No text', transcribing: 'Transcribing', transcribed: 'Transcribed', translating: 'Translating', readable: 'Readable', complete: 'Complete' };
const usdRange = (lo: number, hi: number) => `${fmtUsd(lo)} – ${fmtUsd(hi)}`;

const NAV = [['glance', 'At a glance'], ['library', 'The library'], ['pipeline', 'Pipeline'], ['backlog', 'What’s left'], ['spend', 'Spend'], ['readers', 'Readers'], ['storage', 'Storage'], ['defs', 'Definitions']] as const;

function LadderBar({ title, l, rungs }: { title: string; l: Ladder; rungs: Rung[] }) {
  const n = rungs.map(r => (l.other[r] || 0) + (l.en[r] || 0)), tot = n.reduce((a, b) => a + b, 0);
  return (
    <div className="grid gap-1">
      <div className="flex justify-between text-xs text-stone-600"><span>{title}</span><span>{fmtFull(tot)} books</span></div>
      <div className="flex gap-0.5 h-6">
        {rungs.map((r, i) => n[i] > 0 && (
          <div key={r} className="flex items-center justify-center font-mono text-[11px] min-w-0" title={`${RUNG_NAME[r]}: ${fmtFull(n[i])} books (${pct(n[i], tot)})`}
            style={{ flex: `${n[i]} 0 0`, background: RAMP[i], color: i >= 3 ? '#fff' : '#1c1917', borderRadius: i === 0 ? '4px 0 0 4px' : i === rungs.length - 1 ? '0 4px 4px 0' : 0 }}>
            {n[i] / tot >= 0.09 && <span>{fmtK(n[i])}</span>}
          </div>
        ))}
      </div>
    </div>
  );
}

function Missing({ what, how }: { what: string; how: string }) {
  return <div className="rounded border border-amber-200 bg-amber-50 text-amber-900 text-sm px-3 py-2">{what} has not been written yet. {how}</div>;
}

export default async function AdminDashboard() {
  const db = await getDb();
  const session = await getSession();
  // The one live read on this page: a count over api_key_requests, a collection
  // of a few hundred rows at most. It is the queue, not a statistic, so a
  // snapshot would show requests already answered.
  const [lib, snap, metricsRead, history, home, spendViewer, keyRequests] = await Promise.all([
    readLibraryDashboard(db), readFreshDashboardSnapshot(db), readMetricsSnapshot(db), readMetricsHistory(db), readHomepageStats(db), resolveSpendViewer(session),
    db.collection('api_key_requests').countDocuments({ status: 'pending' }).catch(() => null),
  ]);
  const isSuperadmin = (session?.user as { role?: string } | undefined)?.role === 'superadmin';
  const metrics = metricsRead?.data ?? null, metricsAge = metricsRead?.ageMs ?? null;
  // Readers = likely-human fingerprints (#48). Null until the first snapshot that carries them.
  // Both halves or neither: a run of the older script rewrites `series` whole and
  // would leave `likely` behind without its days.
  const readerDays = metrics?.series.likelyDaily ?? [];
  const R = readerDays.length > 1 ? metrics?.likely ?? null : null;
  // Standard definitions (#820): Plausible/GA4 visitors, visits and pageviews, COUNTER 5.1 book use,
  // likely-human tier. Null on snapshots written before #826; the old tiles stand in until then.
  const std = metrics?.standard ?? null, S = std?.tiers.likely ?? null;
  const stdSpan = std ? `${dayLabel(std.from.slice(0, 10))} to ${dayLabel(new Date(+new Date(std.to) - 864e5).toISOString().slice(0, 10))}` : '';
  const sumPv = (rows: typeof readerDays) => rows.reduce((a, d) => a + d.likelyPageviews, 0);
  const readerPv7 = sumPv(readerDays.slice(-7)), readerPvPrev7 = sumPv(readerDays.slice(-14, -7));
  // The newest day before the snapshot's own (UTC) day: the snapshot runs mid-morning, so its last day is partial.
  const assistantLastFullDay = metrics?.traffic.fromAssistants?.byDay?.filter(d => d.date < new Date(metrics.generatedAt).toISOString().slice(0, 10)).at(-1) ?? null;
  let spend: SpendData | null = null;
  if (spendViewer) { const doc = await getSpendReport(); if (doc) spend = redactForViewer(doc.data, spendViewer); }

  const L: LibraryDashboard | null = lib?.data ?? null;
  const live = L?.totals.live, all = L?.totals.all;
  const days = L?.pipeline.days ?? [];
  const lastDay = days.at(-1), monthAgo = days[Math.max(0, days.length - 31)];
  const latestSpendMonth = spend?.monthly.months.at(-1);
  const monthTotal = (m: { vendors: Record<string, { v: number }> }) => Object.values(m.vendors).reduce((a, c) => a + (c?.v || 0), 0);

  return (
    <main className="px-4 sm:px-6 py-8 max-w-7xl mx-auto grid gap-10">
      <header className="grid gap-1.5">
        <div className="text-[11px] uppercase tracking-wider text-stone-500 font-mono">Source Library · the whole library on one page</div>
        <h1 className="text-3xl font-semibold text-stone-900">Dashboard</h1>
        {live && L && (
          <p className="text-sm text-stone-600 max-w-3xl">
            <b className="text-stone-900">{fmtFull(live.books)} books</b> and <b className="text-stone-900">{fmtK(live.pages)} pages</b> are open to readers{home ? ` in ${home.languageCount} languages` : ''}. <b className="text-stone-900">{fmtFull(L.totals.readableLive)}</b> of those books can be read in English today.
            {S ? <> {fmtK(S.visitors)} visitors (likely human) in the last {std!.days} days, about {fmtFull(S.visitorsPerDayMedianLast14)} a day.</>
              : R ? <> About {fmtK(R.mau)} people read something in the last 30 days.</> : metrics && <> {fmtK(metrics.engagement.mau)} browser fingerprints loaded a page in the last 30 days, crawler fleets included.</>}
            {latestSpendMonth && <> {monthLabel(latestSpendMonth.month)} cost {fmtUsd(monthTotal(latestSpendMonth))} in vendors.</>}
          </p>
        )}
        <p className="text-[11px] text-stone-500 font-mono">
          breakdowns {lib ? ago(lib.ageMs) : 'missing'}{lib?.stale ? ' (stale)' : ''} · totals {snap ? ago(snap.ageMs) : 'missing'} · readers {metricsAge != null ? ago(metricsAge) : 'missing'}
        </p>
      </header>

      <WaitingOnYou keyRequests={keyRequests} feedbackOpen={L?.totals.feedbackOpen ?? null} isSuperadmin={isSuperadmin} />

      <nav className="sticky top-0 z-10 -mx-4 sm:-mx-6 px-4 sm:px-6 py-2 bg-[var(--bg-warm,#f7f5f2)] border-b border-stone-200 flex gap-1 overflow-x-auto text-xs" aria-label="Sections">
        {NAV.map(([id, l]) => <a key={id} href={`#${id}`} className="shrink-0 px-2.5 py-1 rounded-full text-stone-700 hover:bg-stone-200/60">{l}</a>)}
      </nav>

      {/* ───────── At a glance ───────── */}
      <Section id="glance" title="At a glance">
        {!L || !live ? <Missing what="The daily breakdown snapshot" how="On Hetzner: node scripts/analytics/snapshot-library-dashboard.mjs (cron 05:55 UTC)." /> : (
          <Tiles tiles={[
            { l: 'Live books', v: fmtFull(live.books), n: snap ? `${fmtK(snap.data.invisible?.total_books ?? 0)} more hidden` : undefined },
            { l: 'Pages readers can open', v: fmtK(live.pages), n: all ? `${fmtK(all.pages)} across every book with pages` : undefined },
            { l: 'Readable in English', v: fmtFull(L.totals.readableLive), n: `${pct(L.totals.readableLive, live.books)} of live books` },
            { l: 'Transcribed', v: pct(live.ocr, live.pages), n: lastDay && monthAgo && lastDay.ocr != null && monthAgo.ocr != null ? `${fmtK(live.ocr)} live pages · ${signed(lastDay.ocr - monthAgo.ocr)} in 30 days (all books)` : `${fmtK(live.ocr)} live pages` },
            { l: 'Translated', v: pct(live.translated, live.pages), n: lastDay && monthAgo && lastDay.translated != null && monthAgo.translated != null ? (lastDay.translated < monthAgo.translated ? `${fmtK(live.translated)} live pages · ${fmtK(monthAgo.translated - lastDay.translated)} withheld in 30 days` : `${fmtK(live.translated)} live pages · ${signed(lastDay.translated - monthAgo.translated)} in 30 days (all books)`) : `${fmtK(live.translated)} live pages` },
            { l: 'First translations', v: fmtFull(home?.firstTranslationCount ?? snap?.data.canon.first_translations ?? 0), n: home?.firstTranslatedWorksProvisional ? `${fmtFull(home.firstTranslatedWorksProvisional)} provisional` : undefined },
            { l: 'Languages', v: String(home?.languageCount ?? '–'), n: home ? `${fmtFull(home.authorCount)} authors` : undefined },
            { l: 'Collections', v: fmtFull(L.totals.visibleCollections), n: home ? `${fmtK(home.illustrationCount)} illustrations · ${fmtK(home.artworkCount)} artworks` : undefined },
            S ? { l: `Visitors, ${std!.days} days`, v: fmtK(S.visitors), n: `likely human · about ${fmtFull(S.visitorsPerDayMedianLast14)} a day` }
              : R ? { l: 'Readers, 30 days', v: fmtK(R.mau), n: `about ${fmtFull(R.dau)} on a typical day` }
              : { l: 'Fingerprints, 30 days', v: metrics ? fmtK(metrics.engagement.mau) : '–', n: metrics ? 'browsers, crawler fleets included' : undefined },
            { l: 'Accounts', v: metrics ? fmtFull(metrics.users.total) : '–', n: metrics ? `${signed(metrics.users.new7)} in 7 days` : undefined, up: !!metrics && metrics.users.new7 > 0 },
            { l: latestSpendMonth ? `Spend, ${monthLabel(latestSpendMonth.month)}` : 'Spend', v: latestSpendMonth ? fmtUsd(monthTotal(latestSpendMonth)) : 'allow-listed', n: latestSpendMonth ? 'vendors, before people' : 'see /admin/spend' },
            { l: 'Open feedback', v: fmtFull(L.totals.feedbackOpen), n: metrics?.social ? `${metrics.social.feedbackUnread} unread` : undefined },
          ]} />
        )}
        <p className="text-xs text-stone-500 max-w-3xl leading-snug">Hidden books are imports waiting for processing or review, duplicates, and takedowns. They are not on the site. Everything below is about live books unless it says otherwise.</p>
      </Section>

      {/* ───────── The library ───────── */}
      {L && live && (
        <Section id="library" title="The library" intro="What readers can open today: live books only (visible, with page images)." link={{ href: '/admin/canon', label: 'Canon detail' }}>
          <Grid2>
            <div className="md:col-span-full min-w-0">
              <Panel title="How far each language has come" note={<>Bar length is pages. {L.noLanguage ? `${fmtFull(L.noLanguage)} live books carry no language. ` : ''}Tibetan is transcribed but its translations are withheld until the OCR is verified.</>}>
                <Legend names={['Translated pages', 'Transcribed, not yet translated', 'No text yet']} colors={[RAMP[4], RAMP[2], RAMP[0]]} />
                <HBars sub colors={[RAMP[4], RAMP[2], RAMP[0]]} labelWidth={170}
                  rows={L.byLanguage.map(r => ({ label: r.name, sub: `${fmtFull(r.books)} books`, values: [r.translated, Math.max(0, r.ocr - r.translated), Math.max(0, r.pages - r.ocr)], title: `${r.name}: ${fmtFull(r.pages)} pages · ${pct(r.translated, r.pages)} translated · ${pct(r.ocr, r.pages)} transcribed` }))} />
              </Panel>
            </div>
            <Panel title="The translation ladder" note={<>Every book sits on one rung (#3402). Readable in English = the last two rungs plus English originals at transcribed or above: {fmtFull(L.totals.readableLive)} live, {fmtFull(L.totals.readableAll)} across every book. {L.ladder.all.unstamped ? `${fmtFull(L.ladder.all.unstamped)} books have no rung stamped yet.` : ''}</>}>
              <div className="grid gap-3">
                <LadderBar title="Live books" l={L.ladder.live} rungs={L.ladder.rungs} />
                <LadderBar title="Every book with pages" l={L.ladder.all} rungs={L.ladder.rungs} />
                <Legend names={L.ladder.rungs.map(r => RUNG_NAME[r])} colors={RAMP} />
              </div>
            </Panel>
            <Panel title="Books by century" note={`By the numeric publication year. ${fmtFull(L.yearMissing)} live books have no year (most of the Chinese canon and many manuscripts) and are not on this chart.`}>
              <Bars labels={L.byCentury.map(c => c.label)} series={[{ name: 'Books', data: L.byCentury.map(c => c.books) }]} height={220} ariaLabel="Live books by century" />
            </Panel>
            {L.completion && <Completion L={L} />}
            <Panel title="Where the scans come from" note={`Books with a named contributing library. ${fmtFull(L.noLibrary)} live books do not name one yet; /libraries is where institutions are credited.`}>
              <HBars rows={L.libraries.map(r => ({ label: r.name, values: [r.books] }))} labelWidth={200} />
            </Panel>
            <Panel title="Largest collections" note="Texts = every visible member; Readable = the subset the collection grid shows (translated or English).">
              <div className="overflow-x-auto"><table className="text-sm min-w-full">
                <thead><tr className="text-[11px] uppercase tracking-wider text-stone-500"><th className="text-left py-1 pr-2 font-medium">Collection</th><th className="text-right py-1 px-2 font-medium">Texts</th><th className="text-right py-1 px-2 font-medium">Readable</th><th className="text-right py-1 pl-2 font-medium">Artworks</th></tr></thead>
                <tbody>{L.collections.map(c => (
                  <tr key={c.slug} className="border-t border-stone-100"><td className="py-1 pr-2"><Link href={`/collections/${c.slug}`} className="hover:underline">{c.name}</Link></td><td className="text-right py-1 px-2 tabular-nums">{fmtFull(c.texts)}</td><td className="text-right py-1 px-2 tabular-nums">{fmtFull(c.readable)}</td><td className="text-right py-1 pl-2 tabular-nums">{c.art ? fmtFull(c.art) : '–'}</td></tr>
                ))}</tbody>
              </table></div>
            </Panel>
            <div className="md:col-span-full min-w-0">
              <Panel title="Books added to the live library, by month" note="By the month each record was created. Most of the June 2026 imports still wait for OCR (see “What’s left”).">
                <Bars labels={L.addedByMonth.map(m => monthLabel(m.month))} series={[{ name: 'Books', data: L.addedByMonth.map(m => m.books) }]} height={200} w={1100} ariaLabel="Live books by month of creation" />
              </Panel>
            </div>
          </Grid2>
        </Section>
      )}

      {/* ───────── Pipeline ───────── */}
      <Section id="pipeline" title="How the library has grown" intro="Imported (we hold the record), transcribed (we have the text) and translated, day by day since 19 February 2026, across every book with pages. Archived over time is not snapshotted; see /admin/r2-coverage for today's figure." link={{ href: '/admin/pipeline', label: 'Pipeline control' }}>
        {days.length < 2 ? <Missing what="The pipeline day series" how="It is part of the daily breakdown snapshot." /> : (
          <Grid2>
            <div className="md:col-span-full min-w-0">
              <Panel title="Pages at each stage" note="The pipeline's own counters, summed across books, last reading of each day. Drops are explained on the pipeline page: the 31 Mar warehouse migration, the 13 May BPH duplicate hide, the 8 Aug blank-leaf recount, and the September withheld translations.">
                <PipelineCumulative labels={days.map(d => dayLabel(d.day))} series={[
                  { name: 'Imported', data: days.map(d => d.total), color: SERIES[0] }, { name: 'Transcribed', data: days.map(d => d.ocr), color: SERIES[2] }, { name: 'Translated', data: days.map(d => d.translated), color: SERIES[1] },
                ]} />
              </Panel>
            </div>
            <Panel title="Pages added per day" note="7-day average of each day's change. Below zero means pages left the count (duplicates hidden, translations withheld), not that work was undone.">
              <Legend names={['Imported', 'Transcribed', 'Translated']} colors={[SERIES[0], SERIES[2], SERIES[1]]} />
              <LineChart labels={days.map(d => dayLabel(d.day))} series={(['total', 'ocr', 'translated'] as const).map((k, i) => ({ name: ['Imported', 'Transcribed', 'Translated'][i], color: [SERIES[0], SERIES[2], SERIES[1]][i], data: rate(days.map(d => d[k])) }))} ariaLabel="Pages per day by stage" />
            </Panel>
            <Panel title="Books by pipeline stage" note="The status each book carries. “Archive complete” is images saved, waiting for OCR under the spending dial; “needs attention” is a failed stage waiting for a person or a retry.">
              <Legend names={(L?.pipeline.funnel ?? []).map(f => f.replace(/_/g, ' '))} colors={SERIES} />
              <LineChart labels={days.map(d => dayLabel(d.day))} series={(L?.pipeline.funnel ?? []).map((f, i) => ({ name: f.replace(/_/g, ' '), color: SERIES[i % 8], data: days.map(d => d.funnel?.[f] ?? null) }))} ariaLabel="Books by pipeline status over time" />
            </Panel>
          </Grid2>
        )}
      </Section>

      {/* ───────── What's left ───────── */}
      {L && <Backlog L={L} />}

      {/* ───────── Spend ───────── */}
      {spend && latestSpendMonth && (
        <Section id="spend" title="Spend" intro={<>Vendors only, before people. <b className="text-stone-900">{fmtUsd(monthTotal(latestSpendMonth))}</b> in {monthLabel(latestSpendMonth.month)}; {fmtUsd(spend.monthly.months.filter(m => m.month >= '2026-01').reduce((a, m) => a + monthTotal(m), 0))} so far in 2026. Estimated or exported months are marked in the tooltip.</>} link={{ href: '/admin/spend', label: 'Full spend report' }}>
          <Grid2>
            <div className="md:col-span-full min-w-0">
              <Panel title="Monthly cost by vendor" note={`Report generated ${new Date(spend.generated).toISOString().slice(0, 10)}. Not counted: ${spend.monthly.excluded.length} items (v0 seats, GitHub, the other projects sharing the Supabase and Atlas organisations).`}>
                <Legend names={spend.monthly.vendors} />
                <Bars labels={spend.monthly.months.map(m => monthLabel(m.month))} series={spend.monthly.vendors.map(v => ({ name: v, data: spend!.monthly.months.map(m => m.vendors[v]?.v ?? 0) }))} unit="usd" w={1100} ariaLabel="Monthly spend by vendor" />
              </Panel>
            </div>
            {spend.output && (
              <Panel title="Pages produced per month" note="Pages whose OCR or translation was written that month, from the pages themselves.">
                <Legend names={['Transcribed (OCR)', 'Translated']} colors={[SERIES[2], SERIES[3]]} />
                <Bars labels={spend.output.months.filter(m => m.month >= '2025-12').map(m => monthLabel(m.month))} series={[{ name: 'Transcribed', color: SERIES[2], data: spend.output.months.filter(m => m.month >= '2025-12').map(m => m.ocr_pages) }, { name: 'Translated', color: SERIES[3], data: spend.output.months.filter(m => m.month >= '2025-12').map(m => m.translated_pages) }]} ariaLabel="Pages transcribed and translated per month" />
              </Panel>
            )}
            {L && L.gemini.length > 0 && (
              <Panel title="Model spend per day, by job" note="Metered at the call (gemini_usage_daily), last 90 days, list price before batch discounts and tax. Goes quiet when the pipeline is paused.">
                <Legend names={['OCR', 'Translation', 'Index, summaries, chapters', 'Other']} colors={[SERIES[0], SERIES[1], SERIES[6], SERIES[4]]} />
                <Bars labels={L.gemini.map(d => dayLabel(d.day))} series={[{ name: 'OCR', color: SERIES[0], data: L.gemini.map(d => d.ocr) }, { name: 'Translation', color: SERIES[1], data: L.gemini.map(d => d.translation) }, { name: 'Index, summaries, chapters', color: SERIES[6], data: L.gemini.map(d => d.enrich) }, { name: 'Other', color: SERIES[4], data: L.gemini.map(d => d.other) }]} unit="usd2" ariaLabel="Model spend per day by job" />
              </Panel>
            )}
          </Grid2>
        </Section>
      )}

      {/* ───────── Readers ───────── */}
      {metrics && (
        <Section id="readers" title="Readers" intro={<>{S
          ? <><b className="text-stone-900">{fmtFull(S.visitorsPerDayMedianLast14)}</b> visitors a day (median of the last 14 days) and <b className="text-stone-900">{fmtK(S.visits)}</b> visits from {stdSpan}, in the standard web definitions, counted without cookies and after the likely-human filter (under Definitions). Books were opened for reading {fmtK(S.counter.uniqueTitleRequests)} times (Unique Title Requests, counted following COUNTER 5.1 definitions), across {fmtFull(std!.booksRequested)} books.</>
          : R
          ? <>About <b className="text-stone-900">{fmtFull(R.dau)}</b> people read something on a typical day, and about <b className="text-stone-900">{fmtK(R.mau)}</b> in the last 30 days. These count browsers that behave like readers; the rule and its error are under Definitions. Counting every browser instead gives {fmtK(R.mauAll)}, most of them crawler fleets.</>
          : <><b className="text-stone-900">{fmtK(metrics.engagement.mau)}</b> browser fingerprints loaded a page in the last 30 days. Most are crawler fleets, not people; the likely-human count appears with the next daily snapshot.</>
        } The median session with more than one page lasts <b className="text-stone-900">{Math.floor(metrics.engagement.dwellMedianSec / 60)}m {String(metrics.engagement.dwellMedianSec % 60).padStart(2, '0')}s</b>.</>} link={{ href: '/admin/traffic', label: 'Traffic by day, any range' }}>
          <Tiles tiles={[
            ...(S && R ? [
              { l: 'Visitors a day', v: fmtFull(S.visitorsPerDayMedianLast14), n: `likely human · median of the last 14 days · ${fmtFull(std!.tiers.strict.visitorsPerDayMedianLast14)} by the strict rule` },
              { l: `Visitors, ${std!.days} days`, v: fmtK(S.visitors), n: `one per browser per day, summed · ${fmtK(R.mauAll)} fingerprints before the filter` },
              { l: `Visits, ${std!.days} days`, v: fmtK(S.visits), n: `${S.bounceRate}% bounce · ${S.engagementRate}% engaged · ${S.viewsPerVisit} pageviews a visit` },
              { l: `Pageviews, ${std!.days} days`, v: fmtK(S.pageviews), n: `likely human · ${fmtK(readerPv7)} in the last 7 days, ${signed(readerPv7 - readerPvPrev7)} on the week before`, up: readerPv7 > readerPvPrev7 },
              { l: `Unique Title Requests, ${std!.days} days`, v: fmtK(S.counter.uniqueTitleRequests), n: `COUNTER 5.1 · ${fmtK(S.counter.totalItemRequests)} Total Item Requests · ${fmtFull(std!.booksRequested)} books` },
            ] : R ? [
              { l: 'Readers a day', v: fmtFull(R.dau), n: `median of the last ${R.dauDays} days · ${fmtFull(R.dauStrict)} by the strict rule` },
              { l: 'Readers, 30 days', v: fmtK(R.mau), n: `${fmtK(R.mauStrict)} by the strict rule` },
              { l: 'All fingerprints, 30 days', v: fmtK(R.mauAll), n: `fleets included · ${pct(R.mau, R.mauAll)} are likely readers` },
              { l: 'Page views by readers, 7 days', v: fmtK(readerPv7), n: `${signed(readerPv7 - readerPvPrev7)} on the week before`, up: readerPv7 > readerPvPrev7 },
            ] : [
              { l: 'Fingerprints, 30 days', v: fmtK(metrics.conversion.uniqVisitors), n: 'every browser, fleets included' },
              { l: 'Fingerprints a day', v: fmtFull(metrics.engagement.avgDau), n: '14-day mean, fleets included' },
              { l: 'Page views, 7 days', v: fmtK(metrics.deltas.pageviews7.now), n: `fleets included · ${signed(metrics.deltas.pageviews7.now - metrics.deltas.pageviews7.prev)} on the week before` },
            ]),
            { l: 'New accounts, 30 days', v: fmtFull(metrics.users.new30), n: `${metrics.users.new7} in the last 7 days${R && metrics.conversion.newSignups != null ? ` · ${pct(metrics.conversion.newSignups, R.mau)} of readers` : ''}` },
            { l: 'Signed up by email link', v: fmtFull(metrics.users.verified), n: `${pct(metrics.users.verified, metrics.users.total)} of ${fmtFull(metrics.users.total)} · the rest used Google sign-in` },
            { l: 'Downloads, 30 days', v: fmtFull(metrics.missionActions.download), n: `${metrics.missionActions.share} shares · ${metrics.missionActions.cite} citations${metrics.social.likes != null ? ` · ${fmtFull(metrics.social.likes)} likes` : ''}` },
          ]} />
          <Grid2>
            {metrics.geo?.countries?.length ? <ReadersMap countries={metrics.geo.countries} history={history} /> : null}
            {readerDays.length > 1 ? (
              <Panel title="Readers per day" note="Browser fingerprints (IP and browser) per full day. Likely human: came from another site, read 3 or more pages, or used a phone. Strict drops the 3-pages test, which a crawler that reads several pages can pass, so the true figure sits between the two lines. Crawler fleets are not drawn: on their days they outnumber readers by up to 20 to 1.">
                <Legend names={['Likely human', 'Strict (referred or on a phone)']} colors={[SERIES[0], SERIES[2]]} />
                <LineChart labels={readerDays.map(d => dayLabel(d.date))} series={[{ name: 'Likely human', color: SERIES[0], data: readerDays.map(d => d.likely) }, { name: 'Strict', color: SERIES[2], data: readerDays.map(d => d.strict) }]} ariaLabel="Likely-human readers per day" />
              </Panel>
            ) : history.length > 1 && (
              <Panel title="Browser fingerprints, monthly and daily" note="Every fingerprint (IP and browser) that loaded a page, crawler fleets included: the spikes are fleets arriving and leaving, not readers. The readers-per-day chart replaces this one with the next daily snapshot.">
                <Legend names={['30-day unique', '14-day mean per day']} colors={[SERIES[0], SERIES[2]]} />
                <LineChart labels={history.map(h => dayLabel(h.date))} series={[{ name: '30-day unique', color: SERIES[0], data: history.map(h => h.mau) }, { name: '14-day mean per day', color: SERIES[2], data: history.map(h => h.avgDau) }]} ariaLabel="Browser fingerprints over time" />
              </Panel>
            )}
            {history.length > 1 && (
              <Panel title="Accounts" note={`${fmtFull(metrics.users.everLoggedIn)} accounts have signed in at least once; the second line is accounts created by clicking an emailed sign-in link. The gap is Google sign-in, not people who failed to confirm: an account only exists once its link is clicked.`}>
                <Legend names={['Accounts', 'By email link']} colors={[SERIES[0], SERIES[6]]} />
                <LineChart labels={history.map(h => dayLabel(h.date))} series={[{ name: 'Accounts', color: SERIES[0], data: history.map(h => h.signupsTotal) }, { name: 'By email link', color: SERIES[6], data: history.map(h => h.verified) }]} ariaLabel="Accounts and verified accounts over time" />
              </Panel>
            )}
            {R && readerDays.length > 1 ? (
              <Panel title="Page views by readers, per day" note={`Page views from likely-human fingerprints, last 30 days. Every recorded page view in the same period: ${fmtK(R.pageviewsAll30)}, of which ${pct(R.pageviews30, R.pageviewsAll30)} came from likely readers.`}>
                <LineChart labels={readerDays.slice(-30).map(d => dayLabel(d.date))} series={[{ name: 'Page views by readers', data: readerDays.slice(-30).map(d => d.likelyPageviews), fill: true }]} height={200} ariaLabel="Page views by likely-human readers per day" />
              </Panel>
            ) : (
              <Panel title="Page views per day, last 30 days" note="Every recorded page view. Known bots and flagged proxy pools are excluded; crawler fleets that pass as browsers are not, and they cause the spikes.">
                <LineChart labels={metrics.traffic.dailyPageviews.slice(0, -1).map(d => dayLabel(d.date))} series={[{ name: 'Page views', data: metrics.traffic.dailyPageviews.slice(0, -1).map(d => d.hits), fill: true }]} height={200} ariaLabel="Page views per day" />
              </Panel>
            )}
            <Panel title="Sign-ups per day, last 90 days">
              <Bars labels={metrics.series.signupsByDay.slice(0, -1).map(d => dayLabel(d.date))} series={[{ name: 'New accounts', data: metrics.series.signupsByDay.slice(0, -1).map(d => d.n) }]} height={200} ariaLabel="New accounts per day" />
            </Panel>
            <Panel title="What people search for" note={`${fmtFull(metrics.search.human)} searches in 30 days, ${fmtFull(metrics.search.zeroResult)} with no result.${metrics.search.ownTools != null ? ` Known bots are left out, and so are ${fmtFull(metrics.search.ownTools)} searches by our own uptime probe and scripts.` : ' Until the next daily snapshot this still counts our own uptime probe, which replays ten fixed queries about 5,000 times each.'} Zero-result queries are mostly truncated typeahead; the named works are acquisition leads.`}>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-sm min-w-0">
                {[['Top queries', metrics.search.topQueries.slice(0, 10)], ['Found nothing', metrics.search.zeroQueries.slice(0, 10)]].map(([t, rows]) => (
                  <table key={t as string} className="min-w-0 w-full table-fixed"><thead><tr className="text-[11px] uppercase tracking-wider text-stone-500"><th className="text-left py-1 font-medium">{t as string}</th><th className="text-right py-1 font-medium">n</th></tr></thead>
                    <tbody>{(rows as { query: string; count: number }[]).map(q => <tr key={q.query} className="border-t border-stone-100"><td className="py-0.5 pr-2"><span className="block truncate">{q.query}</span></td><td className="py-0.5 text-right tabular-nums w-10">{q.count}</td></tr>)}</tbody></table>
                ))}
              </div>
            </Panel>
            {metrics.readingMembers && (
              <Panel title="How deeply members read" note={`Signed-in members only. ${Math.round(100 * metrics.readingMembers.top10PctPageShare)}% of member page reads come from the top 10% of readers.${metrics.readingMembers.fastPages != null && metrics.readingMembers.totalPages ? ` Signing in keeps crawlers out but not bulk fetching: ${fmtFull(metrics.readingMembers.fastSessions ?? 0)} of ${fmtFull(metrics.readingMembers.pacedSessions ?? 0)} timed sessions moved faster than ${metrics.readingMembers.machinePacePpm ?? 20} pages a minute and carry ${pct(metrics.readingMembers.fastPages, metrics.readingMembers.totalPages)} of pages read, so the per-session figures hold and the totals run high.` : ''}`}>
                <div className="grid gap-3 text-sm" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))' }}>
                  {[['Readers, 30 days', fmtFull(metrics.readingMembers.users)], ['Reading sessions', fmtFull(metrics.readingMembers.sessions)], ['Books opened', fmtFull(metrics.readingMembers.books)], ['Median pages per session', String(metrics.readingMembers.median)], ['90th percentile', `${metrics.readingMembers.p90} pages`], ['Read 10+ pages', `${fmtFull(metrics.readingMembers.deep + metrics.readingMembers.veryDeep)} sessions`], ['Came back another day', fmtFull(metrics.readingMembers.multiDayUsers)], ['Read more than one book', fmtFull(metrics.readingMembers.multiBookUsers)]].map(([k, v]) => (
                    <div key={k} className="grid gap-0.5"><span className="text-xs text-stone-500">{k}</span><span className="text-lg font-semibold text-stone-900">{v}</span></div>
                  ))}
                </div>
              </Panel>
            )}
            {(metrics.traffic.topBooks?.length || metrics.traffic.topCollections?.length) ? (
              <Panel title="Most read, last 30 days" note="Page views with known bots excluded. Crawler fleets that pass as browsers are still counted here, so read the order, not the totals. A book counts however it was reached (provider prefixes and partner embeds fold into one).">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-sm min-w-0">
                  <table className="min-w-0 w-full table-fixed"><thead><tr className="text-[11px] uppercase tracking-wider text-stone-500"><th className="text-left py-1 font-medium">Books</th><th className="text-right py-1 font-medium w-14">views</th></tr></thead>
                    <tbody>{(metrics.traffic.topBooks ?? []).slice(0, 10).map(b => <tr key={b.key} className="border-t border-stone-100"><td className="py-0.5 pr-2"><Link href={`/book/${b.key}`} className="block truncate hover:underline" title={b.author ? `${b.title} · ${b.author}` : b.title}>{b.title}</Link></td><td className="py-0.5 text-right tabular-nums">{fmtFull(b.hits)}</td></tr>)}</tbody></table>
                  <table className="min-w-0 w-full table-fixed"><thead><tr className="text-[11px] uppercase tracking-wider text-stone-500"><th className="text-left py-1 font-medium">Collections</th><th className="text-right py-1 font-medium w-14">views</th></tr></thead>
                    <tbody>{(metrics.traffic.topCollections ?? []).slice(0, 10).map(c => <tr key={c.slug} className="border-t border-stone-100"><td className="py-0.5 pr-2"><Link href={`/collections/${c.slug}`} className="block truncate hover:underline">{c.slug}</Link></td><td className="py-0.5 text-right tabular-nums">{fmtFull(c.hits)}</td></tr>)}</tbody></table>
                </div>
              </Panel>
            ) : null}
            {metrics.traffic.fromAssistants ? (
              <Panel title="Where readers come from, last 30 days" note={`A source is the link's utm tag when it has one, otherwise the referring site. Tags are stored only from ${dayLabel(metrics.traffic.fromAssistants.utmSince)}, so earlier days undercount ChatGPT and the newsletter. A visitor is an address plus a browser, counted once in the 30 days, not an account.${assistantLastFullDay ? ` On ${dayLabel(assistantLastFullDay.date)}, the last full day, ${fmtFull(assistantLastFullDay.visitors)} readers arrived from an assistant.` : ''}`}>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-sm min-w-0">
                  <table className="min-w-0 w-full table-fixed"><thead><tr className="text-[11px] uppercase tracking-wider text-stone-500"><th className="text-left py-1 font-medium">Source</th><th className="text-right py-1 font-medium w-20">visitors</th></tr></thead>
                    <tbody>{(metrics.traffic.topReferrers ?? []).filter(r => r.referrer !== 'direct').slice(0, 10).map(r => <tr key={r.referrer} className="border-t border-stone-100"><td className="py-0.5 pr-2"><span className="block truncate">{r.referrer}</span></td><td className="py-0.5 text-right tabular-nums">{fmtFull(r.visitors ?? 0)}</td></tr>)}</tbody></table>
                  <table className="min-w-0 w-full table-fixed"><thead><tr className="text-[11px] uppercase tracking-wider text-stone-500"><th className="text-left py-1 font-medium">From assistants: {fmtFull(metrics.traffic.fromAssistants.visitors)}</th><th className="text-right py-1 font-medium w-20">visitors</th></tr></thead>
                    <tbody>{metrics.traffic.fromAssistants.bySource.slice(0, 10).map(r => <tr key={r.source} className="border-t border-stone-100"><td className="py-0.5 pr-2"><span className="block truncate">{r.source}</span></td><td className="py-0.5 text-right tabular-nums">{fmtFull(r.visitors)}</td></tr>)}</tbody></table>
                </div>
              </Panel>
            ) : null}
            {metrics.ai?.length ? (
              <Panel title="AI features readers use, last 30 days" note={`The librarian, search expansion, voice and outside agents over MCP.${spend ? ' Cost is the model bill for each feature.' : ''}`}>
                <table className="min-w-0 w-full text-sm"><thead><tr className="text-[11px] uppercase tracking-wider text-stone-500"><th className="text-left py-1 font-medium">Feature</th><th className="text-right py-1 font-medium">calls</th><th className="text-right py-1 font-medium">avg time</th>{spend && <th className="text-right py-1 font-medium">cost</th>}</tr></thead>
                  <tbody>{metrics.ai.map(a => <tr key={a.feature} className="border-t border-stone-100"><td className="py-0.5 pr-2 font-mono text-xs">{a.feature}</td><td className="py-0.5 text-right tabular-nums">{fmtFull(a.calls)}</td><td className="py-0.5 text-right tabular-nums">{(a.avgMs / 1000).toFixed(1)} s</td>{spend && <td className="py-0.5 text-right tabular-nums">${a.cost.toFixed(2)}</td>}</tr>)}</tbody></table>
              </Panel>
            ) : null}
          </Grid2>
        </Section>
      )}

      {/* ───────── Storage & pipeline status ───────── */}
      {L && (
        <Section id="storage" title="Storage and pipeline status" link={{ href: '/admin/r2-coverage', label: 'R2 coverage' }}>
          {(() => { const s = history.at(-1)?.storage; return s ? (
            <Tiles tiles={[
              { l: 'Images on R2', v: `${(s.r2_bytes / 1e12).toFixed(1)} TB`, n: `${fmtK(s.r2_objects)} objects` },
              { l: 'Text held', v: `${(s.text_bytes_est / 1e9).toFixed(0)} GB`, n: `OCR and translation, ${fmtK(s.pages_total)} page records` },
              { l: 'Held books', v: fmtFull(L.totals.held), n: L.totals.notAcquired != null ? `kept out of every lane on purpose; ${fmtK(L.totals.notAcquired)} catalogue records not yet acquired are not counted` : 'kept out of every lane on purpose' },
              { l: 'Enriched', v: snap ? fmtFull(snap.data.enrichment.with_summary) : '–', n: snap ? `summaries · ${fmtFull(snap.data.enrichment.with_index)} indexes · ${fmtFull(snap.data.enrichment.with_images)} with images` : undefined },
            ]} />
          ) : null; })()}
          <Grid2>
            <Panel title="Live books by pipeline status" note="The status label a book carries today. It records what last ran, not what the book still needs: thousands of “complete” books still wait for OCR (see “What’s left”).">
              <HBars rows={L.statusLive.slice(0, 10).map(r => ({ label: r.status.replace(/_/g, ' '), values: [r.n] }))} labelWidth={170} />
            </Panel>
          </Grid2>
        </Section>
      )}

      {/* ───────── Definitions ───────── */}
      <Section id="defs" title="What each number means, and where it comes from">
        <div className="rounded border border-stone-200 bg-white p-4">
          <dl className="grid gap-x-5 gap-y-2 text-sm text-stone-700" style={{ gridTemplateColumns: 'minmax(130px, 190px) 1fr' }}>
            {([
              ['Live book', <><code className="font-mono text-xs bg-stone-100 px-1 rounded break-all">visible: true</code> and at least one page image: the public filter every site surface uses. Artworks are counted separately.</>],
              ['Readable in English', <>The translation ladder’s <code className="font-mono text-xs bg-stone-100 px-1 rounded break-all">readable</code> and <code className="font-mono text-xs bg-stone-100 px-1 rounded break-all">complete</code> rungs (90%+ of translatable pages translated, text itself 90%+ transcribed) plus English originals at transcribed or above. One definition for the board, the card and the spend page (#3402); the homepage’s older rule counts preview-only books and is being retired.</>],
              ['Transcribed, translated', <>Sums of the per-book counters <code className="font-mono text-xs bg-stone-100 px-1 rounded break-all">pages_ocr</code> and <code className="font-mono text-xs bg-stone-100 px-1 rounded break-all">pages_translated</code>. A blank leaf never counts as translated (#3747).</>],
              ['Next step', <>The draft rule from #5469, recomputed read-only every night: what each book needs next given its counters, regardless of the status label it carries.</>],
              ['Spend', <>The private spend report the ops repo pushes (vendor invoices, Google Cloud billing export, Atlas CLI). Shown only to the spend allow-list; people and hours never appear here.</>],
              ['Readers', <>The daily metrics snapshot (05:45 UTC) over first-party page-view logs. A reader is a browser fingerprint (IP plus browser) that behaves like a person: it came from another site, read 3 or more pages, or used a phone. Crawler fleets run JavaScript and wear ordinary browser names, so the page-view log cannot tell them from people by name; they are desktop, arrive with no referrer and read one or two pages. Tested on 12 November 2026: the rule keeps 90% of the days of 1,538 browsers known to be people (they loaded a signed-in page) and passed about 3% of the 6 November fleet. It misses a person who opens one or two pages from a bookmark on a desktop, and a person on two devices is two readers. Signed-in readers are counted exactly under “How deeply members read”.</>],
              ['Standard names', <>Since #820 the reader numbers use the standard definitions, computed from the same first-party logs with no cookie. A <i>visitor</i> is one browser (IP plus browser) on one UTC day, as Plausible counts without cookies, so a month’s visitors are the sum of its days and a person who comes back on three days is three visitors. A <i>visit</i> ends after 30 minutes without a page view (GA4’s session); a <i>bounce</i> is a one-page visit (Plausible); an <i>engaged</i> visit lasts more than 10 seconds, has two or more page views, or has a key event such as a download (GA4). We have no focus timer, so a one-page visit is never engaged and the rate leans low. <i>Total Item Requests</i> and <i>Unique Title Requests</i> count book use following COUNTER 5.1 definitions: reading a page of a book, its whole-text view or an edition, or downloading it, is a Request; that or any page describing the book (front page, guide, overview, search inside it) is an Investigation; a second click on the same URL within 30 seconds counts once, and Unique counts each book once per browser per clock hour (COUNTER’s session when there is no session id). All of these are taken after the likely-human filter. Full rules, sources and deviations: <code className="font-mono text-xs bg-stone-100 px-1 rounded break-all">.claude/docs/metric-definitions.md</code>. Counted following COUNTER 5.1 definitions; not COUNTER-audited.</>],
              ['Strict rule', <>Referred or on a phone only. The “3 or more pages” test is the one a crawler can pass, so strict is the floor and likely human the ceiling.</>],
              ['Freshness', <>Breakdowns and the pipeline series: daily at 05:55 UTC on Hetzner (<code className="font-mono text-xs bg-stone-100 px-1 rounded break-all">scripts/analytics/snapshot-library-dashboard.mjs</code>). Totals and enrichment: hourly (<code className="font-mono text-xs bg-stone-100 px-1 rounded break-all">/api/cron/dashboard-snapshot</code>). Nothing on this page is computed when you load it.</>],
            ] as [string, ReactNode][]).map(([k, v]) => <div key={k} className="contents"><dt className="font-medium text-stone-900">{k}</dt><dd className="min-w-0 max-w-3xl">{v}</dd></div>)}
          </dl>
        </div>
      </Section>
    </main>
  );
}

/** What the totals hide: how complete each live book is, and the same by century and by every language. */
/**
 * What is waiting on a person, above the statistics. Decisions holds the
 * tier:hold PRs, the ops rows and the API key requests (#6258); its count needs
 * GitHub, so it is a link here, not a number.
 */
function WaitingOnYou({ keyRequests, feedbackOpen, isSuperadmin }: {
  keyRequests: number | null; feedbackOpen: number | null; isSuperadmin: boolean;
}) {
  const items: { href: string; label: string; n?: number | null }[] = [
    ...(isSuperadmin ? [{ href: '/platform/admin/decisions', label: 'Decisions' }] : []),
    { href: '/admin/api-keys', label: 'API key requests', n: keyRequests },
    { href: '/admin/introductions', label: 'Introductions' },
    { href: '/feedback', label: 'Open feedback', n: feedbackOpen },
  ];
  return (
    <section aria-label="Waiting on you" className="flex flex-wrap items-baseline gap-x-5 gap-y-2 text-sm">
      <span className="text-[11px] uppercase tracking-wider text-stone-500 font-mono">Waiting on you</span>
      {items.map((i) => (
        <Link key={i.href} href={i.href} className="text-stone-800 underline decoration-stone-300 underline-offset-4 hover:decoration-stone-600">
          {i.label}{i.n != null ? <b className={i.n > 0 ? 'text-stone-900' : 'text-stone-500 font-normal'}> {fmtFull(i.n)}</b> : null}
        </Link>
      ))}
    </section>
  );
}

function Completion({ L }: { L: LibraryDashboard }) {
  const C = L.completion!;
  const binLabel = (i: number) => (i === 0 ? '0–5' : i === C.bins - 1 ? '95–100' : `${(100 * i) / C.bins}`);
  const share = (arr: number[], from: number, to: number) => arr.slice(from, to).reduce((a, b) => a + b, 0);
  const trNone = share(C.translated, 0, 1), trFull = share(C.translated, C.bins - 1, C.bins), trMid = C.books - trNone - trFull;
  const ocrNone = share(C.ocr, 0, 1), ocrFull = share(C.ocr, C.bins - 1, C.bins);
  const cents = L.byCentury.filter(c => c.books > 0 && c.meanOcrPct != null);
  const langs = (L.languagesAll ?? []).filter(l => l.name !== '(none)');
  const top = langs.slice(0, 25);
  const th = 'py-1 px-2 font-medium whitespace-nowrap';
  return (
    <>
      <div className="md:col-span-full min-w-0">
        <Panel title="How complete each live book is" note={<>Each bar is a 5% band of a book’s pages. Translated: <b className="text-stone-900">{fmtFull(trNone)}</b> books have under 5% of their pages translated, <b className="text-stone-900">{fmtFull(trMid)}</b> are somewhere in between, and <b className="text-stone-900">{fmtFull(trFull)}</b> are at 95% or more. Transcribed: {fmtFull(ocrNone)} under 5%, {fmtFull(ocrFull)} at 95% or more. A book counts as readable only in the last two bands, which is why page totals run far ahead of book counts.</>}>
          <div className="grid gap-4" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 440px), 1fr))' }}>
            <div className="min-w-0 grid gap-1">
              <div className="text-xs text-stone-600">Share of pages transcribed, per book ({fmtFull(C.books)} live books)</div>
              <Bars labels={C.ocr.map((_, i) => binLabel(i))} series={[{ name: 'Books', data: C.ocr, color: SERIES[2] }]} height={220} ariaLabel="Histogram of per-book share of pages transcribed" />
            </div>
            <div className="min-w-0 grid gap-1">
              <div className="text-xs text-stone-600">Share of translatable pages translated, per book</div>
              <Bars labels={C.translated.map((_, i) => binLabel(i))} series={[{ name: 'Books', data: C.translated, color: SERIES[1] }]} height={220} ariaLabel="Histogram of per-book share of pages translated" />
            </div>
          </div>
        </Panel>
      </div>
      <div className="md:col-span-full min-w-0">
        <Panel title="Mean completion by century" note="Average per-book share of pages transcribed and translated, live books with a numeric year. Hover a century for the readable count.">
          <Legend names={['Mean % transcribed', 'Mean % translated', 'Readable books, % of century']} colors={[SERIES[2], SERIES[1], SERIES[0]]} />
          <Bars grouped unit="pct" w={1100} height={240} labels={cents.map(c => c.label)} series={[
            { name: 'Mean % transcribed', color: SERIES[2], data: cents.map(c => c.meanOcrPct ?? 0) },
            { name: 'Mean % translated', color: SERIES[1], data: cents.map(c => c.meanTrPct ?? 0) },
            { name: 'Readable books, %', color: SERIES[0], data: cents.map(c => (c.books ? (100 * (c.readable ?? 0)) / c.books : 0)) },
          ]} ariaLabel="Mean completion by century" />
        </Panel>
      </div>
      <div className="md:col-span-full min-w-0">
        <Panel title="Mean completion by language" note={`Top 25 languages by live books; the full table below has all ${fmtFull(langs.length)}. The number at the end of each bar is the mean share of pages translated per book; the grey text is readable books out of live books in that language.`}>
          <HBars labelWidth={210} sub suffix="%" colors={[SERIES[1]]} rows={top.map(l => ({ label: l.name, sub: `${fmtFull(l.readable)} of ${fmtFull(l.books)} readable`, values: [l.meanTrPct], title: `${l.name}: mean ${l.meanTrPct}% translated, ${l.meanOcrPct}% transcribed per book; ${fmtFull(l.readable)} of ${fmtFull(l.books)} books readable` }))} />
          <details className="text-sm">
            <summary className="cursor-pointer text-stone-700">Every language ({fmtFull(langs.length)})</summary>
            <div className="overflow-x-auto mt-2"><table className="text-xs min-w-[760px] w-full">
              <thead><tr className="text-[11px] uppercase tracking-wider text-stone-500 text-right"><th className={`${th} text-left`}>Language</th><th className={th}>Books</th><th className={th}>Pages</th><th className={th}>Pages transcribed</th><th className={th}>Pages translated</th><th className={th}>Mean book transcribed</th><th className={th}>Mean book translated</th><th className={th}>Readable</th><th className={th}>Readable share</th><th className={th}>English originals</th></tr></thead>
              <tbody>{langs.map(l => (
                <tr key={l.name} className="border-t border-stone-100 text-right tabular-nums"><td className="py-0.5 px-2 text-left">{l.name}</td><td className="py-0.5 px-2">{fmtFull(l.books)}</td><td className="py-0.5 px-2">{fmtFull(l.pages)}</td><td className="py-0.5 px-2">{pct(l.ocr, l.pages)}</td><td className="py-0.5 px-2">{pct(l.translated, l.pages)}</td><td className="py-0.5 px-2">{l.meanOcrPct}%</td><td className="py-0.5 px-2">{l.meanTrPct}%</td><td className="py-0.5 px-2">{fmtFull(l.readable)}</td><td className="py-0.5 px-2">{pct(l.readable, l.books)}</td><td className="py-0.5 px-2">{l.english ? fmtFull(l.english) : '–'}</td></tr>
              ))}</tbody>
            </table></div>
          </details>
        </Panel>
      </div>
    </>
  );
}

/** 7-day average of the day-over-day change; null until four readings exist. */
function rate(series: (number | null)[]): (number | null)[] {
  const d = series.map((v, i) => (i === 0 || v == null || series[i - 1] == null ? null : v - (series[i - 1] as number)));
  return d.map((_, i) => { const w = d.slice(Math.max(0, i - 6), i + 1).filter((x): x is number => x != null); return w.length < 4 ? null : w.reduce((a, b) => a + b, 0) / w.length; });
}

function Backlog({ L }: { L: LibraryDashboard }) {
  const S = L.nextStep.steps;
  const g = (k: string) => S[k] ?? { live: 0, hidden: 0, pages_live: 0, pages_hidden: 0 };
  const enOcr = L.nextStep.ocrBacklog.find(r => r.name === 'English')?.pages ?? 0;
  const ocrPages = g('ocr').pages_live, afterOcr = Math.max(0, ocrPages - enOcr);
  const rows: { key: string | null; name: string; sub: string; pages: number | null; cost: readonly [number, number] | null; lane: string }[] = [
    { key: 'translate:tail', name: 'Translate the last 10%', sub: 'readable, not yet complete', pages: g('translate:tail').pages_live, cost: RATES.tr, lane: 'gap-fill, when nothing fresh waits' },
    { key: 'translate:body', name: 'Translate', sub: 'transcribed, under 90% translated', pages: g('translate:body').pages_live, cost: RATES.tr, lane: 'realtime at priority 90+, else chained batch' },
    { key: 'enrich', name: 'Summary and chapters', sub: 'translation done', pages: null, cost: null, lane: 'enrich worker' },
    { key: 'archive', name: 'Archive images', sub: 'under 90% on R2', pages: g('archive').pages_live, cost: null, lane: 'archive workers, unmetered' },
    { key: 'ocr', name: 'Transcribe (OCR)', sub: 'preview only or no text', pages: ocrPages, cost: RATES.ocr, lane: 'phase 2, selects archive-complete books' },
    { key: null, name: 'Translate after OCR', sub: 'the same books, non-English pages', pages: afterOcr, cost: RATES.tr, lane: 'follows OCR' },
    { key: 'blocked:held', name: 'Held', sub: 'a decision with an issue', pages: null, cost: null, lane: 'none until released' },
  ];
  let tb = 0, tp = 0, lo = 0, hi = 0;
  const rendered = rows.map(r => {
    const b = r.key ? g(r.key).live : null; if (b) tb += b; if (r.pages && r.key !== 'archive') tp += r.pages;
    const c = r.cost && r.pages ? [r.pages * r.cost[0], r.pages * r.cost[1]] : null; if (c) { lo += c[0]; hi += c[1]; }
    return { ...r, b, c };
  });
  const trOnly = [g('translate:body').pages_live + g('translate:tail').pages_live, g('translate:body').live + g('translate:tail').live];
  const order: [string, string][] = [['archive', 'Archive'], ['ocr', 'Transcribe (OCR)'], ['translate:body', 'Translate'], ['translate:tail', 'Translate last 10%'], ['enrich', 'Summary and chapters'], ['done', 'Done'], ['blocked:held', 'Blocked: held'], ['blocked:not_acquired', 'Not acquired (catalogue record, no pages)'], ['blocked:source_unreachable', 'Blocked: source unreachable'], ['blocked:source_restricted', 'Blocked: source restricted'], ['blocked:source_dead', 'Blocked: source dead'], ['blocked:unstamped', 'Blocked: no rung stamped']];
  const top = L.nextStep.ocrBacklog.slice(0, 8), rest = L.nextStep.ocrBacklog.slice(8).reduce((o, r) => ({ books: o.books + r.books, pages: o.pages + r.pages }), { books: 0, pages: 0 });
  const totOcr = L.nextStep.ocrBacklog.reduce((a, r) => a + r.pages, 0), ch = L.nextStep.ocrBacklog.find(r => r.name === 'Chinese');
  return (
    <Section id="backlog" title="What’s left, and what it costs" link={{ href: '/admin/processing', label: 'Per-book processing table' }}
      intro={<>For books readers can already open, <b className="text-stone-900">{fmtK(ocrPages)} pages</b> still need transcribing and <b className="text-stone-900">{fmtK(trOnly[0])}</b> need translating; translating the newly transcribed pages comes on top. All in, roughly <b className="text-stone-900">{usdRange(lo, hi)}</b> at the September rates, or {Math.round(lo / 300)} to {Math.round(hi / 300)} days at a $300-a-day dial. The cheapest win for readers is translation: about {usdRange(trOnly[0] * RATES.tr[0], trOnly[0] * RATES.tr[1])} covers the {fmtFull(trOnly[1])} live books that only need translating.</>}>
      <Grid2>
        <div className="md:col-span-full min-w-0">
          <Panel title="Next step for the live library" note="Rates are the September 2026 measured rates per page (OCR lite batch $0.00106 to $0.00138; translation lite batch $0.00058 to $0.00174, Flash at the top). Archive and enrichment are unmetered or small. “Translate after OCR” is the same books once their text exists, excluding English.">
            <div className="overflow-x-auto"><table className="text-sm min-w-[640px] w-full">
              <thead><tr className="text-[11px] uppercase tracking-wider text-stone-500"><th className="text-left py-1 pr-2 font-medium">Step</th><th className="text-right py-1 px-2 font-medium">Books</th><th className="text-right py-1 px-2 font-medium">Pages</th><th className="text-right py-1 px-2 font-medium">Cost at today’s rates</th><th className="text-left py-1 pl-2 font-medium">Who does it</th></tr></thead>
              <tbody>{rendered.map(r => (
                <tr key={r.name} className="border-t border-stone-100 align-top"><td className="py-1.5 pr-2">{r.name}<span className="block text-xs text-stone-500">{r.sub}</span></td><td className="py-1.5 px-2 text-right tabular-nums">{r.b != null ? fmtFull(r.b) : '–'}</td><td className="py-1.5 px-2 text-right tabular-nums">{r.pages ? fmtFull(r.pages) : '–'}</td><td className="py-1.5 px-2 text-right tabular-nums whitespace-nowrap">{r.c ? usdRange(r.c[0], r.c[1]) : r.key === 'archive' ? 'unmetered' : r.key === 'enrich' ? 'small' : '–'}</td><td className="py-1.5 pl-2 text-stone-700">{r.lane}</td></tr>
              ))}</tbody>
              <tfoot><tr className="border-t border-stone-300 font-semibold"><td className="py-1.5 pr-2">All steps that spend money</td><td className="py-1.5 px-2 text-right tabular-nums">{fmtFull(tb)}</td><td className="py-1.5 px-2 text-right tabular-nums">{fmtFull(tp)} model pages</td><td className="py-1.5 px-2 text-right tabular-nums whitespace-nowrap">{usdRange(lo, hi)}</td><td /></tr></tfoot>
            </table></div>
          </Panel>
        </div>
        <Panel title="Books by next step" note="Every book with pages. “Done” means transcribed, translated where needed, summarised and chaptered. Blocked books wait on a decision or on a source that no longer answers.">
          <Legend names={['Live', 'Hidden']} colors={[SERIES[0], SERIES[1]]} />
          <HBars colors={[SERIES[0], SERIES[1]]} labelWidth={190} rows={order.filter(([k]) => S[k]).map(([k, l]) => ({ label: l, values: [g(k).live, g(k).hidden], title: `${l}: ${fmtFull(g(k).live)} live · ${fmtFull(g(k).hidden)} hidden` }))} />
        </Panel>
        <Panel title="The OCR backlog by language (live books)" note={<>Pages still to transcribe in live books, by the book’s language.{ch ? ` Chinese is ${pct(ch.pages, totOcr)} of the backlog: ${fmtFull(ch.books)} books, ${fmtK(ch.pages)} pages.` : ''} English pages can take the Internet Archive’s own OCR where it passes.</>}>
          <HBars sub rows={[...top, { name: 'Other', ...rest }].map(r => ({ label: r.name, sub: `${fmtFull(r.books)} books`, values: [r.pages] }))} />
        </Panel>
      </Grid2>
    </Section>
  );
}
