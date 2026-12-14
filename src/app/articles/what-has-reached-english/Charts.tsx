// Charts for /articles/what-has-reached-english. HTML bars rather than SVG so the labels stay readable at phone
// width (an SVG scaled into 360 px shrinks its text with it). Every number is in ./figures.ts with its source.
// Colours are existing tokens only (globals.css): Source Library = --accent-gold-dark, free hosts = --color-status-info,
// specialist libraries = --color-accent-sage-dark, paid or neutral = stone. No red (article rules).
import { ReactNode } from 'react';
import {
  BY_CENTURY, BY_LANGUAGE, EXPERIMENTS, FIRST_SHARE, HOSTS, MEASURED, OURS_SPLIT, OUR_WORKS, SHELF_COLUMNS,
  SHELF_SAMPLE, SHELF_SUBJECT_ADJ, SHELVES, type HostRow,
} from './figures';

const OURS = 'var(--accent-gold-dark)';
const FREE = 'var(--color-status-info)';
const SPECIALIST = 'var(--color-accent-sage-dark)';
const NEUTRAL = 'var(--color-stone-400)';
const fmt = (n: number) => Math.round(n).toLocaleString('en-GB');

function ChartFrame({ title, caption, source, alt, children }: {
  title: string; caption: ReactNode; source: { href: string; label: string }; alt: string; children: ReactNode;
}) {
  return (
    <figure className="not-prose my-10 font-body" role="group" aria-label={title}>
      <figcaption className="text-base text-primary font-medium mb-3">{title}</figcaption>
      <p className="sr-only">{alt}</p>
      <div aria-hidden="true">{children}</div>
      <p className="text-sm text-muted mt-3 leading-relaxed">
        {caption} Source: <a href={source.href}>{source.label}</a>.
      </p>
    </figure>
  );
}

function Swatch({ color, label }: { color: string; label: string }) {
  return (
    <span className="inline-flex items-center gap-1.5">
      <span className="inline-block w-3 h-3 rounded-sm" style={{ background: color }} />
      {label}
    </span>
  );
}

// ── 2. Share of translated old works that were new to English, by era ──────────────────────────────────────────
export function FirstShareChart() {
  const Row = ({ label, r, color }: { label: string; r: { share: number; lo: number; hi: number; n: number }; color: string }) => (
    <div className="grid grid-cols-[6.5rem_1fr] sm:grid-cols-[8rem_1fr] items-center gap-2 py-1" title={`${label}: ${r.share}% (95% interval ${r.lo}–${r.hi}%), ${r.n} works`}>
      <span className="text-xs text-secondary">{label}</span>
      <div className="relative h-5">
        <div className="absolute inset-y-0 left-0 right-12 sm:right-24">
          <div className="absolute top-1/2 h-px bg-stone-300 w-full" />
          <div className="absolute top-1/2 -translate-y-1/2 h-1.5 rounded-full opacity-35" style={{ left: `${r.lo}%`, width: `${Math.max(0.6, r.hi - r.lo)}%`, background: color }} />
          <div className="absolute top-1/2 -translate-y-1/2 -translate-x-1/2 w-3 h-3 rounded-full" style={{ left: `${r.share}%`, background: color }} />
        </div>
        <span className="absolute right-0 top-1/2 -translate-y-1/2 text-xs tabular-nums text-secondary w-11 sm:w-20 text-right">
          {r.share}%<span className="hidden sm:inline text-muted"> (n {r.n})</span>
        </span>
      </div>
    </div>
  );
  return (
    <ChartFrame
      title="Share of each era’s translated works that were new to English"
      alt="Before 1700, 69% of old works printed in English translation were new to English; from 1700 it was 35 to 40%. For the Greek and Latin classics it fell from 25% before 1700 to 3% in 1700–1849, 1% in 1850–1949 and none in the sample since 1950."
      caption={<>The dark marks are estimates, the pale bars their 95% intervals; n is the number of works in the WorldCat sample printed in English in that era. Measured {MEASURED}.</>}
      source={{ href: EXPERIMENTS.decades, label: 'experiment #2111' }}
    >
      <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-secondary mb-3">
        <Swatch color={FREE} label="All old works" />
        <Swatch color="var(--color-stone-500)" label="Greek and Latin classics" />
      </div>
      {FIRST_SHARE.map((e) => (
        <div key={e.era} className="border-t border-border-light py-2">
          <div className="text-sm text-primary mb-1">{e.era}</div>
          <Row label="All" r={{ ...e.all }} color={FREE} />
          <Row label="Classics" r={{ ...e.classics }} color="var(--color-stone-500)" />
        </div>
      ))}
      <div className="grid grid-cols-[6.5rem_1fr] sm:grid-cols-[8rem_1fr] gap-2 text-[11px] text-muted">
        <span />
        <div className="relative h-4 mr-12 sm:mr-24">
          {[0, 50, 100].map((t) => (
            <span key={t} className="absolute -translate-x-1/2 tabular-nums" style={{ left: `${t}%` }}>{t}%</span>
          ))}
        </div>
      </div>
    </ChartFrame>
  );
}

// ── 3. Our translated works that already had some English, by language ─────────────────────────────────────────
export function LanguageChart() {
  return (
    <ChartFrame
      title="Our translated works that already had another English translation, by language"
      alt={`Share of Source Library's translated works for which another English translation exists: ${BY_LANGUAGE.map((l) => `${l.label} ${Math.round((100 * l.any.k) / l.any.n)}%`).join(', ')}.`}
      caption={<>Random samples of 40 works per language and 265 for Latin. The faint band is the 95% interval. A Tibetan work here is a canon volume of up to 78 texts, counted as having English if any text in it does. Measured {MEASURED}.</>}
      source={{ href: EXPERIMENTS.ours, label: 'experiments #2094 and #2121' }}
    >
      <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-secondary mb-3">
        <Swatch color={FREE} label="English exists, free online" />
        <Swatch color="color-mix(in srgb, var(--color-status-info) 45%, white)" label="English exists, not free" />
      </div>
      <div className="space-y-2.5">
        {BY_LANGUAGE.map((l) => {
          const any = (100 * l.any.k) / l.any.n;
          const free = (100 * l.free.k) / l.free.n;
          return (
            <div key={l.label} title={`${l.label}: ${l.any.k} of ${l.any.n} works (${any.toFixed(1)}%, 95% interval ${l.any.lo}–${l.any.hi}%); free online ${l.free.k} of ${l.free.n}. We hold ${fmt(l.works)} translated works in this language.${l.note ? ` ${l.note}` : ''}`}>
              <div className="flex justify-between gap-2 text-xs">
                <span className="text-primary">{l.label}</span>
                <span className="tabular-nums text-secondary whitespace-nowrap">{Math.round(any)}% <span className="text-muted">({l.any.k} of {l.any.n})</span></span>
              </div>
              <div className="relative h-3.5 mt-1 bg-stone-100 rounded-sm overflow-hidden">
                <div className="absolute inset-y-0 opacity-20" style={{ left: `${l.any.lo}%`, width: `${l.any.hi - l.any.lo}%`, background: FREE }} />
                <div className="absolute inset-y-0 left-0" style={{ width: `${any}%`, background: 'color-mix(in srgb, var(--color-status-info) 45%, white)' }} />
                <div className="absolute inset-y-0 left-0" style={{ width: `${free}%`, background: FREE }} />
              </div>
            </div>
          );
        })}
      </div>
    </ChartFrame>
  );
}

// ── 4. Where the free English translations are (works) ─────────────────────────────────────────────────────────
export function HostsChart() {
  const max = 20_000;
  const color = (k: HostRow['kind']) => (k === 'ours' ? OURS : k === 'free' ? FREE : k === 'specialist' ? SPECIALIST : NEUTRAL);
  return (
    <ChartFrame
      title="English translations of old works, by library"
      alt="Source Library: 20,526 translated works, 16,554 of them with an edition printed before 1800. Free English translations of pre-1800 works: HathiTrust about 5,100 works, the Internet Archive about 8,100, both together about 10,300 (upper bound about 18,600). Specialist libraries: Perseus 2,699 works, 84000 629 translations, Loeb about 520 volumes (paid), Sefaria 461 titles."
      caption={<>HathiTrust and the Internet Archive: works written before 1800 with a free English translation, estimated from their full catalogues, each work counted once. Thin line: the 95% interval. Dashed tick: the most each could hold if every translation our count missed were a different work. Specialist libraries: each site&rsquo;s own count in its own unit, checked 9 December 2026. Google Books and paid databases are not counted. Measured {MEASURED}.</>}
      source={{ href: EXPERIMENTS.hosts, label: 'experiment #2102' }}
    >
      <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-secondary mb-3">
        <Swatch color={OURS} label="Source Library" />
        <Swatch color={FREE} label="General free libraries" />
        <Swatch color={SPECIALIST} label="Specialist libraries" />
        <Swatch color={NEUTRAL} label="Paid" />
      </div>
      <div className="space-y-3">
        {HOSTS.map((h) => (
          <div key={h.label} title={`${h.label}: ${fmt(h.mid)} ${h.unit}${h.lo ? ` (95% interval ${fmt(h.lo)}–${fmt(h.hi!)})` : ''}${h.upper ? `; at most about ${fmt(h.upper)} if every miss were a new work` : ''}`}>
            <div className="flex justify-between gap-2 text-xs">
              <span className="text-primary">{h.label}</span>
              <span className="tabular-nums text-secondary whitespace-nowrap">
                {h.kind === 'free' ? 'about ' : ''}{fmt(h.kind === 'free' ? Math.round(h.mid / 100) * 100 : h.mid)}
                <span className="text-muted"> {h.unit === 'works' ? '' : h.unit}</span>
              </span>
            </div>
            <div className="relative h-3.5 mt-1">
              <div className="absolute inset-y-0 left-0 rounded-sm" style={{ width: `${(100 * h.mid) / max}%`, background: color(h.kind) }} />
              {h.lo != null && h.hi != null && (
                <div className="absolute top-1/2 h-0.5 -translate-y-1/2 bg-primary/70" style={{ left: `${(100 * h.lo) / max}%`, width: `${(100 * (h.hi - h.lo)) / max}%` }} />
              )}
              {h.upper != null && (
                <div className="absolute -top-0.5 -bottom-0.5 border-l-2 border-dashed border-primary/60" style={{ left: `${(100 * h.upper) / max}%` }} />
              )}
            </div>
          </div>
        ))}
      </div>
      <div className="relative h-4 mt-2 text-[11px] text-muted">
        {[0, 5_000, 10_000, 15_000, 20_000].map((t) => (
          <span key={t} className={`absolute tabular-nums ${t === 0 ? '' : t === max ? '-translate-x-full' : '-translate-x-1/2'}`} style={{ left: `${(100 * t) / max}%` }}>{fmt(t)}</span>
        ))}
      </div>
    </ChartFrame>
  );
}

// ── 5. The shelves still missing: subject x language heat map ──────────────────────────────────────────────────
export function ShelvesHeatmap() {
  const rows = [...SHELVES].sort((a, b) => SHELF_SUBJECT_ADJ[a.subject] - SHELF_SUBJECT_ADJ[b.subject]);
  const tint = (none: number) => `color-mix(in srgb, var(--color-status-info) ${Math.round(12 + 88 * Math.max(0, none - 0.2) / 0.8)}%, white)`;
  return (
    <ChartFrame
      title="Share of works with no English translation, by subject and language (%)"
      alt={`Share of works with no English translation found, adjusted for missed translations. Highest: German astrology 90%, German mathematics and astronomy 87%, Italian astrology 87%. Lowest: Italian mysticism 24%, Rosicrucian works in other languages 31%. By subject: ${rows.map((r) => `${r.subject} ${Math.round(100 - 100 * SHELF_SUBJECT_ADJ[r.subject])}%`).join(', ')}.`}
      caption={<>Darker means less of the shelf is in English. Each cell is about 30 works printed 1450–1800, drawn at random from what WorldCat files under that subject ({fmt(SHELF_SAMPLE)} in all), and adjusted for the translations the search misses (10% of its &ldquo;none&rdquo; verdicts were wrong). The last column is the subject as a whole. Blank cells were not measured separately. Hover a cell for its count. Measured {MEASURED}.</>}
      source={{ href: EXPERIMENTS.shelves, label: 'experiment #2110' }}
    >
      <div className="overflow-x-auto">
        <table className="w-full table-fixed border-separate border-spacing-0.5 text-[11px] sm:text-xs tabular-nums">
          <thead>
            <tr className="text-muted">
              <th className="text-left font-normal pb-1 pr-1 w-[5.5rem] sm:w-40">Subject</th>
              {SHELF_COLUMNS.map((c) => (
                <th key={c} className="font-normal pb-1 px-0"><span className="sm:hidden">{c.slice(0, 3)}</span><span className="hidden sm:inline">{c}</span></th>
              ))}
              <th className="font-medium text-secondary pb-1 px-0">All</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => {
              const all = 1 - SHELF_SUBJECT_ADJ[r.subject];
              return (
                <tr key={r.subject}>
                  <th scope="row" className="text-left font-normal text-primary pr-1 leading-tight py-0.5 break-words">{r.subject}</th>
                  {SHELF_COLUMNS.map((c) => {
                    const cell = r.cells[c];
                    if (!cell) return <td key={c} className="bg-stone-50" />;
                    const none = 1 - cell.adj;
                    return (
                      <td key={c} className="text-center h-8 rounded-sm" style={{ background: tint(none), color: none > 0.68 ? 'white' : 'var(--color-primary)' }}
                        title={`${r.subject}, ${c}: English found for ${cell.any} of ${cell.n} works; ${Math.round(100 * none)}% with none, adjusted${cell.other ? ` (${cell.other})` : ''}`}>
                        {Math.round(100 * none)}
                      </td>
                    );
                  })}
                  <td className="text-center font-semibold rounded-sm" style={{ background: tint(all), color: all > 0.68 ? 'white' : 'var(--color-primary)' }}>
                    {Math.round(100 * all)}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </ChartFrame>
  );
}

// ── 6. By century of printing ──────────────────────────────────────────────────────────────────────────────────
export function CenturyChart() {
  return (
    <ChartFrame
      title="Share of works with an English translation, by century of printing"
      alt="Share of works with any English translation, by century printed. Core esoteric subjects: 59% for 1450–1500 (11 works), 38% for the 1500s, 33% for the 1600s, 14% for the 1700s. Adjacent subjects: 28%, 43%, 26%, 18%."
      caption={<>The same sample as the table above, before adjustment. Core subjects, at the centre of our collection: alchemy, Hermetism, Cabala, Rosicrucians, astrology, magic. Adjacent: natural philosophy, medicine, mathematics and astronomy, mysticism, botany. n is the number of works; the first row is small. Measured {MEASURED}.</>}
      source={{ href: EXPERIMENTS.shelves, label: 'experiment #2110' }}
    >
      <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-secondary mb-3">
        <Swatch color={FREE} label="Core subjects" />
        <Swatch color={SPECIALIST} label="Adjacent subjects" />
      </div>
      <div className="space-y-3">
        {BY_CENTURY.map((c) => (
          <div key={c.label}>
            <div className="text-xs text-primary mb-1">{c.label}</div>
            {([['core', FREE], ['adjacent', SPECIALIST]] as const).map(([k, col]) => (
              <div key={k} className="flex items-center gap-2" title={`${c.label}, ${k} subjects: ${c[k].p}% with English (n ${c[k].n})`}>
                <div className="relative flex-1 h-3 bg-stone-100 rounded-sm overflow-hidden">
                  <div className="absolute inset-y-0 left-0" style={{ width: `${c[k].p}%`, background: col }} />
                </div>
                <span className="text-xs tabular-nums text-secondary w-24 text-right whitespace-nowrap">{c[k].p}% <span className="text-muted">(n {c[k].n})</span></span>
              </div>
            ))}
          </div>
        ))}
      </div>
    </ChartFrame>
  );
}

// ── 7. What we add: our translated works by whether any other English exists ──────────────────────────────────
export function OursSplitChart() {
  const parts = [
    { label: 'No other English found', v: OURS_SPLIT.onlyOurs, color: OURS, text: 'white' },
    { label: 'Other English exists, none free online', v: OURS_SPLIT.printOnly, color: 'color-mix(in srgb, var(--color-status-info) 45%, white)', text: 'var(--color-primary)' },
    { label: 'Other English free online', v: OURS_SPLIT.freeElsewhere, color: FREE, text: 'white' },
  ];
  return (
    <ChartFrame
      title={`Our ${fmt(OUR_WORKS)} translated works, by whether another English translation exists`}
      alt={`For ${OURS_SPLIT.onlyOurs}% of our translated works no other English translation was found; for ${OURS_SPLIT.printOnly}% one exists but not free online; for ${OURS_SPLIT.freeElsewhere}% one is free online.`}
      caption={<>{OURS_SPLIT.sampled} works searched in WorldCat, Open Library and on the web, weighted by language. 95% intervals: no other English {OURS_SPLIT.onlyOursCi[0]}–{OURS_SPLIT.onlyOursCi[1]}%; none free online {OURS_SPLIT.onlyFreeCi[0]}–{OURS_SPLIT.onlyFreeCi[1]}%. Measured {MEASURED}.</>}
      source={{ href: EXPERIMENTS.ours, label: 'experiments #2094 and #2121' }}
    >
      <div className="flex h-10 rounded-sm overflow-hidden text-xs tabular-nums">
        {parts.map((p) => (
          <div key={p.label} className="flex items-center justify-center" style={{ width: `${p.v}%`, background: p.color, color: p.text }} title={`${p.label}: ${p.v}%`}>
            {p.v}%
          </div>
        ))}
      </div>
      <div className="flex flex-col sm:flex-row sm:flex-wrap gap-x-4 gap-y-1 text-xs text-secondary mt-2">
        {parts.map((p) => <Swatch key={p.label} color={p.color} label={`${p.label} (${p.v}%)`} />)}
      </div>
    </ChartFrame>
  );
}
