import {
  buildHeatGrid, squareBreakdown, squareId, squareKey, MIN_BOOKS, MIN_PAGES, STEP_BOUNDS,
  type HeatCell, type HeatData, type Square, type SquareBreakdown, type SquareCellMap,
} from '@/lib/error-zoo-heat';

/** Colour steps, light to dark, in the page's amber scale (same family as the share bars above). */
const STEP_CLASS = ['bg-amber-100', 'bg-amber-200', 'bg-amber-400', 'bg-amber-600', 'bg-amber-800'];
const STEP_TEXT = ['text-stone-900', 'text-stone-900', 'text-stone-900', 'text-white', 'text-white'];

const pct = (x: number) => `${Math.round(x * 100)}%`;
/** Defects per 1,000 words: one decimal under 10, whole numbers above. */
const per1k = (x: number) => (x < 10 ? x.toFixed(1) : String(Math.round(x)));
type Unit = 'share' | 'per1k';
const fmt = (x: number, unit: Unit) => (unit === 'share' ? pct(x) : per1k(x));
const fmtBound = (x: number, unit: Unit) => (unit === 'share' ? pct(x) : String(x));

function stepLabel(i: number, bounds: number[], unit: Unit) {
  const lo = i === 0 ? 0 : bounds[i - 1];
  const hi = bounds[i];
  const tail = unit === 'per1k' ? ' per 1,000 words' : '';
  return hi === undefined ? `${fmtBound(lo, unit)} or more${tail}` : i === 0 ? `under ${fmtBound(hi, unit)}` : `${fmtBound(lo, unit)}–${fmtBound(hi, unit)}`;
}

const sizeText = (pages: number, books?: number) => `${pages} pages${books != null ? ` from ${books} books` : ''}`;

function Cell({ lang, bin, sq, what, unit, href }: { lang: string; bin: string; sq: Square; what: string; unit: Unit; href?: string }) {
  if (sq.kind === 'empty') return <div className="h-9" aria-hidden />;
  const ring = href ? ' hover:ring-2 hover:ring-stone-500 focus-visible:ring-2 focus-visible:ring-stone-700 outline-none' : '';
  const thin = sq.kind === 'thin';
  const title = thin
    ? `${lang}, ${bin}: ${sizeText(sq.pages, sq.books)}, too few for a share`
    : unit === 'share'
      ? `${lang}, ${bin}: ${pct(sq.rate)} of ${sizeText(sq.pages, sq.books)} ${what}`
      : `${lang}, ${bin}: ${per1k(sq.rate)} ${what}, over ${sizeText(sq.pages, sq.books)}`;
  const className = thin
    ? `h-9 rounded-sm bg-stone-100 border border-dashed border-stone-300 block${ring}`
    : `h-9 rounded-sm flex items-center justify-center text-xs font-semibold tabular-nums ${STEP_CLASS[sq.step]} ${STEP_TEXT[sq.step]}${ring}`;
  const body = thin ? null : fmt(sq.rate, unit);
  if (href) {
    const label = `${title}. Which router cells its pages come from`;
    return <a href={href} className={className} title={label} aria-label={label}>{body}</a>;
  }
  return <div className={className} title={title}>{body}</div>;
}

const n = (x: number) => x.toLocaleString('en-US');

/** One square's router cells, shown under the grid when its square is clicked (:target, no script). */
function CellsPanel({ c, b, cellLinks, closeHref }: { c: HeatCell; b: SquareBreakdown; cellLinks?: Map<string, string>; closeHref: string }) {
  const left: string[] = [];
  if (b.unplaced) left.push(`${n(b.unplaced)} from the ten-page check that no router cell holds (a language the router has no cell for, or text replaced since the check)`);
  if (b.weekly) left.push(`${n(b.weekly)} from the weekly check, which is not yet tied to router cells`);
  return (
    <div id={squareId(c.lang, c.bin)} className="hidden target:block scroll-mt-24 mt-3 rounded-sm border border-stone-300 bg-stone-50 p-3 text-sm text-stone-700">
      <p className="mb-2">
        <span className="font-semibold text-stone-900">{c.lang}, {c.bin}</span>: {n(c.pages)} pages.{' '}
        {b.placed ? `${n(b.placed)} of them come from these router cells:` : 'None of them can be placed in a router cell yet.'}
        <a href={closeHref} className="float-right text-xs text-stone-500 hover:underline">close</a>
      </p>
      {b.cells.length > 0 && (
        <ul className="flex flex-wrap gap-x-4 gap-y-1 mb-2">
          {b.cells.map(x => {
            const href = cellLinks?.get(x.cell);
            return (
              <li key={x.cell} className="tabular-nums">
                {href ? <a href={href} className="font-mono text-amber-800 underline decoration-amber-800/30 underline-offset-2 hover:decoration-amber-800">{x.cell}</a> : <span className="font-mono">{x.cell}</span>}
                {' '}<span className="text-stone-500">{n(x.pages)} pages</span>
              </li>
            );
          })}
        </ul>
      )}
      {left.length > 0 && <p className="text-xs text-stone-500">Not placed: {left.join('; ')}.</p>}
    </div>
  );
}

/**
 * Languages × half-centuries. unit 'share': each square is the share of reviewed pages `what` ("with a serious
 * error"). unit 'per1k': each square is a rate per 1,000 words, `what` naming it ("errors that change the sense
 * per 1,000 words").
 */
export default function ErrorHeatGrid({ data, minPages = MIN_PAGES, minBooks = MIN_BOOKS, bounds = STEP_BOUNDS, what = 'with a serious error', unit = 'share', squareCells, cellLinks, closeHref = '#' }: {
  data: HeatData; minPages?: number; minBooks?: number; bounds?: number[]; what?: string; unit?: Unit;
  /** Router cells behind each square (heat-cells.mjs): squares become links to a panel listing them (#1354). */
  squareCells?: SquareCellMap;
  /** Router cell -> where its link goes. A cell with none is shown unlinked. */
  cellLinks?: Map<string, string>;
  /** Where a panel's "close" link goes: the section the grid sits in. */
  closeHref?: string;
}) {
  const { bins, rows } = buildHeatGrid(data, { minPages, minBooks, bounds });
  const byKey = new Map(data.cells.map(c => [squareKey(c.lang, c.bin), c]));
  const breakdown = (lang: string, bin: string) => (squareCells ? squareBreakdown(byKey.get(squareKey(lang, bin)), squareCells) : null);
  const hasBooks = data.cells.some(c => c.books != null);
  const cols = `minmax(5.5rem,7rem) repeat(${bins.length}, minmax(2.75rem,1fr))`;
  return (
    <div>
      <div className="overflow-x-auto -mx-1 px-1 pb-2">
        <div className="min-w-max md:min-w-0" role="table" aria-label={unit === 'share' ? `Share of pages ${what}, by language and period` : `${what}, by language and period`}>
          <div className="grid gap-[3px] mb-1" style={{ gridTemplateColumns: cols }} role="row">
            <div role="columnheader" />
            {bins.map(b => (
              <div key={b} role="columnheader" className="text-[0.7rem] leading-tight text-stone-500 text-center">{b}</div>
            ))}
          </div>
          {rows.map(r => (
            <div key={r.lang} className="grid gap-[3px] mb-[3px] items-center" style={{ gridTemplateColumns: cols }} role="row">
              <div role="rowheader" className="text-sm leading-tight pr-2">
                <span className="font-semibold text-stone-900">{r.lang}</span>
                <span className="block text-xs text-stone-500">{r.pages.toLocaleString('en-US')} pages</span>
              </div>
              {r.squares.map((sq, i) => (
                <div key={bins[i]} role="cell">
                  <Cell lang={r.lang} bin={bins[i]} sq={sq} what={what} unit={unit} href={sq.kind !== 'empty' && breakdown(r.lang, bins[i]) ? `#${squareId(r.lang, bins[i])}` : undefined} />
                </div>
              ))}
            </div>
          ))}
        </div>
      </div>
      <p className="text-xs text-stone-600 flex flex-wrap gap-x-4 gap-y-1 mt-2">
        {STEP_CLASS.map((c, i) => (
          <span key={c}><span className={`inline-block w-3 h-3 rounded-sm ${c} mr-1.5 align-[-1px]`} />{stepLabel(i, bounds, unit)}</span>
        ))}
        <span>
          <span className="inline-block w-3 h-3 rounded-sm bg-stone-100 border border-dashed border-stone-300 mr-1.5 align-[-1px]" />
          fewer than {minPages} pages{hasBooks ? ` or ${minBooks} books` : ''}
        </span>
      </p>
      {squareCells && rows.flatMap(r => r.squares.map((sq, i) => {
        const c = byKey.get(squareKey(r.lang, bins[i]));
        const b = sq.kind !== 'empty' ? breakdown(r.lang, bins[i]) : null;
        return c && b ? <CellsPanel key={squareKey(r.lang, bins[i])} c={c} b={b} cellLinks={cellLinks} closeHref={closeHref} /> : null;
      }))}
    </div>
  );
}
