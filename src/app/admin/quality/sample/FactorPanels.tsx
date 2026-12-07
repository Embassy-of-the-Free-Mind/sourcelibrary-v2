'use client';
/**
 * /admin/quality/sample, the by-model, by-processing-date and other-factor panels (v3 #581). Renderer only: every figure
 * is in ops_reports/quality-sample (windows.all.factors, scripts/lib/quality-sample.mjs pageFactor). The unit is a judged
 * page, attributed to the model that wrote its text; every comparison is inside one language × form cell, and a pooled
 * figure is only ever a cell-adjusted contrast (never a raw rate per model, which would mostly measure language).
 * Controls: transcription or English; within each cell or pooled; month or quarter; which model; which factor.
 */
import { useState } from 'react';
import type { Factors, ByLane, Lane, FactorCell, PooledContrast, CellContrast, FactorLevel, ModelGapFlag } from '@/lib/quality-sample-report';
import { Section, Table } from '../QualityUi';
import { DotRow, DotRowsHead, pc } from './SampleCharts';

const LANES: { key: Lane; label: string }[] = [{ key: 'ocr', label: 'Transcription' }, { key: 'translation', label: 'English' }];
const OTHER: { key: keyof Factors['other']; label: string; what: string }[] = [
  { key: 'correction', label: 'Correction pass', what: 'whether a correction pass touched the field (a correction pipeline, a repair sweep, a volunteer correction, an adjudication)' },
  { key: 'provider', label: 'Image library', what: 'the library the scans came from (the six with most judged pages; the rest together)' },
  { key: 'script', label: 'Script', what: 'the writing system most of the transcription is in' },
  { key: 'import_age', label: 'Age since import', what: 'how long the book had been in the library when it was checked' },
];
const pts = (x: number | null | undefined) => (x == null ? '–' : `${x > 0 ? '+' : x < 0 ? '−' : ''}${Math.abs(Math.round(100 * x))}`);
const n0 = (n: number) => n.toLocaleString('en-US');

function Toggle<T extends string>({ label, value, options, onChange }: { label: string; value: T; options: { key: T; label: string }[]; onChange: (v: T) => void }) {
  return (
    <div className="flex flex-wrap items-center gap-2" role="group" aria-label={label}>
      {options.map(o => (
        <button key={o.key} type="button" onClick={() => onChange(o.key)} aria-pressed={value === o.key}
          className="q-card px-3 py-1 text-xs cursor-pointer"
          style={value === o.key ? { background: 'var(--q-text)', color: 'var(--q-bg)', borderColor: 'var(--q-text)' } : undefined}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

/** A contrast's interval text, greyed and marked when under the floor. */
function ContrastCells({ c, minN }: { c: CellContrast | PooledContrast; minN: number }) {
  return (
    <>
      <td className="tabular-nums whitespace-nowrap">{c.books_a} · {c.books_b}</td>
      <td className="tabular-nums whitespace-nowrap" style={c.beyond && !c.indicative ? { color: 'var(--q-bad)', fontWeight: 600 } : undefined}>{pts(c.diff)} points</td>
      <td className="tabular-nums whitespace-nowrap">{c.ci ? `${pts(c.ci[0])} to ${pts(c.ci[1])}` : '–'}</td>
      <td className="text-xs">{c.indicative ? `indicative (under ${minN} books a side)` : c.beyond ? 'gap outside its interval' : 'within its interval'}</td>
    </>
  );
}

/** One cell: a dot-and-interval row per level, then its contrasts. */
function CellBlock({ c, name, minN, head, showSmall }: { c: FactorCell; name: (l: string) => string; minN: number; head: string; showSmall: boolean }) {
  const shown = c.contrasts.filter(k => showSmall || !k.indicative);
  return (
    <div className="grid gap-1">
      <div className="text-sm font-semibold">{c.cell} <span className="text-xs font-normal q-muted">· {n0(c.frame_books)} readable books, {c.books} read</span></div>
      <DotRowsHead label={head} n="books" />
      {c.levels.map((l: FactorLevel) => (
        <DotRow key={l.level} label={name(l.level)} est={l.est} ci={l.ci} n={l.books} muted={l.indicative}
          title={`${c.cell}, ${name(l.level)}: ${pc(l.est, 1)} of ${l.pages} pages, 95% ${l.ci ? `${pc(l.ci[0])}–${pc(l.ci[1])}` : 'no interval'}, ${l.books} books${l.indicative ? ', indicative' : ''}`} />
      ))}
      {shown.length > 0 && (
        <ul className="text-xs grid gap-0.5 mt-1">
          {shown.map(k => (
            <li key={`${k.a}|${k.b}`} style={k.indicative ? { color: 'var(--q-muted)' } : k.beyond ? { color: 'var(--q-bad)' } : undefined}>
              {name(k.a)} against {name(k.b)}: {pts(k.diff)} points (95% {k.ci ? `${pts(k.ci[0])} to ${pts(k.ci[1])}` : '–'}), {k.books_a} and {k.books_b} books
              {k.indicative ? ` · indicative, under ${minN} books a side` : k.beyond ? ' · outside its interval' : ''}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/**
 * A factor of one lane: within each cell (dots per level and the cell's contrasts) or pooled (the cell-adjusted
 * contrasts). Cells with one level have nothing to compare and are left out.
 */
function FactorView({ f, name, minN, within, group, head = 'Model' }: { f: ByLane[Lane]; name: (l: string) => string; minN: number; within: boolean; group?: string; head?: string }) {
  const [showSmall, setShowSmall] = useState(false);
  const keep = (g: string) => group == null || g === group;
  const cells = f.cells.map(c => ({ ...c, levels: c.levels.filter(l => keep(l.group)), contrasts: c.contrasts.filter(k => keep(k.group)) })).filter(c => c.levels.length > 1);
  const pooled = f.pooled.filter(p => keep(p.group));
  if (within) {
    if (!cells.length) return <p className="text-sm q-muted">No cell has two of these read yet.</p>;
    const small = cells.reduce((a, c) => a + c.contrasts.filter(k => k.indicative).length, 0);
    return (
      <div className="grid gap-3">
        {small > 0 && (
          <button type="button" onClick={() => setShowSmall(!showSmall)} aria-expanded={showSmall} className="text-xs text-left q-muted underline cursor-pointer">
            {showSmall ? 'Hide' : 'Show'} the {small} {small === 1 ? 'comparison' : 'comparisons'} with under {minN} books on a side (indicative only)
          </button>
        )}
        <div className="grid gap-4 md:grid-cols-2">{cells.map(c => <CellBlock key={c.cell} c={c} name={name} minN={minN} head={head} showSmall={showSmall} />)}</div>
      </div>
    );
  }
  if (!pooled.length) return <p className="text-sm q-muted">Nothing to pool: no cell has three or more books on both sides of a comparison.</p>;
  const sorted = [...pooled].sort((a, b) => Number(a.indicative) - Number(b.indicative) || Math.abs(b.diff ?? 0) - Math.abs(a.diff ?? 0));
  return (
    <Table head={['A against B', 'Cells', 'Books A · B', 'A − B', '95% interval', '']}>
      {sorted.map(p => (
        <tr key={`${p.a}|${p.b}`} style={p.indicative ? { color: 'var(--q-muted)' } : undefined}>
          <td>{name(p.a)} <span className="q-muted">against</span> {name(p.b)}</td>
          <td className="text-xs" title={p.cells.join(', ')}>{p.cells.length === 1 ? p.cells[0] : `${p.cells.length} cells`}</td>
          <ContrastCells c={p} minN={minN} />
        </tr>
      ))}
    </Table>
  );
}

/** The one line at the top: a within-cell model gap bigger than its interval, linked to the paired-arm issue. */
export function ModelGapLine({ F, issue }: { F: Factors; issue?: number | null }) {
  const fl: ModelGapFlag | undefined = F.flags[0];
  if (!fl) return null;
  const name = (id: string) => F.engines[id]?.name ?? id.replace(/^model:/, '');
  const what = fl.lane === 'ocr' ? 'a serious transcription error' : 'a serious error in the English';
  return (
    <p className="text-sm leading-snug">
      Within {fl.cell}, pages read by the {name(fl.a).toLowerCase()} had {what} on {pc(fl.est_a)} ({fl.books_a} books) against {pc(fl.est_b)} for the{' '}
      {name(fl.b).toLowerCase()} ({fl.books_b} books): {pts(fl.diff)} points, 95% {fl.ci ? `${pts(fl.ci[0])} to ${pts(fl.ci[1])}` : '–'}.
      {F.flags.length > 1 ? ` ${F.flags.length - 1} more such ${F.flags.length === 2 ? 'gap' : 'gaps'} in section 7 (red), in ${F.flags.slice(1).map(x => x.cell).join(', ')}.` : ''} This is observational (the router chose these models
      by language and date); {issue
        ? <>a paired-arm test on shared pages is drafted in <a href={`https://github.com/Embassy-of-the-Free-Mind/sourcelibrary-v3/issues/${issue}`}>#{issue}</a>.</>
        : 'a paired-arm test on shared pages would settle it.'}
    </p>
  );
}

export default function FactorPanels({ F, minN, first }: { F: Factors; minN: number; first: number }) {
  const [lane, setLane] = useState<Lane>('ocr');
  const [within, setWithin] = useState(true);
  const [dLane, setDLane] = useState<Lane>('ocr');
  const [by, setBy] = useState<'quarter' | 'month'>('quarter');
  const [dWithin, setDWithin] = useState(true);
  const [oLane, setOLane] = useState<Lane>('ocr');
  const [oWithin, setOWithin] = useState(false);
  const [other, setOther] = useState<keyof Factors['other']>('correction');
  const engineName = (id: string) => F.engines[id]?.name ?? id.replace(/^model:/, '');
  // The models a period panel can show: those with two periods inside one cell in this lane and granularity.
  const dated = (l: Lane) => [...new Set(F.by_date[by][l].cells.flatMap(c => c.contrasts.map(k => k.group)))].sort();
  const [model, setModel] = useState<string | null>(null);
  const models = dated(dLane);
  const m = model && models.includes(model) ? model : models[0] ?? null;
  const period = (level: string) => level.split('|')[1] ?? level;
  const C = F.coverage;
  const rawModels = (l: Lane) => Object.entries(F.engines).filter(([, e]) => e.lane === l).sort((a, b) => sum(b[1].models) - sum(a[1].models));
  const W = (on: boolean, set: (v: boolean) => void) => (
    <Toggle label="Comparison" value={on ? 'within' : 'pooled'} onChange={v => set(v === 'within')}
      options={[{ key: 'within', label: 'Within each cell' }, { key: 'pooled', label: 'Pooled over cells (cell-adjusted)' }]} />
  );
  const noteOf = (l: Lane, level: string) => {
    const n = F.notes[l]?.[`${by}:${level}`];
    if (!n) return null;
    const top = (o: Record<string, number>) => Object.entries(o).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([k, v]) => `${k} (${v})`).join(', ');
    const pv = top(n.prompt_versions), pl = top(n.pipelines);
    return pv || pl ? [pv && `prompt ${pv}`, pl && `pipeline ${pl}`].filter(Boolean).join(' · ') : null;
  };

  return (
    <>
      <Section n={first} title="By model" sub={<>The unit is a judged page. A transcription error counts against the model that transcribed the page; an error only in the English counts against the translation model, on pages whose English is served and whose transcription had no serious error. A field a correction pass touched is its own row (“then a correction pass”). Dot: share of that model&apos;s judged pages with a serious error; band: 95% interval from resampling books (pages of one book are not independent). Comparisons are made only inside one language × hand cell; pooled, a difference is the average of the within-cell differences weighted by the cells&apos; readable books. Grey: under {minN} books, indicative only (pooled: also when cells at that floor carry under half the weight). The router picks a model mostly by language and date, so a gap here is observational.</>}>
        <div className="flex flex-wrap gap-3">
          <Toggle label="Text" value={lane} onChange={setLane} options={LANES} />
          {W(within, setWithin)}
        </div>
        <p className="text-xs q-muted leading-snug">
          {n0(C.known[lane])} judged pages credited to a model; {n0(C.unknown[lane])} unknown (written before 28 September with a thin record, #201, written or corrected by a person, rewritten since the check, or no record of what readers were shown), left out{C.excluded?.wrong_page ? <>; {n0(C.excluded.wrong_page)} pages carrying another leaf&apos;s text are counted for neither model</> : null}.
          Models: {rawModels(lane).map(([id, e]) => `${e.name} (${Object.keys(e.models).join(', ')})`).join('; ')}.
        </p>
        <FactorView f={F.by_model[lane]} name={engineName} minN={minN} within={within} />
      </Section>

      <Section n={first + 1} title="By processing date" sub={<>The month or quarter the page&apos;s text was written, shown inside one model and one cell, each period against the one before, so a later period is not mistaken for a newer model. Under each cell, the prompt versions and pipeline labels the pages record for each period. Pooled: the cell-adjusted difference between consecutive periods of the model.</>}>
        <div className="flex flex-wrap gap-3">
          <Toggle label="Text" value={dLane} onChange={setDLane} options={LANES} />
          <Toggle label="Period" value={by} onChange={setBy} options={[{ key: 'quarter', label: 'Quarter' }, { key: 'month', label: 'Month' }]} />
          {W(dWithin, setDWithin)}
        </div>
        {models.length ? (
          <>
            <Toggle label="Model" value={m ?? ''} onChange={setModel} options={models.map(x => ({ key: x, label: engineName(x) }))} />
            <FactorView f={F.by_date[by][dLane]} name={period} minN={minN} within={dWithin} group={m ?? undefined} head="Period" />
            {dWithin && m && (
              <ul className="text-[11px] q-muted grid gap-0.5">
                {[...new Set(F.by_date[by][dLane].cells.flatMap(c => c.levels.filter(l => l.group === m).map(l => l.level)))].sort().map(l => {
                  const t = noteOf(dLane, l);
                  return t ? <li key={l}>{period(l)}: {t}</li> : null;
                })}
              </ul>
            )}
          </>
        ) : <p className="text-sm q-muted">No model has two periods inside one cell yet.</p>}
      </Section>

      <Section n={first + 2} title="Other factors" sub={<>The same within-cell comparison for {OTHER.find(o => o.key === other)!.what}.</>}>
        <div className="flex flex-wrap gap-3">
          <Toggle label="Factor" value={other} onChange={setOther} options={OTHER.map(o => ({ key: o.key, label: o.label }))} />
          <Toggle label="Text" value={oLane} onChange={setOLane} options={LANES} />
          {W(oWithin, setOWithin)}
        </div>
        <FactorView f={F.other[other][oLane]} name={x => x} minN={minN} within={oWithin} head={OTHER.find(o => o.key === other)!.label} />
      </Section>
    </>
  );
}

const sum = (o: Record<string, number>) => Object.values(o).reduce((a, b) => a + b, 0);
