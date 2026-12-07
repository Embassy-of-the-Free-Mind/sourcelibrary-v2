/**
 * Inline SVG diagrams for /admin/router/method (#1384). Server-rendered, no state. Text and lines use currentColor,
 * so they follow the page's text colour; marks use the site's accent tokens (globals.css), mid-tone so they read on a
 * light or a dark ground. Every number drawn comes from example.ts, which the test pins to the committed files; the
 * two schematics (pairing, pipeline) say so in their captions. viewBox widths are about 360 so text stays legible at
 * phone width; the figure is capped at max-w-xl so it does not balloon on a desk.
 */
import {
  CELL, CELL_MAP, JUDGE, RULE, ROUTES, breakEvenUsd, priceUsd, weightedPerPage,
  type CellKind,
} from './example';

const RUST = 'var(--accent-rust)';
const BLUE = 'var(--trace-blue)';
const SAGE = 'var(--accent-sage-dark)';
const GOLD = 'var(--accent-gold-dark)';
const RED = 'var(--status-error)';

function Figure({ title, caption, children }: { title: string; caption: string; children: React.ReactNode }) {
  return (
    <figure className="my-6 max-w-xl">
      <div className="text-primary">{children}</div>
      <figcaption className="mt-2 text-xs text-muted leading-snug">
        <span className="font-medium text-secondary">{title}.</span> {caption}
      </figcaption>
    </figure>
  );
}

const cents = (usd: number) => (usd * 100).toFixed(2);

/** 1. Price plus harm, per page, for the example cell at today's weight. */
export function PriceHarmBars() {
  const w = RULE.misleadsUsd;
  const rows = ROUTES.map((r) => {
    const price = priceUsd(r);
    const harm = w * weightedPerPage(r);
    return { id: r.id, plain: r.plain, price, harm, total: price + harm, ok: r.passesGates === true };
  });
  const max = Math.max(...rows.map((r) => r.total));
  const x0 = 8;
  const width = 300;
  const scale = (v: number) => (v / max) * width;
  const rowH = 52;
  const h = rows.length * rowH + 34;
  return (
    <Figure
      title="Price plus harm, one page of Latin print"
      caption={`Each bar is what one page costs: the route's price (dark) plus its errors priced at $${w} for a misleading error and three times that for wrong text (light). The cheapest bar that passes the gates wins. Price uses the default plan fee in rules.json ($${RULE.planMonthUsd} a month); the committed table keeps quota shares. Table ${'2026-11-29-correction-cells-1359'}.`}
    >
      <svg viewBox={`0 0 360 ${h}`} width="100%" role="img" aria-label="Price plus harm per page for three routes" className="overflow-visible">
        {rows.map((r, i) => {
          const y = i * rowH + 6;
          const pw = scale(r.price);
          const hw = scale(r.harm);
          const label = `${r.plain}${r.ok ? '' : ' (fails a gate)'}`;
          const total = `${cents(r.total)}¢`;
          const parts = `${cents(r.price)}¢ price + ${cents(r.harm)}¢ harm`;
          return (
            <g key={r.id} opacity={r.ok ? 1 : 0.55}>
              <text x={x0} y={y + 10} fontSize="11" fill="currentColor">{label}</text>
              <rect x={x0} y={y + 16} width={Math.max(pw, 0.5)} height={14} fill={BLUE} />
              <rect x={x0 + pw} y={y + 16} width={hw} height={14} fill={BLUE} opacity={0.4} />
              {!r.ok && <line x1={x0} y1={y + 23} x2={x0 + pw + hw} y2={y + 23} stroke={RED} strokeWidth={1.5} />}
              <text x={x0 + pw + hw + 4} y={y + 27} fontSize="11" fill="currentColor" fontWeight={600}>{total}</text>
              <text x={x0} y={y + 43} fontSize="10" fill="currentColor" opacity={0.7}>{parts}</text>
            </g>
          );
        })}
        <text x={x0} y={h - 4} fontSize="10" fill="currentColor" opacity={0.7}>cents per page, at ${w} per misleading error</text>
      </svg>
    </Figure>
  );
}

/** 2. What would change the pick: the price of one misleading error, on a log line. */
export function WeightLine() {
  const pero = ROUTES.find((r) => r.id === 'pero>agy-flash-low')!;
  const read = ROUTES.find((r) => r.id === 'agy-flash-low-read')!;
  const be = breakEvenUsd(pero, read) ?? 0.01;
  const [lo, hi] = RULE.misleadsUsdRange;
  const L = Math.log10(lo / 2);
  const H = Math.log10(hi * 2);
  const X = (v: number) => 20 + ((Math.log10(v) - L) / (H - L)) * 320;
  const xb = X(be);
  const xt = X(RULE.misleadsUsd);
  const xlo = X(lo);
  const xhi = X(hi);
  const beLabel = `$${be.toFixed(4)}`;
  const ticks = [0.001, 0.01, 0.1].map((v) => ({ v, x: X(v), label: `$${v}` }));
  return (
    <Figure
      title="What would change the pick"
      caption={`Below about ${beLabel} for one misleading error, the cheaper PERO + agy route wins; above it, the agy re-read with slightly fewer errors wins. Today's price is $${RULE.misleadsUsd}. The rule also tries $${lo} and $${hi}; because the pick differs across that range, the rule alone puts this cell on HOLD.`}
    >
      <svg viewBox="0 0 360 120" width="100%" role="img" aria-label="Break-even price of a misleading error">
        <rect x={20} y={30} width={xb - 20} height={22} fill={SAGE} opacity={0.35} />
        <rect x={xb} y={30} width={340 - xb} height={22} fill={BLUE} opacity={0.35} />
        {/* the left region is narrow when the break-even sits near the low end of the range: a shorter label then */}
        {xb - 20 > 84
          ? <text x={24} y={45} fontSize="10" fill="currentColor">PERO + agy wins</text>
          : <text x={23} y={45} fontSize="9" fill="currentColor">PERO + agy</text>}
        <text x={336} y={45} fontSize="10" fill="currentColor" textAnchor="end">agy re-read wins</text>
        <line x1={xb} y1={22} x2={xb} y2={60} stroke="currentColor" strokeWidth={1.5} strokeDasharray="3 2" />
        <text x={xb} y={16} fontSize="10" fill="currentColor" textAnchor="middle">break-even {beLabel}</text>
        <line x1={xlo} y1={70} x2={xhi} y2={70} stroke={GOLD} strokeWidth={2} />
        <line x1={xlo} y1={65} x2={xlo} y2={75} stroke={GOLD} strokeWidth={2} />
        <line x1={xhi} y1={65} x2={xhi} y2={75} stroke={GOLD} strokeWidth={2} />
        <text x={(xlo + xhi) / 2} y={86} fontSize="10" fill="currentColor" textAnchor="middle">range the rule checks</text>
        <path d={`M ${xt} 54 l -5 9 h 10 z`} fill={RUST} />
        <text x={xt + 8} y={64} fontSize="10" fill={RUST} fontWeight={600}>today</text>
        <line x1={20} y1={100} x2={340} y2={100} stroke="currentColor" strokeWidth={1} opacity={0.5} />
        {ticks.map((t) => (
          <g key={t.v}>
            <line x1={t.x} y1={97} x2={t.x} y2={103} stroke="currentColor" />
            <text x={t.x} y={115} fontSize="10" fill="currentColor" textAnchor="middle">{t.label}</text>
          </g>
        ))}
      </svg>
    </Figure>
  );
}

/** 3. Severity weighting, on the PERO + agy route's own rates. */
export function SeverityLadder() {
  const r = ROUTES.find((x) => x.id === 'pero>agy-flash-low')!;
  const cos = 4.6988; // defects.cosmetic_per_1k_posterior[1], pinned in the test
  const mis = r.misleadsPost * RULE.recheck.misleads;
  const wt = r.wrongTextPost * RULE.recheck.wrongText * RULE.wrongTextWeight;
  const total = mis + wt;
  const perPage = (total * CELL.wordsPerPage) / 1000;
  const S = 40; // px per error per 1,000 words
  const rows = [
    { name: 'Cosmetic', what: 'spelling, long s, punctuation', raw: cos, weighted: 0, weight: '× 0', color: SAGE },
    { name: 'Misleads', what: 'a wrong word a reader can recover from', raw: r.misleadsPost, weighted: mis, weight: `× ${RULE.recheck.misleads} re-check × 1`, color: GOLD },
    { name: 'Wrong text', what: 'a name, number or sense changed', raw: r.wrongTextPost, weighted: wt, weight: `× ${RULE.recheck.wrongText} re-check × ${RULE.wrongTextWeight}`, color: RUST },
  ];
  return (
    <Figure
      title="How errors are weighted"
      caption={`PERO + agy on Latin print, errors per 1,000 words as the rule estimates them (10 books, 41 pages). Grey is what the judge tagged; colour is what counts after the re-check and the weight. ${total.toFixed(2)} weighted errors per 1,000 words is ${perPage.toFixed(2)} on a ${CELL.wordsPerPage}-word page. Invented text and another leaf's text are not weighted at all: they block the route.`}
    >
      <svg viewBox="0 0 360 214" width="100%" role="img" aria-label="Severity weights">
        {rows.map((x, i) => {
          const y = i * 50 + 4;
          const rawW = x.raw * S;
          const wW = x.weighted * S;
          return (
            <g key={x.name}>
              <text x={0} y={y + 10} fontSize="11" fill="currentColor" fontWeight={600}>{x.name}</text>
              <text x={82} y={y + 10} fontSize="10" fill="currentColor" opacity={0.7}>{x.what}</text>
              <rect x={0} y={y + 16} width={Math.min(rawW, 300)} height={9} fill="currentColor" opacity={0.18} />
              <rect x={0} y={y + 27} width={Math.max(wW, 1)} height={9} fill={x.color} />
              <text x={Math.max(Math.min(rawW, 300), wW) + 4} y={y + 31} fontSize="10" fill="currentColor">
                {x.raw.toFixed(2)} {x.weight} = {x.weighted.toFixed(2)}
              </text>
            </g>
          );
        })}
        <g>
          <rect x={0} y={156} width={360} height={48} fill={RED} opacity={0.1} />
          <rect x={0} y={156} width={4} height={48} fill={RED} />
          <text x={12} y={174} fontSize="11" fill="currentColor" fontWeight={600}>Floor: invented text, another leaf&apos;s text</text>
          <text x={12} y={192} fontSize="10" fill="currentColor" opacity={0.8}>Not priced. Probably on over {RULE.hardFloor.rate * 100}% of pages: the route is out.</text>
        </g>
      </svg>
    </Figure>
  );
}

/** 4. Pairing on the same book (schematic). */
export function PairingSchematic() {
  // Book levels: books differ more than routes do. Route B is a fixed 0.6 better on every book.
  const books = [2.2, 4.4, 1.2, 3.4];
  const gap = 0.6;
  const Y = (v: number) => 130 - v * 22;
  const left = books.map((b, i) => ({ x: 30 + i * 36, y: Y(i < 2 ? b : b - gap), route: i < 2 ? 'A' : 'B' }));
  const right = books.map((b, i) => ({ x: 210 + i * 36, ya: Y(b), yb: Y(b - gap) }));
  return (
    <Figure
      title="Why the same pages of the same books"
      caption="Schematic, not data. Height is errors on a page; the numbers along the bottom are books. Left: route A on two books, route B on two others. The books differ so much that B's real advantage is hidden, or invented, by which books each route drew. Right: both routes on the same books. The book's level cancels and only the gap between the routes is left. In our evidence 0.38 of the variation is between books (ICC 0.38)."
    >
      <svg viewBox="0 0 360 170" width="100%" role="img" aria-label="Unpaired and paired comparison">
        <text x={30} y={14} fontSize="11" fill="currentColor" fontWeight={600}>Different books</text>
        <text x={210} y={14} fontSize="11" fill="currentColor" fontWeight={600}>Same books</text>
        {left.map((p, i) => (
          <g key={`l${i}`}>
            <circle cx={p.x} cy={p.y} r={6} fill={p.route === 'A' ? RUST : BLUE} />
            <text x={p.x} y={152} fontSize="10" fill="currentColor" textAnchor="middle">{i + 1}</text>
          </g>
        ))}
        {right.map((p, i) => (
          <g key={`r${i}`}>
            <line x1={p.x} y1={p.ya} x2={p.x} y2={p.yb} stroke="currentColor" strokeWidth={1.5} opacity={0.6} />
            <circle cx={p.x} cy={p.ya} r={6} fill={RUST} />
            <circle cx={p.x} cy={p.yb} r={6} fill={BLUE} />
            <text x={p.x} y={152} fontSize="10" fill="currentColor" textAnchor="middle">{i + 1}</text>
          </g>
        ))}
        <line x1={180} y1={20} x2={180} y2={140} stroke="currentColor" opacity={0.25} />
        <circle cx={34} cy={164} r={4} fill={RUST} />
        <text x={42} y={167} fontSize="10" fill="currentColor">route A</text>
        <circle cx={104} cy={164} r={4} fill={BLUE} />
        <text x={112} y={167} fontSize="10" fill="currentColor">route B</text>
      </svg>
    </Figure>
  );
}

/** 5. The judge as an instrument with its own error. */
export function JudgeInstrument() {
  const sens = JUDGE.print.sensitivity;
  const spec = JUDGE.print.specificity;
  const W = 260;
  const rows = [
    { label: '100 pages with a real error', a: Math.round(sens * 100), aLabel: 'flagged', b: Math.round((1 - sens) * 100), bLabel: 'missed', aColor: SAGE, bColor: RED },
    { label: '100 clean pages', a: Math.round(spec * 100), aLabel: 'passed', b: Math.round((1 - spec) * 100), bLabel: 'false alarm', aColor: SAGE, bColor: GOLD },
  ];
  return (
    <Figure
      title="The judge is an instrument, and it has its own error"
      caption={`Opus reading printed pages against the image, scored against human transcriptions (#7880): it catches ${Math.round(sens * 100)} of 100 real errors and raises a false alarm on ${Math.round((1 - spec) * 100)} of 100 clean pages. On manuscripts its agreement with gold is much lower (κ ${JUDGE.manuscript.kappa}), and it rates text written by Opus higher (+${JUDGE.manuscript.selfPreference}, 95% ${JUDGE.manuscript.selfPreferenceCi[0]}–${JUDGE.manuscript.selfPreferenceCi[1]}).`}
    >
      <svg viewBox="0 0 360 120" width="100%" role="img" aria-label="Judge sensitivity and specificity on print">
        {rows.map((r, i) => {
          const y = i * 56 + 4;
          const aw = (r.a / 100) * W;
          const bw = (r.b / 100) * W;
          return (
            <g key={r.label}>
              <text x={0} y={y + 10} fontSize="11" fill="currentColor" fontWeight={600}>{r.label}</text>
              <rect x={0} y={y + 16} width={aw} height={16} fill={r.aColor} opacity={0.6} />
              <rect x={aw} y={y + 16} width={bw} height={16} fill={r.bColor} />
              <text x={4} y={y + 28} fontSize="10" fill="currentColor">{r.a} {r.aLabel}</text>
              <text x={aw + bw + 4} y={y + 28} fontSize="10" fill="currentColor">{r.b} {r.bLabel}</text>
            </g>
          );
        })}
      </svg>
    </Figure>
  );
}

/** 6. Screen, then confirm, then keep testing (schematic of the process; status from the paper and #1380, #1381). */
export function Pipeline() {
  const steps = [
    { name: 'Screen', n: '10 to 60 pages, every plausible route', status: 'by hand in job briefs today (#1380)', built: true },
    { name: 'Paired test', n: 'the top two or three, same pages, 10 books or more', status: 'running (paired-arm-judge)', built: true },
    { name: 'Confirm on fresh books', n: 'the winner again, on books it has not seen', status: 'required before a switch; run for Latin print, PR #8000', built: true },
    { name: 'Ship', n: 'the routing row moves', status: 'through current.json', built: true },
    { name: 'Keep testing', n: 'a small random share of new pages to a challenger', status: 'planned (#1381); today only served routes are sampled', built: false },
  ];
  const rowH = 58;
  return (
    <Figure
      title="Screen small, confirm, then keep testing"
      caption="The order a new route goes through. Solid boxes run today; the dashed box is planned. Cheap rounds prune the field; the confirmation guards against picking a lucky winner; the last step catches a change when a model updates."
    >
      <svg viewBox={`0 0 360 ${steps.length * rowH}`} width="100%" role="img" aria-label="Testing pipeline">
        {steps.map((s, i) => {
          const y = i * rowH;
          const inset = i * 10;
          return (
            <g key={s.name}>
              <rect x={inset} y={y + 2} width={360 - 2 * inset} height={rowH - 10} rx={4}
                fill={s.built ? BLUE : 'none'} fillOpacity={s.built ? 0.12 : 0}
                stroke={s.built ? BLUE : 'currentColor'} strokeDasharray={s.built ? undefined : '4 3'} />
              <text x={inset + 8} y={y + 17} fontSize="11" fill="currentColor" fontWeight={600}>{s.name}</text>
              <text x={inset + 8} y={y + 31} fontSize="9.5" fill="currentColor" opacity={0.8}>{s.n}</text>
              <text x={inset + 8} y={y + 43} fontSize="9.5" fill="currentColor" opacity={0.65}>{s.status}</text>
            </g>
          );
        })}
      </svg>
    </Figure>
  );
}

/** 7. The map of cells: pages waiting, by what decided the cell. */
export function CellMap() {
  const order: CellKind[] = ['rule', 'edition', 'person', 'default', 'hold'];
  const colors: Record<CellKind, string> = { rule: BLUE, edition: SAGE, person: GOLD, default: 'currentColor', hold: RED };
  const total = order.reduce((a, k) => a + CELL_MAP[k].pages, 0);
  const cells = order.reduce((a, k) => a + CELL_MAP[k].cells, 0);
  let x = 0;
  const segs = order.map((k) => {
    const w = (CELL_MAP[k].pages / total) * 360;
    const s = { k, x, w };
    x += w;
    return s;
  });
  const millions = (n: number) => (n / 1e6).toFixed(2);
  return (
    <Figure
      title="The map of cells"
      caption={`All ${cells} cells of the newest committed build (2026-11-29-correction-cells-1359), sized by pages waiting (${millions(total)}M). A cell is one kind of page: language, the text we already hold, and print or manuscript.`}
    >
      <svg viewBox={`0 0 360 ${36 + order.length * 18}`} width="100%" role="img" aria-label="Cells by what decided them">
        {segs.map((s) => (
          <rect key={s.k} x={s.x} y={0} width={Math.max(s.w - 1, 0.5)} height={22} fill={colors[s.k]}
            opacity={s.k === 'default' ? 0.3 : 0.7} />
        ))}
        {order.map((k, i) => (
          <g key={k}>
            <rect x={0} y={34 + i * 18} width={10} height={10} fill={colors[k]} opacity={k === 'default' ? 0.3 : 0.7} />
            <text x={16} y={43 + i * 18} fontSize="10.5" fill="currentColor">
              {CELL_MAP[k].label}: {CELL_MAP[k].cells} cells, {millions(CELL_MAP[k].pages)}M pages
            </text>
          </g>
        ))}
      </svg>
    </Figure>
  );
}
