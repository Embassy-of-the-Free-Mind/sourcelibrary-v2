import Link from 'next/link';
import { getReadDb } from '@/lib/mongodb';
import { Section, Tiles } from '@/app/admin/dashboard-layout';
import { fmtFull, fmtK } from '@/app/admin/dashboard-format';

/**
 * /admin/book-use (#820): how often each book was used in a month, counted
 * following COUNTER 5.1 definitions (Total and Unique Item Requests and
 * Investigations), likely-human tier. Reads `counter_book_monthly`, one
 * document per month, written on the 2nd of each month by
 * scripts/analytics/counter-book-monthly.mjs. Nothing is computed on load.
 * Admin-gated by the /admin layout. A partner-facing view is a separate
 * decision; never call these figures "COUNTER compliant": that needs an audit.
 */
export const dynamic = 'force-dynamic';

type Totals = { visitors: number; visits: number; pageviews: number; totalItemRequests: number; uniqueTitleRequests: number; totalItemInvestigations: number; uniqueTitleInvestigations: number; doubleClicksRemoved: number };
type MonthDoc = {
  _id: string; from: Date; to: Date; complete: boolean; method: string; booksUsed: number; generatedAt: Date;
  sourceRows: { pageviews: number; keyEvents: number };
  totals: Record<string, Totals>;
  books?: { book: string; title: string | null; author: string | null; slug: string | null; tir: number; uir: number; tii: number; uii: number }[];
};

const SHOWN = 500;
const day = (d: Date) => new Date(d).toISOString().slice(0, 10);

export default async function BookUsePage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  const db = await getReadDb();
  const coll = db.collection<MonthDoc>('counter_book_monthly');
  const months = await coll.find({}, { projection: { books: 0 } }).sort({ _id: -1 }).toArray();
  const pick = months.find((m) => m._id === sp.month) ?? months[0];
  const all = sp.all === '1';
  const doc = pick
    ? await coll.findOne({ _id: pick._id }, { projection: { books: all ? 1 : { $slice: SHOWN } } })
    : null;
  const L = pick?.totals.likely;
  const books = doc?.books ?? [];

  return (
    <main className="px-4 sm:px-6 py-8 max-w-7xl mx-auto grid gap-8">
      <header className="grid gap-1.5">
        <div className="text-[11px] uppercase tracking-wider text-stone-500 font-mono">Readers &amp; reach · monthly</div>
        <h1 className="text-3xl font-semibold text-stone-900">Book use</h1>
        <p className="text-sm text-stone-600 max-w-3xl">
          How often each book was opened, month by month, counted following COUNTER 5.1 definitions, the standard libraries use for usage reports.
          Only browsers that pass the likely-human filter are counted. Rules and deviations: <code className="font-mono text-xs bg-stone-100 px-1 rounded">.claude/docs/metric-definitions.md</code>.
        </p>
        {months.length > 0 && (
          <nav className="flex flex-wrap gap-1 text-xs mt-1" aria-label="Months">
            {months.map((m) => (
              <Link key={m._id} href={`/admin/book-use?month=${m._id}`} className={`px-2.5 py-1 rounded-full ${m._id === pick?._id ? 'bg-stone-800 text-white' : 'text-stone-700 hover:bg-stone-200/60'}`}>
                {m._id}{m.complete ? '' : ' (to date)'}
              </Link>
            ))}
          </nav>
        )}
      </header>

      {!pick || !L ? (
        <p className="text-sm text-stone-600">No month stored yet. On Hetzner: <code className="font-mono text-xs">node scripts/analytics/counter-book-monthly.mjs --month YYYY-MM</code> (cron 06:30 UTC on the 2nd).</p>
      ) : (
        <>
          <Section id="totals" title={`${pick._id}${pick.complete ? '' : ' to date'}`} intro={<>From {day(pick.from)} up to {day(pick.to)} (exclusive), from {fmtFull(pick.sourceRows.pageviews)} logged page views and {fmtFull(pick.sourceRows.keyEvents)} downloads and other key events. Stored {day(pick.generatedAt)}.</>}>
            <Tiles tiles={[
              { l: 'Unique Title Requests', v: fmtFull(L.uniqueTitleRequests), n: 'each book once per browser per clock hour' },
              { l: 'Total Item Requests', v: fmtFull(L.totalItemRequests), n: `pages, whole text, editions, downloads · ${fmtK(L.doubleClicksRemoved)} double clicks removed` },
              { l: 'Unique Title Investigations', v: fmtFull(L.uniqueTitleInvestigations), n: 'requests plus pages describing the book' },
              { l: 'Total Item Investigations', v: fmtFull(L.totalItemInvestigations) },
              { l: 'Books used', v: fmtFull(pick.booksUsed), n: 'at least one investigation' },
              { l: 'Visitors (sum of days)', v: fmtK(L.visitors), n: `${fmtK(L.visits)} visits · ${fmtK(L.pageviews)} pageviews` },
            ]} />
            <p className="text-xs text-stone-500 max-w-3xl">
              Same month in the other tiers (Unique Title Requests): {Object.entries(pick.totals).filter(([t]) => t !== 'likely').map(([t, x]) => `${t} ${fmtFull(x.uniqueTitleRequests)}`).join(' · ')}.
              Stored is every logged view; counter drops the COUNTER-Robots list; standard drops our crawler list too; strict keeps only referred or phone visitors.
            </p>
          </Section>

          <Section id="books" title={all ? `All ${fmtFull(pick.booksUsed)} books` : `Top ${Math.min(SHOWN, pick.booksUsed)} of ${fmtFull(pick.booksUsed)} books`} link={all ? undefined : { href: `/admin/book-use?month=${pick._id}&all=1`, label: 'Show every book' }}>
            <div className="overflow-x-auto rounded border border-stone-200 bg-white">
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-[11px] uppercase tracking-wider text-stone-500">
                    <th className="text-right py-1.5 px-2 font-medium">#</th>
                    <th className="text-left py-1.5 px-2 font-medium">Book</th>
                    <th className="text-right py-1.5 px-2 font-medium">Unique Title Requests</th>
                    <th className="text-right py-1.5 px-2 font-medium">Total Item Requests</th>
                    <th className="text-right py-1.5 px-2 font-medium">Unique Title Investigations</th>
                    <th className="text-right py-1.5 px-2 font-medium">Total Item Investigations</th>
                  </tr>
                </thead>
                <tbody>
                  {books.map((b, i) => (
                    <tr key={b.book} className="border-t border-stone-100">
                      <td className="py-1 px-2 text-right tabular-nums text-stone-400">{i + 1}</td>
                      <td className="py-1 px-2 min-w-0">
                        <Link href={`/book/${b.book}`} className="text-stone-900 hover:underline">{b.title || b.book}</Link>
                        {b.author ? <span className="text-stone-500"> · {b.author}</span> : null}
                        {!b.title ? <span className="text-stone-400"> (not in books)</span> : null}
                      </td>
                      <td className="py-1 px-2 text-right tabular-nums font-medium">{fmtFull(b.uir)}</td>
                      <td className="py-1 px-2 text-right tabular-nums">{fmtFull(b.tir)}</td>
                      <td className="py-1 px-2 text-right tabular-nums">{fmtFull(b.uii)}</td>
                      <td className="py-1 px-2 text-right tabular-nums">{fmtFull(b.tii)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Section>
        </>
      )}
    </main>
  );
}
