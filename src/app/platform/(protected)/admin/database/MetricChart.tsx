'use client';

/**
 * One metric over time, one line per replica-set member (v3 #833), or one band per kind of operation stacked into
 * a total (`stacked`, v3 #1469), with an optional dashed `overlay` line drawn over the stack (the primary's share),
 * a log scale for ratios that span decades, and a dashed threshold line (Atlas's 1000:1 query-targeting warning).
 *
 * A line breaks where a reading is missing: a null point is a member that did
 * not answer or a counter that restarted, and joining across it would draw a
 * value nobody measured. Move the pointer (or focus the chart and use the
 * arrow keys) for every member's value at one time. Each member's value at the
 * newest point is printed in the legend (a dash when it has no reading now), and the members table on the page repeats
 * the current readings, so nothing is reachable by hover alone.
 */
import { useState } from 'react';
import { formatValue } from '@/lib/db-metrics';

export interface ChartSeries {
  /** The legend label: a member's name, or a kind of operation. */
  member: string;
  color: string;
  points: Array<[number, number | null]>;
  /** Drawn as a dashed line over the stack, not stacked (stacked charts only). */
  overlay?: boolean;
}

const W = 520;
const H = 170;
const M = { left: 46, right: 12, top: 10, bottom: 24 };
const INK = { primary: '#e6edf3', secondary: '#c9d1d9', muted: '#8b949e', grid: '#21262d', surface: '#161b22', border: '#30363d', warn: '#d29922' };

function niceMax(v: number): number {
  if (!(v > 0)) return 1;
  const pow = 10 ** Math.floor(Math.log10(v));
  const n = v / pow;
  return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10) * pow;
}

const two = (n: number) => String(n).padStart(2, '0');
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
function formatTime(t: number, withDate: boolean): string {
  const d = new Date(t);
  const clock = `${two(d.getUTCHours())}:${two(d.getUTCMinutes())}`;
  return withDate ? `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${clock}` : clock;
}

export default function MetricChart({
  title, unit, note, series, fixedMax, fixedMin, stacked, log, threshold,
}: {
  title: string;
  unit: string;
  note: string;
  series: ChartSeries[];
  /** A fixed top of the scale (100 for a percentage); otherwise the scale fits the data. */
  fixedMax?: number;
  /** A fixed bottom of a linear scale, for a percentage that lives near the top (a cache hit ratio); readings below it sit on the floor. */
  fixedMin?: number;
  /** Series (other than overlays) are bands stacked into a total; the legend and tooltip add a total line. */
  stacked?: boolean;
  /** A log scale, powers of ten; for values that span decades (a ratio of 2 and one of 5,000). */
  log?: boolean;
  /** A dashed line at this value, labelled. */
  threshold?: { value: number; label: string };
}) {
  const [hover, setHover] = useState<number | null>(null);

  const times = series[0]?.points.map((p) => p[0]) ?? [];
  const bands = stacked ? series.filter((s) => !s.overlay) : [];
  // Stacked: each band's top edge is the running total, and a missing reading in any band breaks the whole stack
  // there (a total that silently leaves one kind out would read as a dip).
  const tops: Array<Array<number | null>> = [];
  if (stacked) {
    for (let b = 0; b < bands.length; b++) {
      tops.push(times.map((_, i) => {
        if (bands.some((s) => s.points[i]?.[1] == null)) return null;
        return (b ? (tops[b - 1][i] as number) : 0) + (bands[b].points[i][1] as number);
      }));
    }
  }
  const total = (i: number) => (tops.length ? tops[tops.length - 1][i] : null);
  const values = [
    ...(stacked ? tops.flat() : []),
    ...series.filter((s) => !stacked || s.overlay).flatMap((s) => s.points.map((p) => p[1])),
    ...(stacked ? [] : series.flatMap((s) => s.points.map((p) => p[1]))),
  ].filter((v): v is number => v != null);
  const hasData = values.length > 0 && times.length > 1;
  const t0 = times[0] ?? 0;
  const t1 = times[times.length - 1] ?? 1;
  const span = Math.max(1, t1 - t0);
  const longRange = span > 26 * 3600 * 1000;
  const dataMax = Math.max(0, ...values, threshold?.value ?? 0);
  const positive = values.filter((v) => v > 0);
  const logMin = 10 ** Math.floor(Math.log10(Math.max(1e-3, Math.min(...(positive.length ? positive : [1])))));
  const logMax = 10 ** Math.ceil(Math.log10(Math.max(logMin * 10, dataMax)));
  const yMax = log ? logMax : (fixedMax ?? niceMax(dataMax));
  const yMin = !log && fixedMin != null && fixedMin < yMax ? fixedMin : 0;
  const x = (t: number) => M.left + ((t - t0) / span) * (W - M.left - M.right);
  const plotH = H - M.top - M.bottom;
  const y = log
    ? (v: number) => H - M.bottom - ((Math.log10(Math.min(Math.max(v, logMin), logMax)) - Math.log10(logMin)) / (Math.log10(logMax) - Math.log10(logMin))) * plotH
    : (v: number) => H - M.bottom - ((Math.min(Math.max(v, yMin), yMax) - yMin) / (yMax - yMin)) * plotH;

  const path = (points: ChartSeries['points']) => {
    let d = '';
    let pen = false;
    for (const [t, v] of points) {
      if (v == null) { pen = false; continue; }
      d += `${pen ? 'L' : 'M'}${x(t).toFixed(1)},${y(v).toFixed(1)}`;
      pen = true;
    }
    return d;
  };
  // A reading with no neighbour on either side draws no line segment: mark it with a dot.
  const lonely = (points: ChartSeries['points']) =>
    points.filter(([, v], i) => v != null && points[i - 1]?.[1] == null && points[i + 1]?.[1] == null);

  // The newest point, not the newest reading: a member that is down now shows "–", never its last good value.
  const last = (points: ChartSeries['points']) => points[points.length - 1]?.[1] ?? null;

  const nearest = (clientX: number, box: DOMRect) => {
    const px = ((clientX - box.left) / box.width) * W;
    const t = t0 + ((px - M.left) / (W - M.left - M.right)) * span;
    let best = 0;
    for (let i = 1; i < times.length; i++) if (Math.abs(times[i] - t) < Math.abs(times[best] - t)) best = i;
    return best;
  };

  const xTicks = [0, 1 / 3, 2 / 3, 1].map((f) => t0 + f * span);
  const yTicks: number[] = [];
  if (log) {
    const decades = Math.round(Math.log10(logMax / logMin));
    const step = Math.max(1, Math.ceil(decades / 4));
    for (let e = 0; e <= decades; e += step) yTicks.push(logMin * 10 ** e);
  } else yTicks.push(yMin, (yMin + yMax) / 2, yMax);

  /** The filled band between the stack below and this band's top, broken where the stack has no reading. */
  const bandPath = (b: number) => {
    let d = '';
    let run: number[] = [];
    const flush = () => {
      if (run.length) {
        const up = run.map((i) => `${x(times[i]).toFixed(1)},${y(tops[b][i] as number).toFixed(1)}`);
        const down = [...run].reverse().map((i) => `${x(times[i]).toFixed(1)},${y(b ? (tops[b - 1][i] as number) : 0).toFixed(1)}`);
        d += `M${up.join('L')}L${down.join('L')}Z`;
      }
      run = [];
    };
    times.forEach((_, i) => { if (tops[b][i] == null) flush(); else run.push(i); });
    flush();
    return d;
  };
  const legend = stacked
    ? [...series.filter((s) => s.overlay), ...[...bands].reverse()]
    : series;
  const totalNow = total(times.length - 1);
  const hoverT = hover != null ? times[hover] : null;
  const hoverLeft = hoverT != null ? (x(hoverT) / W) * 100 : 0;

  return (
    <div style={{ background: INK.surface, border: `1px solid ${INK.border}`, borderRadius: 8, padding: '14px 16px 10px' }}>
      <div style={{ fontSize: 14, fontWeight: 600, color: INK.primary }}>{title}</div>
      <div style={{ fontSize: 12, color: INK.muted, marginTop: 2, lineHeight: 1.4 }}>{note}</div>

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '2px 16px', margin: '10px 0 4px' }}>
        {stacked && (
          <span style={{ fontSize: 12, color: INK.secondary, whiteSpace: 'nowrap' }}>
            total <span style={{ color: INK.primary, fontWeight: 600 }}>{formatValue(totalNow)}{totalNow != null ? unit : ''}</span>
          </span>
        )}
        {legend.map((s) => (
          <span key={s.member} style={{ fontSize: 12, color: INK.secondary, whiteSpace: 'nowrap' }}>
            <span aria-hidden style={{ display: 'inline-block', width: 14, height: stacked && !s.overlay ? 8 : 2, borderRadius: 1, background: s.overlay ? `repeating-linear-gradient(90deg, ${s.color} 0 4px, transparent 4px 7px)` : s.color, verticalAlign: 'middle', marginRight: 6 }} />
            {s.member}{' '}
            <span style={{ color: INK.primary, fontWeight: 600 }}>{formatValue(last(s.points))}{last(s.points) != null ? unit : ''}</span>
          </span>
        ))}
      </div>

      {!hasData ? (
        <div style={{ fontSize: 12, color: INK.muted, padding: '28px 0 30px' }}>
          Not enough samples in this range yet for a line. The collector writes one every five minutes.
        </div>
      ) : (
        <div style={{ position: 'relative' }}>
          <svg
            viewBox={`0 0 ${W} ${H}`}
            role="img"
            aria-label={`${title} over time${stacked ? ', stacked by kind' : ''}. ${series.map((s) => `${s.member}: ${formatValue(last(s.points))}${unit}`).join(', ')}.`}
            tabIndex={0}
            style={{ width: '100%', height: 'auto', display: 'block', outline: 'none', touchAction: 'pan-y' }}
            onPointerMove={(e) => setHover(nearest(e.clientX, e.currentTarget.getBoundingClientRect()))}
            onPointerLeave={() => setHover(null)}
            onBlur={() => setHover(null)}
            onKeyDown={(e) => {
              if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
              e.preventDefault();
              setHover((h) => Math.max(0, Math.min(times.length - 1, (h ?? times.length - 1) + (e.key === 'ArrowLeft' ? -1 : 1))));
            }}
          >
            {yTicks.map((v) => (
              <g key={v}>
                <line x1={M.left} x2={W - M.right} y1={y(v)} y2={y(v)} stroke={INK.grid} strokeWidth={1} />
                <text x={M.left - 6} y={y(v) + 3.5} textAnchor="end" fontSize={10.5} fill={INK.muted} style={{ fontVariantNumeric: 'tabular-nums' }}>
                  {formatValue(v)}
                </text>
              </g>
            ))}
            {xTicks.map((t, i) => (
              <text key={t} x={x(t)} y={H - 7} textAnchor={i === 0 ? 'start' : i === xTicks.length - 1 ? 'end' : 'middle'} fontSize={10.5} fill={INK.muted}>
                {formatTime(t, longRange)}
              </text>
            ))}
            {threshold && threshold.value <= yMax && (
              <g>
                <line x1={M.left} x2={W - M.right} y1={y(threshold.value)} y2={y(threshold.value)} stroke={INK.warn} strokeWidth={1} strokeDasharray="4 3" />
                <text x={W - M.right - 2} y={y(threshold.value) - M.top < 14 ? y(threshold.value) + 12 : y(threshold.value) - 4} textAnchor="end" fontSize={10.5} fill={INK.warn}>{threshold.label}</text>
              </g>
            )}
            {bands.map((s, b) => (
              <path key={`band-${s.member}`} d={bandPath(b)} fill={s.color} fillOpacity={0.75} stroke={s.color} strokeWidth={0.5} />
            ))}
            {hoverT != null && <line x1={x(hoverT)} x2={x(hoverT)} y1={M.top} y2={H - M.bottom} stroke={INK.muted} strokeWidth={1} />}
            {series.filter((s) => !stacked || s.overlay).map((s) => (
              <g key={s.member}>
                <path d={path(s.points)} fill="none" stroke={s.color} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" strokeDasharray={s.overlay ? '5 3' : undefined} />
                {lonely(s.points).map(([t, v]) => (
                  <circle key={t} cx={x(t)} cy={y(v as number)} r={2.5} fill={s.color} />
                ))}
                {hover != null && s.points[hover]?.[1] != null && (
                  <circle cx={x(s.points[hover][0])} cy={y(s.points[hover][1] as number)} r={4} fill={s.color} stroke={INK.surface} strokeWidth={2} />
                )}
              </g>
            ))}
          </svg>

          {hoverT != null && (
            <div
              role="status"
              style={{
                position: 'absolute', top: 4, left: `${hoverLeft}%`,
                transform: hoverLeft > 60 ? 'translateX(calc(-100% - 10px))' : 'translateX(10px)',
                background: '#0d1117', border: `1px solid ${INK.border}`, borderRadius: 6, padding: '6px 9px',
                fontSize: 12, color: INK.secondary, pointerEvents: 'none', whiteSpace: 'nowrap', zIndex: 2,
              }}
            >
              <div style={{ color: INK.muted, marginBottom: 3 }}>{formatTime(hoverT, true)} UTC</div>
              {stacked && (
                <div>
                  <span style={{ color: INK.primary, fontWeight: 600 }}>{hover != null && total(hover) != null ? `${formatValue(total(hover))}${unit}` : 'no reading'}</span>{' '}
                  <span style={{ color: INK.muted }}>total</span>
                </div>
              )}
              {legend.map((s) => {
                const v = hover != null ? s.points[hover]?.[1] : null;
                return (
                  <div key={s.member}>
                    <span aria-hidden style={{ display: 'inline-block', width: 10, height: stacked && !s.overlay ? 6 : 2, borderRadius: 1, background: s.color, verticalAlign: 'middle', marginRight: 6 }} />
                    <span style={{ color: INK.primary, fontWeight: 600 }}>{v == null ? 'no reading' : `${formatValue(v)}${unit}`}</span>{' '}
                    <span style={{ color: INK.muted }}>{s.member}</span>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
