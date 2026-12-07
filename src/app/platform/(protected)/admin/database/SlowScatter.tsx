'use client';

/**
 * Slow operations as dots (v3 #1469), what Atlas's Query Profiler drew: x is when an operation ran, y how long it
 * took (log scale, from mongod's 100 ms threshold up), colour the collection. Collection scans are ringed in red.
 * Point at a dot (or focus the chart and use the arrow keys) for its shape, caller, plan and member.
 *
 * The dots are each hour's 200 slowest operations across the set plus a random 100 of all of them
 * (ops/slow-points.mjs), so a band of dots near the bottom is the ordinary slow work and the top is the worst of it.
 * Shapes are field names and operators only; no query value is stored or drawn.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import type { SlowScatter as Data } from '@/lib/db-activity';
import { formatValue } from '@/lib/db-metrics';

// Drawn at the container's own width (so a phone gets a tall chart with readable labels, not a shrunken wide one).
const H = 300;
const M = { left: 52, right: 12, top: 10, bottom: 24 };
const INK = { primary: '#e6edf3', secondary: '#c9d1d9', muted: '#8b949e', grid: '#21262d', surface: '#161b22', border: '#30363d', bad: '#f85149', other: '#6e7681' };
// The same validated categorical steps the page's other charts use; past these, a collection is grey ("other").
const COLORS = ['#3987e5', '#d95926', '#199e70', '#c98500', '#d55181', '#0ca30c', '#9085e9'];
const two = (n: number) => String(n).padStart(2, '0');
const clock = (t: number) => { const d = new Date(t); return `${two(d.getUTCHours())}:${two(d.getUTCMinutes())}`; };
const dur = (ms: number) => (ms < 1000 ? `${Math.round(ms)} ms` : ms < 60_000 ? `${+(ms / 1000).toFixed(1)} s` : ms < 3_600_000 ? `${+(ms / 60_000).toFixed(1)} min` : `${+(ms / 3_600_000).toFixed(1)} h`);
const coll = (ns: string) => ns.replace(/^bookstore\./, '');

export default function SlowScatter({ data }: { data: Data }) {
  const [hover, setHover] = useState<number | null>(null);
  const [W, setW] = useState(1040);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setW(Math.max(300, Math.round(e.contentRect.width))));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const { points } = data;
  const colorOf = useMemo(() => {
    const m = new Map(data.collections.slice(0, COLORS.length).map((ns, i) => [ns, COLORS[i]]));
    return (ns: string) => m.get(ns) ?? INK.other;
  }, [data.collections]);

  const t0 = data.from;
  const t1 = data.to;
  const span = Math.max(1, t1 - t0);
  const maxMs = Math.max(1000, ...points.map((p) => p[1]));
  const yLo = Math.log10(100);
  const yHi = Math.log10(maxMs * 1.15);
  const x = (t: number) => M.left + ((t - t0) / span) * (W - M.left - M.right);
  const y = (v: number) => H - M.bottom - ((Math.log10(Math.max(100, v)) - yLo) / (yHi - yLo)) * (H - M.top - M.bottom);
  // Round durations a reader knows, not powers of ten of milliseconds ("16.7 min").
  const yTicks = [100, 1000, 10_000, 60_000, 600_000, 3_600_000].filter((v) => v <= 10 ** yHi);
  const xTicks = (W < 600 ? [0, 0.5, 1] : [0, 0.25, 0.5, 0.75, 1]).map((f) => t0 + f * span);
  const collscans = points.filter((p) => p[5]).length;
  const legend = data.collections.slice(0, COLORS.length);

  const nearest = (clientX: number, clientY: number, box: DOMRect) => {
    const px = ((clientX - box.left) / box.width) * W;
    const py = ((clientY - box.top) / box.height) * H;
    let best = -1;
    let bd = 18 * 18;
    for (let i = 0; i < points.length; i++) {
      const dx = x(points[i][0]) - px;
      const dy = y(points[i][1]) - py;
      const d = dx * dx + dy * dy;
      if (d < bd) { bd = d; best = i; }
    }
    return best >= 0 ? best : null;
  };

  const h = hover != null ? points[hover] : null;
  const hs = h ? data.shapes[h[3]] : null;
  const hLeft = h ? (x(h[0]) / W) * 100 : 0;
  const hTop = h ? (y(h[1]) / H) * 100 : 0;

  return (
    <div style={{ background: INK.surface, border: `1px solid ${INK.border}`, borderRadius: 8, padding: '14px 16px 10px' }}>
      <div style={{ fontSize: 14, fontWeight: 600, color: INK.primary }}>Slow operations</div>
      <div style={{ fontSize: 12, color: INK.muted, marginTop: 2, lineHeight: 1.4 }}>
        {formatValue(data.slow)} operations took over 100 ms in the last {data.hours} h. Drawn: each hour&apos;s 200 slowest and a random
        100 ({formatValue(points.length)} dots), {formatValue(collscans)} of them collection scans (red ring). Point at a dot for what it was.
      </div>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '2px 16px', margin: '10px 0 4px' }}>
        {legend.map((ns) => (
          <span key={ns} style={{ fontSize: 12, color: INK.secondary, whiteSpace: 'nowrap' }}>
            <span aria-hidden style={{ display: 'inline-block', width: 8, height: 8, borderRadius: 4, background: colorOf(ns), verticalAlign: 'middle', marginRight: 6 }} />
            {coll(ns)}
          </span>
        ))}
        {data.collections.length > legend.length && (
          <span style={{ fontSize: 12, color: INK.secondary, whiteSpace: 'nowrap' }}>
            <span aria-hidden style={{ display: 'inline-block', width: 8, height: 8, borderRadius: 4, background: INK.other, verticalAlign: 'middle', marginRight: 6 }} />
            {data.collections.length - legend.length} other collections
          </span>
        )}
      </div>

      <div ref={box} style={{ position: 'relative' }}>
        <svg
          viewBox={`0 0 ${W} ${H}`}
          role="img"
          aria-label={`Slow operations over the last ${data.hours} hours, one dot each, by duration on a log scale. ${formatValue(data.slow)} operations over 100 ms; the busiest collections: ${legend.map(coll).join(', ')}.`}
          tabIndex={0}
          style={{ width: '100%', height: 'auto', display: 'block', outline: 'none', touchAction: 'pan-y' }}
          onPointerMove={(e) => setHover(nearest(e.clientX, e.clientY, e.currentTarget.getBoundingClientRect()))}
          onPointerDown={(e) => setHover(nearest(e.clientX, e.clientY, e.currentTarget.getBoundingClientRect()))}
          onPointerLeave={(e) => { if (e.pointerType === 'mouse') setHover(null); }}
          onBlur={() => setHover(null)}
          onKeyDown={(e) => {
            if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
            e.preventDefault();
            setHover((v) => Math.max(0, Math.min(points.length - 1, (v ?? points.length - 1) + (e.key === 'ArrowLeft' ? -1 : 1))));
          }}
        >
          {yTicks.map((v) => (
            <g key={v}>
              <line x1={M.left} x2={W - M.right} y1={y(v)} y2={y(v)} stroke={INK.grid} strokeWidth={1} />
              <text x={M.left - 6} y={y(v) + 3.5} textAnchor="end" fontSize={11} fill={INK.muted}>{dur(v)}</text>
            </g>
          ))}
          {xTicks.map((t, i) => (
            <text key={t} x={x(t)} y={H - 7} textAnchor={i === 0 ? 'start' : i === xTicks.length - 1 ? 'end' : 'middle'} fontSize={11} fill={INK.muted}>
              {clock(t)}
            </text>
          ))}
          {/* Other collections first, so coloured dots sit on top of grey ones. */}
          {points.map((p, i) => ({ p, i, c: colorOf(data.shapes[p[3]].ns) }))
            .sort((a, b) => (a.c === INK.other ? 0 : 1) - (b.c === INK.other ? 0 : 1))
            .map(({ p, i, c }) => (
              <circle key={i} cx={x(p[0]).toFixed(1)} cy={y(p[1]).toFixed(1)} r={p[5] ? 3.2 : 2.6} fill={c} fillOpacity={0.8}
                stroke={p[5] ? INK.bad : 'none'} strokeWidth={p[5] ? 1.4 : 0} />
            ))}
          {h && <circle cx={x(h[0])} cy={y(h[1])} r={6} fill="none" stroke={INK.primary} strokeWidth={1.5} />}
        </svg>

        {h && hs && (
          <div
            role="status"
            style={{
              position: 'absolute', top: `${hTop}%`, left: `${hLeft}%`,
              transform: `translate(${hLeft > 55 ? 'calc(-100% - 12px)' : '12px'}, ${hTop > 50 ? 'calc(-100% - 8px)' : '8px'})`,
              background: '#0d1117', border: `1px solid ${INK.border}`, borderRadius: 6, padding: '7px 10px',
              fontSize: 12, color: INK.secondary, pointerEvents: 'none', zIndex: 2, maxWidth: 'min(460px, 80vw)', lineHeight: 1.45,
            }}
          >
            <div style={{ color: INK.muted }}>{new Date(h[0]).toISOString().slice(0, 19).replace('T', ' ')} UTC · {data.members[h[2]]}{h[6] ? ' · random draw' : ''}</div>
            <div><span style={{ color: INK.primary, fontWeight: 600 }}>{dur(h[1])}</span> <span style={{ color: colorOf(hs.ns) === INK.other ? INK.secondary : colorOf(hs.ns), fontWeight: 600 }}>{coll(hs.ns)}</span> {hs.op}</div>
            <div style={{ fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', color: INK.secondary, wordBreak: 'break-word', margin: '2px 0' }}>{hs.shape.slice(0, 220)}{hs.shape.length > 220 ? "…" : ""}</div>
            <div><span style={{ color: INK.muted }}>caller</span> {data.callers[h[4]]}</div>
            <div>
              <span style={{ color: INK.muted }}>plan</span>{' '}
              {h[5] ? <span style={{ color: INK.bad, fontWeight: 600 }}>COLLSCAN </span> : null}
              {hs.plan && !(h[5] && hs.plan === 'COLLSCAN') ? hs.plan : h[5] ? '' : 'not logged'}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
