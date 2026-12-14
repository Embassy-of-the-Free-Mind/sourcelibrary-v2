'use client';

// Stacked columns: English translations of works first written before 1800, per decade 1500s-2020s, split by source
// language or subject, as all editions or as first English translations; a last column is Source Library's own works.
// Data: data.json, built by scripts/analysis/translation-over-time-2111/chart-data.py from the #2111 estimate
// (aggregates only; our column uses #2121's combined Latin rate, #2119). Colours are existing tokens (globals.css and
// the Tailwind stone scale), one per series in fixed order, with no red (article rules). The chart ships a legend and
// a table view, so no series depends on colour alone.
import { useEffect, useMemo, useState } from 'react';
import data from './data.json';
import { EXPERIMENTS } from './figures';

const EXPERIMENT = EXPERIMENTS.decades;

type Mode = 'editions' | 'first';
type Split = 'lang' | 'subj';
type Decade = (typeof data.decades)[number];

const COLORS = [
  'var(--color-status-info)', 'var(--color-accent-violet)', 'var(--color-accent-sage-dark)', 'var(--color-accent-gold)',
  'var(--color-accent-sage)', 'var(--accent-gold-dark)', 'var(--color-stone-600)', 'var(--color-stone-300)',
];
const OURS_SUBJ = 'var(--accent-gold-dark)';
const fmt = (n: number) => Math.round(n).toLocaleString('en-GB');
const decadeLabel = (d: number) => `${d}s`;

function Toggle<T extends string>({ value, options, onChange, label }: {
  value: T; options: [T, string][]; onChange: (v: T) => void; label: string;
}) {
  return (
    <div role="radiogroup" aria-label={label} className="inline-flex rounded-md border border-stone-300 overflow-hidden text-sm font-body">
      {options.map(([v, l]) => (
        <button key={v} type="button" role="radio" aria-checked={value === v} onClick={() => onChange(v)}
          className={`px-3 py-1.5 ${value === v ? 'bg-stone-800 text-white' : 'bg-white text-stone-700 hover:bg-stone-100'}`}>
          {l}
        </button>
      ))}
    </div>
  );
}

export default function TranslationChart() {
  const [mode, setMode] = useState<Mode>('first');
  const [split, setSplit] = useState<Split>('lang');
  const [hover, setHover] = useState<number | null>(null);
  // Phones get a narrower drawing so its text is not scaled down to unreadable (#2119).
  const [narrow, setNarrow] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia('(max-width: 639px)');
    const on = () => setNarrow(mq.matches);
    on();
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, []);

  const groups = data.groups[split] as [string, string][];
  const ours = data.ours;
  const oursTotal = mode === 'first' ? ours.first : ours.works;
  const oursSegs: Record<string, number> | null =
    split === 'lang' ? (mode === 'first' ? ours.lang_first : ours.lang_works) : null;

  const max = useMemo(() => {
    const m = Math.max(oursTotal, ...data.decades.map((d) => d[mode].total[0]));
    const step = m > 10000 ? 5000 : m > 4000 ? 2000 : 1000;
    return Math.ceil(m / step) * step;
  }, [mode, oursTotal]);

  const W = narrow ? 380 : 760, H = narrow ? 300 : 340, L = narrow ? 44 : 52, R = 8, T = 12, B = 34;
  const n = data.decades.length + 2; // a blank slot, then ours
  const slot = (W - L - R) / n;
  const bw = Math.max(4, slot - 2);
  const y = (v: number) => T + (H - T - B) * (1 - v / max);
  const ticks = [0, max / 4, max / 2, (3 * max) / 4, max];

  const segsOf = (d: Decade) => {
    const parts = d[mode][split] as Record<string, number>;
    const sum = groups.reduce((s, [g]) => s + (parts[g] || 0), 0) || 1;
    const scale = d[mode].total[0] / sum; // stacks add to the decade's estimated total
    return groups.map(([g], i) => ({ g, v: (parts[g] || 0) * scale, c: COLORS[i] }));
  };

  const tip = hover == null ? null : hover < data.decades.length ? (() => {
    const d = data.decades[hover];
    const [pt, lo, hi] = d[mode].total;
    return {
      title: decadeLabel(d.decade),
      line: `${fmt(pt)} ${mode === 'first' ? 'first English translations' : 'editions'} (95% CI ${fmt(lo)} to ${fmt(hi)})`,
      rows: segsOf(d).filter((s) => s.v >= 0.5).map((s, i) => ({ label: groups[groups.findIndex(([g]) => g === s.g)][1], v: s.v, c: s.c, i })),
      note: `${d.n_sample} records sampled, ${d.n_translations} of them translations of pre-1800 works`,
      x: L + hover * slot,
    };
  })() : {
    title: ours.label,
    line: mode === 'first'
      ? `${fmt(ours.first)} works with no other English translation (estimated from ${fmt(ours.works)} works readable in English)`
      : `${fmt(ours.works)} works readable in English`,
    rows: oursSegs ? groups.map(([g, l], i) => ({ label: l, v: oursSegs[g] || 0, c: COLORS[i], i })).filter((r) => r.v > 0) : [],
    note: split === 'subj' ? 'Our own works are not split by subject.' : 'Source language as catalogued, December 2026.',
    x: L + (n - 1) * slot,
  };

  return (
    <figure className="my-10 not-prose">
      <figcaption className="font-body text-base text-stone-800 font-medium mb-1">
        {mode === 'first'
          ? 'First English translations of old works recorded in WorldCat, per decade'
          : 'English editions of old works in translation, per decade'}
      </figcaption>
      <p className="font-body text-sm text-stone-600 mb-3">
        {mode === 'first'
          ? 'Works first written before 1800. Re-translations and reprints are left out.'
          : 'Works first written before 1800. Reprints and re-translations are included.'}
      </p>
      <div className="flex flex-wrap gap-3 mb-3">
        <Toggle label="Count" value={mode} onChange={setMode}
          options={[['first', 'First English translations'], ['editions', 'All editions']]} />
        <Toggle label="Split by" value={split} onChange={setSplit}
          options={[['lang', 'By language'], ['subj', 'By subject']]} />
      </div>
      <ul className="flex flex-wrap gap-x-4 gap-y-1 mb-2 font-body text-xs text-stone-700 list-none p-0">
        {groups.map(([g, l], i) => (
          <li key={g} className="flex items-center gap-1.5">
            <span className="inline-block w-3 h-3 rounded-sm" style={{ background: COLORS[i] }} />{l}
          </li>
        ))}
      </ul>
      <div className="relative">
        <svg viewBox={`0 0 ${W} ${H}`} className="w-full h-auto text-stone-600" role="img"
          aria-label={`Stacked columns per decade, 1500s to 2020s, of English translations of works first written before 1800, ${mode === 'first' ? 'first English translations' : 'all editions'}, by ${split === 'lang' ? 'source language' : 'subject'}; the last column is Source Library.`}
          onMouseLeave={() => setHover(null)}>
          {ticks.map((t) => (
            <g key={t}>
              <line x1={L} x2={W - R} y1={y(t)} y2={y(t)} stroke="currentColor" strokeOpacity={t === 0 ? 0.5 : 0.12} />
              <text x={L - 6} y={y(t) + 3.5} textAnchor="end" fontSize="10" fill="currentColor" className="font-body">{fmt(t)}</text>
            </g>
          ))}
          {data.decades.map((d, i) => {
            const x = L + i * slot + (slot - bw) / 2;
            let acc = 0;
            return (
              <g key={d.decade} opacity={hover != null && hover !== i ? 0.55 : 1}>
                {segsOf(d).map((s) => {
                  if (s.v <= 0) return null;
                  const y1 = y(acc + s.v), h = y(acc) - y1;
                  acc += s.v;
                  return <rect key={s.g} x={x} y={y1} width={bw} height={Math.max(0, h - 0.6)} fill={s.c} />;
                })}
                {(narrow ? d.decade % 100 === 0 && d.decade < 2000 : d.decade % 50 === 0) && (
                  <text x={x + bw / 2} y={H - B + 14} textAnchor="middle" fontSize="10" fill="currentColor" className="font-body">{d.decade}</text>
                )}
                <rect x={L + i * slot} y={T} width={slot} height={H - T - B} fill="transparent"
                  onMouseEnter={() => setHover(i)} onFocus={() => setHover(i)} onClick={() => setHover(i)} />
              </g>
            );
          })}
          {(() => {
            const i = n - 1, x = L + i * slot + (slot - bw) / 2;
            let acc = 0;
            return (
              <g opacity={hover != null && hover !== data.decades.length ? 0.55 : 1}>
                {oursSegs
                  ? groups.map(([g], k) => {
                    const v = oursSegs[g] || 0; if (v <= 0) return null;
                    const y1 = y(acc + v), h = y(acc) - y1; acc += v;
                    return <rect key={g} x={x} y={y1} width={bw} height={Math.max(0, h - 0.6)} fill={COLORS[k]} />;
                  })
                  : <rect x={x} y={y(oursTotal)} width={bw} height={y(0) - y(oursTotal)} fill={OURS_SUBJ} />}
                <text x={x + bw} y={H - B + 14} textAnchor="end" fontSize="10" fill="currentColor" className="font-body font-semibold">Ours</text>
                <rect x={L + i * slot - slot} y={T} width={slot * 2} height={H - T - B} fill="transparent"
                  onMouseEnter={() => setHover(data.decades.length)} onClick={() => setHover(data.decades.length)} />
              </g>
            );
          })()}
          <text x={L + (n - 1) * slot - 4} y={y(oursTotal) - 4} textAnchor="end" fontSize="10" fill="currentColor" className="font-body">
            Source Library, 2024–26: {fmt(oursTotal)}
          </text>
        </svg>
        {tip && (
          <div className="absolute top-2 z-10 w-64 sm:w-72 max-w-[calc(100%-1rem)] rounded-md border border-stone-200 bg-white/95 p-3 shadow-sm font-body text-xs text-stone-700 pointer-events-none"
            style={narrow ? { left: '0.5rem' } : tip.x > W / 2 ? { right: `${((W - tip.x) / W) * 100}%` } : { left: `${((tip.x + slot) / W) * 100}%` }}>
            <div className="font-semibold text-stone-900 text-sm">{tip.title}</div>
            <div className="mb-1.5">{tip.line}</div>
            {tip.rows.map((r) => (
              <div key={r.label} className="flex items-center justify-between gap-2">
                <span className="flex items-center gap-1.5"><span className="inline-block w-2.5 h-2.5 rounded-sm" style={{ background: r.c }} />{r.label}</span>
                <span className="tabular-nums">{fmt(r.v)}</span>
              </div>
            ))}
            <div className="mt-1.5 text-stone-500">{tip.note}</div>
          </div>
        )}
      </div>
      <p className="font-body text-sm text-muted mt-3 leading-relaxed">
        Estimates from 2,680 WorldCat (OCLC) records, 50 a decade (80 in the 1500s). Hover or tap a column for its
        numbers and 95% interval. The last column is Source Library, for scale: the works for which we found no
        other English (not a count of first translations), or all our translated works in the all-editions view. Measured 10 December 2026.
        Source: <a href={EXPERIMENT}>experiment #2111</a>.
      </p>
      <details className="mt-3 font-body text-sm text-stone-700">
        <summary className="cursor-pointer">Show the numbers as a table</summary>
        <div className="overflow-x-auto mt-2">
          <table className="text-xs tabular-nums border-collapse">
            <thead>
              <tr className="text-left">
                <th className="pr-3 py-1">Decade</th>
                <th className="pr-3 py-1">{mode === 'first' ? 'First English' : 'Editions'}</th>
                <th className="pr-3 py-1">95% interval</th>
                {groups.map(([g, l]) => <th key={g} className="pr-3 py-1 font-normal">{l}</th>)}
              </tr>
            </thead>
            <tbody>
              {data.decades.map((d) => {
                const segs = segsOf(d);
                return (
                  <tr key={d.decade} className="border-t border-stone-200">
                    <td className="pr-3 py-0.5">{decadeLabel(d.decade)}</td>
                    <td className="pr-3">{fmt(d[mode].total[0])}</td>
                    <td className="pr-3">{fmt(d[mode].total[1])}–{fmt(d[mode].total[2])}</td>
                    {segs.map((s) => <td key={s.g} className="pr-3">{fmt(s.v)}</td>)}
                  </tr>
                );
              })}
              <tr className="border-t border-stone-400 font-semibold">
                <td className="pr-3 py-0.5">Source Library</td>
                <td className="pr-3">{fmt(oursTotal)}</td>
                <td className="pr-3"></td>
                {groups.map(([g]) => <td key={g} className="pr-3">{oursSegs ? fmt(oursSegs[g] || 0) : ''}</td>)}
              </tr>
            </tbody>
          </table>
        </div>
      </details>
    </figure>
  );
}
