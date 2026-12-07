// Server-rendered SVG charts for /articles/how-many-translated-into-english.
// Every figure is from the translation-gap census paper (docs/translation-gap-census-paper/
// paper-draft.md, v1.1, 2026-11-25), whose ledger.json pairs each number with its source file.
// Palette reused from /articles/how-much-in-english (validated there with the
// dataviz skill's validate_palette.js): blue = the estimate, amber = a marked row.
const SL = '#b45309';
const ELSEWHERE = '#1d6fb8';
const INK = 'currentColor';

type Range = { label: string; low: number; high: number; mid?: number; note?: string; marked?: boolean };

const fmt = (n: number) => n.toLocaleString('en-GB');

// Horizontal range bars on one linear axis, with an optional amber tick per row.
function RangeBars({ title, rows, max, labelWidth = 120, unit = '' }: {
  title: string; rows: Range[]; max: number; labelWidth?: number; unit?: string;
}) {
  const span = (r: Range) =>
    `${r.mid != null ? `${fmt(r.mid)}${unit} (` : ''}${fmt(r.low)}${unit} to ${fmt(r.high)}${unit}${r.mid != null ? ')' : ''}`;
  const row = 36, top = 8, width = 440, plot = width - labelWidth - 16;
  const h = top + rows.length * row + 22;
  const x = (v: number) => labelWidth + (v / max) * plot;
  const ticks = [0, max / 2, max];
  return (
    <figure className="m-0 max-w-xl">
      <figcaption className="font-body text-sm text-stone-700 font-medium mb-2">{title}</figcaption>
      <svg viewBox={`0 0 ${width} ${h}`} className="w-full h-auto text-stone-600" role="img" aria-label={title}>
        {ticks.map((t) => (
          <g key={t}>
            <line x1={x(t)} x2={x(t)} y1={top} y2={h - 18} stroke="currentColor" strokeOpacity={0.15} />
            <text x={x(t)} y={h - 5} textAnchor={t === 0 ? 'start' : t === max ? 'end' : 'middle'} fontSize="10" fill={INK} className="font-body">{fmt(t)}{unit}</text>
          </g>
        ))}
        {rows.map((r, i) => {
          const y = top + i * row;
          const w = Math.max(3, x(r.high) - x(r.low));
          const tip = `${r.label}: ${span(r)}${r.note ? `, ${r.note}` : ''}`;
          return (
            <g key={r.label}>
              <title>{tip}</title>
              <rect x={0} y={y} width={width} height={row} fill="transparent" />
              <text x={labelWidth - 8} y={y + 15} textAnchor="end" fontSize="12" fill={INK} className="font-body">{r.label}</text>
              <rect x={x(r.low)} y={y + 6} width={w} height={12} rx={3} fill={r.marked ? SL : ELSEWHERE} />
              {r.mid != null && (
                <rect x={x(r.mid) - 1} y={y + 3} width={2} height={18} rx={1} fill={INK} />
              )}
              <text x={labelWidth} y={y + 32} fontSize="11" fill={INK} className="font-body" opacity={0.75}>
                {span(r)}
              </text>
            </g>
          );
        })}
      </svg>
    </figure>
  );
}

// Works printed 1400-1700, composed in the language, with an English translation of
// the whole or a substantial part (origin N). Paper §4.4: capture-adjusted, split-corrected,
// newspaper issues out of the frames; 95% intervals. Latin is the 1480-1620 window's
// rate (#832, Opus chain) applied to print 1400-1700.
const BY_LANGUAGE: Range[] = [
  { label: 'Latin', mid: 4248, low: 2802, high: 5821, note: 'of 266,593 works' },
  { label: 'French', mid: 2189, low: 1324, high: 3181, note: 'of 95,806 works' },
  { label: 'German', mid: 973, low: 258, high: 2360, note: 'of 144,823 works' },
  { label: 'Italian', mid: 601, low: 272, high: 989, note: 'of 64,620 works' },
  { label: 'Dutch', mid: 593, low: 250, high: 1135, note: 'of 47,223 works' },
  { label: 'Spanish', mid: 328, low: 146, high: 579, note: 'of 58,505 works' },
];

export function ByLanguageChart() {
  return (
    <div className="my-8">
      <RangeBars title="Works printed 1400 to 1700, written in the language, that exist in English" rows={BY_LANGUAGE} max={6000} />
      <p className="font-body text-sm text-stone-500 mt-3">
        Each bar is a 95% interval; the dark tick is the estimate. Latin: 2,000 works searched
        (November 2026). Other languages: 1,000 works searched each. Counted in works, with
        newspaper issues left out, and only works first written in that language.
      </p>
    </div>
  );
}

// The June 1,000 Latin works re-scored step by step, against the November 2,000 (paper §4.2.1).
// Share of Renaissance-composed clusters in the 1480-1620 window found translated.
const LATIN_SHARE: Range[] = [
  { label: 'June, first count', mid: 6.72, low: 4.89, high: 8.78 },
  { label: 'June, rechecked', mid: 4.51, low: 3.0, high: 6.07 },
  { label: 'November sample', mid: 2.91, low: 2.13, high: 3.77, marked: true },
];

export function LatinShareChart() {
  return (
    <div className="my-8">
      <RangeBars title="Renaissance Latin works in English, per cent: one sample recounted, and a new one" rows={LATIN_SHARE} max={10} labelWidth={136} unit="%" />
      <p className="font-body text-sm text-stone-500 mt-3">
        &ldquo;Rechecked&rdquo;: every positive opened at its source by a third model, and kept only if
        the work was written in Latin in the 1400s to 1600s. The November sample, read the same way,
        is the figure used in this article. Shares of title clusters in books first printed 1480 to 1620.
      </p>
    </div>
  );
}
