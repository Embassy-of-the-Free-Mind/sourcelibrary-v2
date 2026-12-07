import type { Metadata } from 'next';
import { Fragment } from 'react';
import Link from 'next/link';
import board from '../../../../../scripts/eval/model-scoreboard.json';
import { priceLine, qualityLine, vsLine } from '../../../../../scripts/eval/model-scoreboard-format.mjs';
import swapLedger from '../../../../../scripts/eval/model-swap/swaps.json';

/**
 * /admin/router/models — the model scoreboard (#1568): per model and kind of page, what a page costs, how good the
 * text is, whether it was paired against the live route, and how many pages wait. Renders the committed
 * scripts/eval/model-scoreboard.json (a static import, no database read); scripts/eval/model-scoreboard.mjs writes it
 * from route-costs.json price_records and the newest router build, and tests/unit/model-scoreboard.test.ts fails when
 * it is stale. The one control is the model filter (?model=<key>), plain links. Gate: the admin layout's
 * requireAdmin(); noindex. Linked from /admin/router.
 */
export const metadata: Metadata = {
  title: 'Models',
  robots: { index: false, follow: false, nocache: true, googleBot: { index: false, follow: false } },
};

type Range = { lo: number; mid: number; hi: number };
type Price = { model: string; task: string; label?: string; per_1000?: Range; date?: string; source?: string; production?: string; why?: string };
type Row = {
  cell: string; model: string; models: string; task: string; route: string | null; state: string; notes: string[];
  price: { label?: string; per_1000_items?: Range; per_1000_usable?: Range | null; date?: string; from?: string; note?: string; production?: string; why?: string };
  quality: { label: string; accept: string; wrong_text_pages: string | null; newest_evidence: string | null; source: string;
    defects: { wrong_text_per_1k: number; misleads_per_1k: number; pages: number; books: number } | null } | null;
  vs_live: { is_live?: boolean; no_paired_test?: boolean; p_within_5?: number | null;
    paired?: { n: number; route_only: number; live_only: number; difference_points: number } | null };
};
type Cell = { id: string; title: string; pages_waiting: number; live: string; live_now: string; task: string };
type Board = { inputs: Record<string, string | number>; models: { key: string; name: string; model: string }[]; prices: Price[]; cells: Cell[]; rows: Row[] };
const B = board as unknown as Board;

type Swap = {
  at: string; withdrawn: string; winner: string | null; status: string; dry_run: boolean; why_none: string | null; waivers_until: string | null;
  cells: string[]; pages: number; candidates: { model: string; ratio: number | null }[];
  tested: { model: string; n: number; base_k: number | null; cand_k: number | null; gained: number | null; lost: number | null; p_within: number | null; pass: boolean; error: string | null }[];
};
const SWAPS = ((swapLedger as unknown as { swaps: Swap[] }).swaps ?? []).slice().reverse();

const LINK = 'text-accent-rust hover:underline';
const REPO = 'https://github.com/Embassy-of-the-Free-Mind/sourcelibrary-v3/blob/main/';
const fmt = (n: number) => n.toLocaleString('en-US');
const usd = (x: number) => `$${x.toFixed(2)}`;
const STATE_TONE: Record<string, string> = {
  live: 'text-emerald-700', 'decided, not running': 'text-amber-700', 'tested and rejected': 'text-stone-600', untested: 'text-stone-500',
};

function Filter({ current }: { current: string | null }) {
  const chip = (href: string, label: string, on: boolean) => (
    <Link key={label} href={href} aria-current={on ? 'page' : undefined}
      className={`rounded border px-2 py-0.5 ${on ? 'border-stone-900 bg-stone-900 text-white' : 'border-stone-300 text-stone-700 hover:border-stone-500'}`}>
      {label}
    </Link>
  );
  return (
    <nav aria-label="Model" className="flex flex-wrap gap-1.5 text-xs">
      {chip('/admin/router/models', 'All models', current == null)}
      {B.models.map((m) => chip(`/admin/router/models?model=${m.key}`, m.name, current === m.key))}
    </nav>
  );
}

function Prices({ model }: { model: string | null }) {
  const ps = B.prices.filter((p) => !model || p.model === model);
  const name = (k: string) => B.models.find((m) => m.key === k)?.name ?? k;
  return (
    <section className="grid gap-2">
      <h2 className="text-xs uppercase tracking-wider text-stone-500">Price per 1,000 items: plan fee, predicted from list price and tokens</h2>
      <div className="overflow-x-auto rounded border border-stone-200 bg-white">
        <table className="w-full text-xs">
          <thead className="text-left text-stone-500 bg-stone-50">
            <tr>
              <th className="px-2 py-1.5 font-medium">model</th>
              <th className="px-2 py-1.5 font-medium">task</th>
              <th className="px-2 py-1.5 font-medium">per 1,000</th>
            </tr>
          </thead>
          <tbody className="align-top">
            {ps.map((p) => (
              <Fragment key={`${p.model}-${p.task}`}>
                <tr className="border-t border-stone-200">
                  <td className="px-2 pt-1.5 font-medium text-stone-900">{name(p.model)}</td>
                  <td className="px-2 pt-1.5">{p.task}</td>
                  <td className="px-2 pt-1.5 tabular-nums whitespace-nowrap">{p.per_1000 ? `${usd(p.per_1000.lo)}–${usd(p.per_1000.hi)}` : 'not measured'}</td>
                </tr>
                <tr>
                  <td colSpan={3} className="px-2 pb-1.5 text-stone-500">
                    {p.label ? <><span className="text-stone-800">{p.label}, {p.date}</span>: {p.source}{p.production ? `; ${p.production}` : ''}</> : p.why}
                  </td>
                </tr>
              </Fragment>
            ))}
          </tbody>
        </table>
      </div>
      <p className="text-xs text-stone-500">
        Every price here is <b>predicted</b>: list price × the tokens of real calls ÷ the list dollars an account-week buys × the ${B.inputs.fee_week_usd} weekly plan fee
        ({' '}<a className={LINK} href={`${REPO}scripts/eval/model-prior.mjs`}>model-prior.mjs</a>, <code>route-costs.json</code> price_records).
        A price becomes <b>measured</b> when a day of real work moves the meter by whole points (new-model test, step 3).
      </p>
    </section>
  );
}

function RowCard({ r }: { r: Row }) {
  return (
    <li className="grid gap-0.5 border-t border-stone-200 px-2 py-1.5 first:border-t-0">
      <div className="flex flex-wrap items-baseline gap-x-2">
        <span className="font-medium text-stone-900">{r.models}</span>
        <span className="text-stone-600">{r.task}</span>
        <code className="text-stone-500 break-all">{r.route}</code>
        <span className={STATE_TONE[r.state] ?? 'text-stone-600'}>{r.state}</span>
      </div>
      {r.notes.length > 0 && <div className="text-stone-500">{r.notes.join('; ')}</div>}
      <div><span className="text-stone-500">price </span><span className="tabular-nums">{priceLine(r.price)}</span></div>
      <div><span className="text-stone-500">quality </span><span className="tabular-nums">{qualityLine(r.quality)}</span></div>
      <div><span className="text-stone-500">against the live route </span><span className="tabular-nums">{vsLine(r.vs_live)}</span></div>
    </li>
  );
}

function CellBlock({ c, model }: { c: Cell; model: string | null }) {
  const rows = B.rows.filter((r) => r.cell === c.id && (!model || r.model === model));
  const shown = rows.filter((r) => r.route);
  const untested = rows.filter((r) => !r.route);
  // filtered to one model, a cell where it has no route is listed under "No quality yet" instead of drawn empty
  if (!rows.length || (model && !shown.length)) return null;
  return (
    <section id={`cell-${c.id}`} className="grid gap-1 rounded border border-stone-200 bg-white scroll-mt-4 target:bg-amber-50">
      <header className="grid gap-0.5 px-2 pt-1.5">
        <div className="flex flex-wrap items-baseline justify-between gap-x-3">
          <h3 className="font-medium text-stone-900 break-all">{c.id}</h3>
          <span className="text-xs tabular-nums text-stone-700">{fmt(c.pages_waiting)} pages waiting</span>
        </div>
        <div className="text-xs text-stone-500">
          {c.title}. Live route <code>{c.live}</code>{c.live_now !== c.live ? <>, runs as <code>{c.live_now}</code></> : null}.
        </div>
      </header>
      {shown.length > 0 && <ul className="grid text-xs">{shown.map((r) => <RowCard key={`${r.model}-${r.route}`} r={r} />)}</ul>}
      {untested.length > 0 && (
        <p className="px-2 pb-1.5 text-xs text-stone-500">
          Untested here ({c.task}, quality not measured): {untested.map((r) => r.models).join(', ')}.
        </p>
      )}
    </section>
  );
}

/** v3 #1599: the automatic swaps after Google withdraws the agy bulk model, newest first (scripts/eval/model-swap/swaps.json). */
function Swaps() {
  return (
    <section className="grid gap-2">
      <h2 className="text-xs uppercase tracking-wider text-stone-500">Automatic model swaps</h2>
      {SWAPS.length === 0 ? (
        <p className="text-sm text-stone-700">
          None yet. When agy stops listing the bulk model, <a className={LINK} href={`${REPO}scripts/maintenance/model-swap.mjs`}>model-swap.mjs</a> tests
          the models it does list on the sealed page panel and moves the lanes by a PR that merges itself; each swap is listed here with its numbers and the day its router waivers end.
        </p>
      ) : SWAPS.map((w) => (
        <div key={w.at} className="rounded border border-stone-200 bg-white p-3 text-sm grid gap-1">
          <p className="font-medium text-stone-900">
            {w.at.slice(0, 16).replace('T', ' ')}Z: {w.withdrawn} withdrawn → {w.winner ?? <span className="text-amber-700">no replacement passed, lanes down</span>}
            {w.dry_run ? ' (dry run)' : ''}
          </p>
          {w.waivers_until && <p className="text-xs text-stone-700">{w.cells.length} router cell(s) waived until <b>{w.waivers_until}</b>; each lapses unless a session decides the cell on the new model&rsquo;s own verdicts.</p>}
          {w.why_none && <p className="text-xs text-stone-700">{w.why_none}.</p>}
          <ul className="text-xs text-stone-700 list-disc pl-4">
            {w.tested.map((t) => (
              <li key={t.model}>
                {t.model}: {t.error ?? `${t.cand_k}/${t.n} usable against ${t.base_k}/${t.n}, ${t.gained} gained, ${t.lost} lost, P(within 5 points) ${t.p_within}: ${t.pass ? 'pass' : 'no pass'}`}
                {(() => { const r = w.candidates.find((c) => c.model === t.model)?.ratio; return r != null ? `; predicted ${r}× the withdrawn model's price a page` : ''; })()}
              </li>
            ))}
          </ul>
        </div>
      ))}
    </section>
  );
}

function NotMeasured({ model }: { model: string | null }) {
  const ms = B.models.filter((m) => !model || m.key === model);
  const limit = model ? B.cells.length : 8;
  return (
    <section className="grid gap-1 text-xs">
      <h2 className="text-xs uppercase tracking-wider text-stone-500">No quality yet: the next tests</h2>
      <ul className="grid gap-1">
        {ms.map((m) => {
          const xs = B.cells.filter((c) => !B.rows.some((r) => r.cell === c.id && r.model === m.key && r.quality));
          return (
            <li key={m.key} className="text-stone-700">
              <b>{m.name}</b>: {xs.length} of {B.cells.length} cells{xs.length ? ', most pages first (pages waiting): ' : ''}
              {xs.slice(0, limit).map((c, i) => <span key={c.id}>{i ? ', ' : ''}{c.id} ({fmt(c.pages_waiting)})</span>)}
              {xs.length > limit ? `, and ${xs.length - limit} more` : ''}.
            </li>
          );
        })}
      </ul>
    </section>
  );
}

export default async function ModelsPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  const model = B.models.some((m) => m.key === sp.model) ? sp.model! : null;
  const name = model ? B.models.find((m) => m.key === model)!.name : null;
  return (
    <main className="px-4 py-5 sm:px-6 max-w-6xl mx-auto grid grid-cols-[minmax(0,1fr)] gap-4">
      <header className="grid gap-1">
        <p className="text-xs"><Link href="/admin/router" className={LINK}>← Router</Link></p>
        <h1 className="text-xl font-semibold text-stone-900">Models{name ? `: ${name}` : ''}</h1>
        <p className="text-sm text-stone-700">
          For each model and kind of page: what a page costs, how good the text was when judged, and how many pages wait.
          Quality is <b>measured</b> (a blind Opus judge reading each page against its image); every price is <b>predicted</b>. A missing value reads &ldquo;not measured&rdquo;.
        </p>
        <p className="text-xs text-stone-500">
          A route is credited to the model that wrote its text; a chain (a first read, then a correction) is its own row, named by both.
          Quality from <a className={LINK} href={`${REPO}${B.inputs.router_build}`}>{String(B.inputs.router_build).split('/').pop()}</a>; live routes from {B.inputs.pointer}; agy routes run on {B.inputs.agy_bulk_model}.
          Evidence added to rules.json after that build shows here once the router table is rebuilt.
        </p>
        <Filter current={model} />
      </header>
      <Prices model={model} />
      <section className="grid gap-2">
        <h2 className="text-xs uppercase tracking-wider text-stone-500">By kind of page, most pages waiting first</h2>
        {B.cells.map((c) => <CellBlock key={c.id} c={c} model={model} />)}
        {model && !B.rows.some((r) => r.model === model && r.route) && (
          <p className="text-sm text-stone-700">{name} has no route in any cell of the router table yet: its quality is not measured anywhere, so every cell is a test still to run (below).</p>
        )}
      </section>
      <NotMeasured model={model} />
      <Swaps />
      <p className="text-xs text-stone-500">
        Generated by <a className={LINK} href={`${REPO}scripts/eval/model-scoreboard.mjs`}>model-scoreboard.mjs</a> from committed files
        (<a className={LINK} href={`${REPO}scripts/eval/MODEL-SCOREBOARD.md`}>MODEL-SCOREBOARD.md</a>, #1568).
      </p>
    </main>
  );
}
