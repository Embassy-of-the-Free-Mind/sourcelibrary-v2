/**
 * Charts for /admin/quality/sample (v3#550), in the form of the 2026-11-19 slides: one row per domain with a dot for the
 * share and a band for its 95% interval, n at the right; one stacked bar for the verdicts; the headline over time with
 * its band. Plain divs and inline SVG, no hooks, so the client view can use them; colours and type are /admin/quality's
 * theme variables (QualityUi THEME); no new design primitive. Every value comes from ops_reports/quality-sample.
 */
import type { ReactNode } from 'react';
import type { Domain, Share, Verdicts } from '@/lib/quality-sample-report';

export const pc = (v: number | null | undefined, d = 0) => (v == null ? '–' : `${(100 * v).toFixed(d)}%`);
export const ciText = (s: Share) => (s.ci ? `${pc(s.ci[0])}–${pc(s.ci[1])}` : 'no interval');
const short = (iso: string) => new Date(iso).toLocaleString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });

/** The three kinds of finding, as a small line under a row's share (books can carry more than one kind). */
export function KindSplit({ d }: { d: Domain }) {
  return (
    <span className="text-[11px] q-muted tabular-nums">
      any serious error, by kind: transcription {pc(d.ocr.est)} · English {pc(d.english.est)} · page break or wrong leaf {pc(d.break.est)}
    </span>
  );
}

/**
 * One domain row: label, a track with the 95% band and a dot at the share, the share, then n. A row whose effective n
 * is under the indicative floor is greyed, and a row whose effective n is well under n says so beneath it. onClick makes the row a button (the language drill-down).
 */
export function ShareRow({ label, d, metric = 'fix', onClick, open, sub }: {
  label: string; d: Domain; metric?: 'fix' | 'serious'; onClick?: () => void; open?: boolean; sub?: ReactNode;
}) {
  const s = d[metric];
  const muted = d.indicative;
  // Fable review M6: a row whose weights are uneven stands on fewer books than it read; say how many.
  const lowEff = d.n_eff != null && d.n_eff < 0.8 * d.n;
  const body = (
    <>
      <span className="truncate text-left" title={label}>
        {onClick && <span aria-hidden className="q-muted text-xs mr-1">{open ? '▾' : '▸'}</span>}
        {label}
      </span>
      <span className="relative h-3 rounded-sm" style={{ background: 'var(--q-grid)' }} aria-hidden>
        {s.ci && (
          <span className="absolute top-0 bottom-0 rounded-sm" style={{ left: `${100 * s.ci[0]}%`, width: `${Math.max(0.5, 100 * (s.ci[1] - s.ci[0]))}%`, background: muted ? 'var(--q-border)' : 'var(--q-s2)', opacity: muted ? 1 : 0.45 }} />
        )}
        {s.est != null && (
          <span className="absolute top-1/2 h-3 w-3 -translate-x-1/2 -translate-y-1/2 rounded-full" style={{ left: `${100 * s.est}%`, background: muted ? 'var(--q-surface)' : 'var(--q-bad)', border: `1.5px solid ${muted ? 'var(--q-muted)' : 'var(--q-bad)'}` }} />
        )}
      </span>
      <span className="text-right font-semibold tabular-nums">{pc(s.est)}</span>
      <span className="text-right q-muted tabular-nums">{d.n}</span>
    </>
  );
  const title = `${label}: ${pc(s.est, 1)}, 95% ${ciText(s)} (${s.ci_method ?? 'bootstrap'}), ${s.k} of ${d.n} books, effective n ${d.n_eff}${d.deff ? `, design effect ${d.deff}` : ''}${muted ? ', indicative' : ''}`;
  const grid = 'grid items-center gap-x-3 grid-cols-[minmax(5.5rem,9rem)_1fr_2.75rem_2.25rem] sm:grid-cols-[minmax(7rem,12rem)_1fr_3rem_2.5rem]';
  return (
    <div className="grid gap-0.5" style={muted ? { color: 'var(--q-muted)' } : undefined}>
      {onClick ? (
        <button type="button" onClick={onClick} aria-expanded={open} title={title} className={`${grid} w-full text-sm py-0.5 rounded hover:bg-[var(--q-grid)] cursor-pointer`}>{body}</button>
      ) : (
        <div className={`${grid} text-sm py-0.5`} title={title}>{body}</div>
      )}
      {(sub || lowEff) && (
        <div className={grid}><span /><span className="col-span-3 leading-tight">
          {lowEff && <span className="text-xs q-muted tabular-nums">effective n {d.n_eff} (weights uneven){sub ? ' · ' : ''}</span>}
          {sub}
        </span></div>
      )}
    </div>
  );
}

const DOT_GRID = 'grid items-center gap-x-3 grid-cols-[minmax(5.5rem,9rem)_1fr_2.75rem_2.25rem] sm:grid-cols-[minmax(7rem,12rem)_1fr_3rem_2.5rem]';

/**
 * The same dot-and-interval row as ShareRow, for any share (v3 #581: a model's share of judged pages with a serious
 * error in one cell). muted greys a row under the floor.
 */
export function DotRow({ label, est, ci, n, muted, title }: { label: string; est: number | null; ci: [number, number] | null; n: number; muted?: boolean; title?: string }) {
  return (
    <div className={`${DOT_GRID} text-sm py-0.5`} title={title} style={muted ? { color: 'var(--q-muted)' } : undefined}>
      <span className="truncate text-left" title={label}>{label}</span>
      <span className="relative h-3 rounded-sm" style={{ background: 'var(--q-grid)' }} aria-hidden>
        {ci && <span className="absolute top-0 bottom-0 rounded-sm" style={{ left: `${100 * ci[0]}%`, width: `${Math.max(0.5, 100 * (ci[1] - ci[0]))}%`, background: muted ? 'var(--q-border)' : 'var(--q-s2)', opacity: muted ? 1 : 0.45 }} />}
        {est != null && <span className="absolute top-1/2 h-3 w-3 -translate-x-1/2 -translate-y-1/2 rounded-full" style={{ left: `${100 * est}%`, background: muted ? 'var(--q-surface)' : 'var(--q-bad)', border: `1.5px solid ${muted ? 'var(--q-muted)' : 'var(--q-bad)'}` }} />}
      </span>
      <span className="text-right font-semibold tabular-nums">{pc(est)}</span>
      <span className="text-right q-muted tabular-nums">{n}</span>
    </div>
  );
}

/** Column heads for a block of DotRows. */
export function DotRowsHead({ label, n = 'books' }: { label: string; n?: string }) {
  return (
    <div className={`${DOT_GRID} items-end text-xs q-muted`}>
      <span className="font-semibold truncate" style={{ color: 'var(--q-text)' }} title={label}>{label}</span>
      <span className="flex justify-between tabular-nums"><span>0%</span><span>50%</span><span>100%</span></span>
      <span className="text-right">pages</span>
      <span className="text-right">{n}</span>
    </div>
  );
}

/** Column heads for a block of ShareRows. */
export function ShareRowsHead({ label }: { label: string }) {
  return (
    <div className="grid items-end gap-x-3 grid-cols-[minmax(5.5rem,9rem)_1fr_2.75rem_2.25rem] sm:grid-cols-[minmax(7rem,12rem)_1fr_3rem_2.5rem] text-xs q-muted">
      <span className="font-semibold" style={{ color: 'var(--q-text)' }}>{label}</span>
      <span className="flex justify-between tabular-nums"><span>0%</span><span>50%</span><span>100%</span></span>
      <span className="text-right">share</span>
      <span className="text-right">books</span>
    </div>
  );
}

const VERDICT_STYLE: { key: keyof Verdicts; label: string; color: string }[] = [
  { key: 'show', label: 'No serious error found', color: 'var(--q-good)' },
  { key: 'caveat', label: 'A serious error, transcription still usable', color: 'var(--q-warn)' },
  { key: 'fix', label: 'A page to fix: transcription scored 2 of 5 or lower, or another leaf’s text', color: 'var(--q-bad)' },
];

/** The verdict distribution as one stacked bar, with a legend of shares. */
export function VerdictBar({ v }: { v: Verdicts }) {
  return (
    <div className="grid gap-2">
      <div className="flex h-6 w-full overflow-hidden rounded" role="img" aria-label={VERDICT_STYLE.map(s => `${s.label} ${pc(v[s.key])}`).join(', ')}>
        {VERDICT_STYLE.map(s => (v[s.key] ?? 0) > 0 && <span key={s.key} style={{ width: `${100 * (v[s.key] ?? 0)}%`, background: s.color }} />)}
      </div>
      <ul className="grid gap-1 text-sm">
        {VERDICT_STYLE.map(s => (
          <li key={s.key} className="flex items-center gap-2">
            <span aria-hidden className="inline-block h-3 w-3 shrink-0 rounded-sm" style={{ background: s.color }} />
            <span className="flex-1">{s.label}</span>
            <span className="font-semibold tabular-nums">{pc(v[s.key])}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

export interface TimePoint { at: string; n: number; share: Share }

/**
 * The headline over time on a date axis: line, 95% band, the books behind each point printed under it, and a dashed
 * marker where the method version changes.
 */
export function HeadlineOverTime({ points, label, markers = [] }: { points: TimePoint[]; label: string; markers?: { at: string; label: string }[] }) {
  const W = 720, H = 250, PL = 44, PR = 16, PT = 14, PB = 48;
  const IW = W - PL - PR, IH = H - PT - PB;
  const pts = points.filter(p => p.share.est != null);
  if (!pts.length) return <p className="text-sm q-muted">No points in this window yet.</p>;
  const ts = pts.map(p => +new Date(p.at));
  const t0 = Math.min(...ts, ...markers.map(m => +new Date(m.at))), t1 = Math.max(...ts);
  const x = (t: number) => PL + (t1 === t0 ? IW / 2 : ((t - t0) / (t1 - t0)) * IW);
  const y = (v: number) => PT + IH - v * IH;
  const line = pts.map((p, i) => `${x(ts[i])},${y(p.share.est!)}`).join(' ');
  const band = pts.every(p => p.share.ci)
    ? [...pts.map((p, i) => `${x(ts[i])},${y(p.share.ci![1])}`), ...pts.map((p, i) => `${x(ts[i])},${y(p.share.ci![0])}`).reverse()].join(' ')
    : '';
  const every = Math.max(1, Math.ceil(pts.length / 7));
  return (
    <div className="q-card px-2 py-2 overflow-x-auto">
      <svg viewBox={`0 0 ${W} ${H}`} width="100%" role="img" aria-label={label} style={{ minWidth: 320 }}>
        {[0, 0.25, 0.5, 0.75, 1].map(t => (
          <g key={t}>
            <line x1={PL} x2={W - PR} y1={y(t)} y2={y(t)} stroke="var(--q-grid)" strokeWidth={1} />
            <text x={PL - 6} y={y(t) + 4} textAnchor="end" fontSize={11} fill="var(--q-muted)">{Math.round(t * 100)}%</text>
          </g>
        ))}
        {markers.map(m => (
          <g key={m.at}>
            <line x1={x(+new Date(m.at))} x2={x(+new Date(m.at))} y1={PT} y2={PT + IH} stroke="var(--q-muted)" strokeDasharray="4 3" />
            <text x={x(+new Date(m.at)) + 4} y={PT + 10} fontSize={10} fill="var(--q-muted)">{m.label}</text>
          </g>
        ))}
        {band && <polygon points={band} fill="var(--q-s2)" opacity={0.25} />}
        {pts.length > 1 && <polyline points={line} fill="none" stroke="var(--q-bad)" strokeWidth={2} />}
        {pts.map((p, i) => (
          <g key={p.at}>
            <title>{`${short(p.at)}: ${pc(p.share.est, 1)} (95% ${ciText(p.share)}), ${p.n} books`}</title>
            <circle cx={x(ts[i])} cy={y(p.share.est!)} r={4} fill="var(--q-bad)" />
            {(i % every === 0 || i === pts.length - 1) && (
              <>
                <text x={x(ts[i])} y={H - 26} textAnchor="middle" fontSize={11} fill="var(--q-muted)">{short(p.at)}</text>
                <text x={x(ts[i])} y={H - 10} textAnchor="middle" fontSize={10} fill="var(--q-muted)">n={p.n}</text>
              </>
            )}
          </g>
        ))}
      </svg>
    </div>
  );
}
