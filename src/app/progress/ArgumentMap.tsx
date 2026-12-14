// The map at the top of /progress (#2113): one row per question, one dot per passage at its year, each dot a link to
// the passage below. Filled dots make the claim; rings argue against it. Ancient and medieval passages sit in a
// compressed band at the left, so the 1550-1810 stretch, where the claims were argued, gets the width.
// Server-rendered SVG; the native <title> is the hover text, and the passages below are the table view.
import { QUESTIONS, passagesFor, passageAnchor, type ShownPassage } from './sourcebook';

const W = 640;
const LABEL_H = 22;   // question title above each track
const TRACK_H = 34;   // room for a dot and one stacked dot above and below
const AXIS_H = 26;
const R = 5.5;
const HIT = 11;

/** The year a passage is placed at: "c. 700 BCE" -> -700, "written 1647–1651" -> 1647, "8 February 1780" -> 1780. */
function yearOf(p: ShownPassage): number {
  const nums = (p.year.match(/\d+/g) ?? []).map(Number);
  const n = nums.find((x) => x >= 100) ?? nums[0] ?? p.sort;
  return /BCE/.test(p.year) ? -n : n;
}

// Piecewise scale: a compressed early band, a break, then 1550-1810 linear.
const EARLY: [number, number][] = [[-700, 0], [0, 0.06], [1100, 0.12], [1200, 0.15]];
const BREAK_AT = 0.185;
const MAIN_FROM = 0.21;
const MAIN: [number, number] = [1550, 1810];
function x(year: number): number {
  let f: number;
  if (year < 1500) {
    const pts = EARLY;
    if (year <= pts[0][0]) f = pts[0][1];
    else {
      const i = pts.findIndex(([y]) => y >= year);
      const [y0, f0] = pts[Math.max(0, (i === -1 ? pts.length : i) - 1)];
      const [y1, f1] = pts[i === -1 ? pts.length - 1 : i];
      f = y1 === y0 ? f1 : f0 + ((Math.min(year, y1) - y0) / (y1 - y0)) * (f1 - f0);
    }
  } else {
    f = MAIN_FROM + ((year - MAIN[0]) / (MAIN[1] - MAIN[0])) * (1 - MAIN_FROM);
  }
  return R + 2 + f * (W - 2 * (R + 2));
}

/** Dots closer than this share a lane only if they do not touch; otherwise they step above or below. */
function lanes(xs: number[]): number[] {
  const last: Record<number, number> = {};
  return xs.map((px) => {
    for (const lane of [0, -1, 1]) {
      if (last[lane] === undefined || px - last[lane] >= 2 * R + 3) { last[lane] = px; return lane; }
    }
    last[0] = px;
    return 0;
  });
}

/** The name under a dot: the surname, or the whole name when it is one word or a body ("Parliament"). */
function shortName(author: string): string {
  if (/^Parliament/.test(author)) return 'Parliament';
  const parts = author.replace(/,.*$/, '').split(' ');
  return parts[parts.length - 1];
}
/** Each dot's name, on the first of up to three lines where it touches no other name. Opponents are placed first, so a
 *  crowded stretch never hides the one passage that argues against; a name with no room is left to the hover text.
 *  A name repeated in the row (Bacon, Priestley) shows once. */
const NAME_LINES = 3;
function names(dots: { p: ShownPassage; px: number }[]): ({ text: string; line: number } | null)[] {
  const taken: [number, number][][] = Array.from({ length: NAME_LINES }, () => []);
  const seen = new Set<string>();
  const out: ({ text: string; line: number } | null)[] = dots.map(() => null);
  const order = dots.map((_, i) => i).sort((a, b) => Number(dots[b].p.against) - Number(dots[a].p.against) || a - b);
  for (const i of order) {
    const n = shortName(dots[i].p.author);
    if (seen.has(n)) continue;
    const w = n.length * 6;
    const span: [number, number] = [dots[i].px - w / 2 - 3, dots[i].px + w / 2 + 3];
    const line = taken.findIndex((ls) => ls.every(([a, b]) => span[1] <= a || span[0] >= b));
    if (line === -1) continue;
    taken[line].push(span);
    seen.add(n);
    out[i] = { text: n, line };
  }
  return out;
}

const TICKS = [1550, 1600, 1650, 1700, 1750, 1800];

export default function ArgumentMap() {
  const rows = QUESTIONS.map((q) => {
    const ps = passagesFor(q.q).map((p) => ({ p, px: x(yearOf(p)) })).sort((a, b) => a.px - b.px);
    const ln = lanes(ps.map((d) => d.px));
    const nm = names(ps);
    const lines = Math.max(0, ...nm.map((n) => (n ? n.line + 1 : 0)));
    return { q, dots: ps.map((d, i) => ({ ...d, lane: ln[i], name: nm[i] })), height: LABEL_H + TRACK_H + lines * 12 + 10 };
  });
  const tops = rows.map((_, i) => rows.slice(0, i).reduce((sum, r) => sum + r.height, 0));
  const H = tops[tops.length - 1] + rows[rows.length - 1].height + AXIS_H;
  const breakX = R + 2 + BREAK_AT * (W - 2 * (R + 2));

  return (
    <figure className="not-prose">
      {/* On a phone the map keeps a readable size and scrolls sideways rather than shrinking its names to 6px. */}
      <div className="overflow-x-auto -mx-4 px-4 sm:mx-0 sm:px-0">
      <svg viewBox={`0 0 ${W} ${H}`} width="100%" role="group" aria-label="The passages on this page by question and year" className="block overflow-visible font-body" style={{ minWidth: 600 }}>
        {rows.map(({ q, dots }, i) => {
          const top = tops[i];
          const cy = top + LABEL_H + TRACK_H / 2;
          return (
            <g key={q.id}>
              <rect x={0} y={top + LABEL_H} width={breakX - 4} height={TRACK_H} style={{ fill: 'var(--border-light)', opacity: 0.35 }} rx={4} />
              {TICKS.map((t) => (
                <line key={t} x1={x(t)} x2={x(t)} y1={top + LABEL_H} y2={top + LABEL_H + TRACK_H} style={{ stroke: 'var(--border-light)' }} strokeWidth={1} />
              ))}
              <a href={`#${q.id}`} style={{ textDecoration: 'none' }}>
                <text x={0} y={top + 15} style={{ fill: 'var(--text-secondary)' }} fontSize={13}>
                  <tspan style={{ fill: 'var(--text-muted)' }}>{q.q}. </tspan>{q.title}
                </text>
              </a>
              <line x1={0} x2={W} y1={cy} y2={cy} style={{ stroke: 'var(--border-medium)' }} strokeWidth={1} />
              {dots.map(({ p, px, lane, name }) => {
                const cyy = cy + lane * (2 * R + 1);
                return (
                  <a key={passageAnchor(p)} href={`#${passageAnchor(p)}`} style={{ textDecoration: 'none' }} aria-label={`${p.author}, ${p.work}, ${p.year}${p.against ? ' (against)' : ''}: ${p.claim}`}>
                    <title>{`${p.author}, ${p.work}, ${p.year}${p.against ? ' (against)' : ''}\n${p.claim}`}</title>
                    <circle cx={px} cy={cyy} r={HIT} fill="transparent" />
                    <circle
                      cx={px} cy={cyy} r={R}
                      strokeWidth={2}
                      style={p.against
                        ? { fill: 'var(--bg-cream)', stroke: 'var(--accent-rust)' }
                        : { fill: 'var(--accent-rust)', stroke: 'var(--bg-cream)' }}
                    />
                    {name && (
                      <text x={px} y={top + LABEL_H + TRACK_H + 9 + name.line * 12} textAnchor="middle" fontSize={10.5} style={{ fill: 'var(--text-muted)' }}>{name.text}</text>
                    )}
                  </a>
                );
              })}
            </g>
          );
        })}
        <g style={{ fill: 'var(--text-muted)' }} fontSize={12}>
          <text x={(breakX - 4) / 2} y={H - 8} textAnchor="middle">before 1500</text>
          {TICKS.map((t) => <text key={t} x={x(t)} y={H - 8} textAnchor="middle">{t}</text>)}
        </g>
      </svg>
      </div>
      <figcaption className="font-body text-sm mt-3 flex flex-wrap gap-x-5 gap-y-1" style={{ color: 'var(--text-muted)' }}>
        <span className="inline-flex items-center gap-1.5">
          <svg width="12" height="12" aria-hidden="true"><circle cx="6" cy="6" r="5" style={{ fill: 'var(--accent-rust)' }} /></svg>
          makes the claim
        </span>
        <span className="inline-flex items-center gap-1.5">
          <svg width="12" height="12" aria-hidden="true"><circle cx="6" cy="6" r="4.5" strokeWidth="2" style={{ fill: 'none', stroke: 'var(--accent-rust)' }} /></svg>
          argues against it
        </span>
        <span>Each dot is a passage below: point at one for its claim, or follow it.</span>
      </figcaption>
    </figure>
  );
}
