'use client';

import { useMemo, useState } from 'react';
import type { DataBox, DataLayer, DataMap as Model, DataPath } from '@/lib/data-map';

/**
 * The data map (v3 #716): read on a laptop or a phone in about two minutes, to answer "what is in the database,
 * what is each thing for, and is it safe". So: four scorecard lines first, then the layers with every collection a
 * box sized by what it weighs (the small ones folded away), then the five paths. A box opens its registry row in
 * place, under its layer. Tokens are the admin pages' own (stone, white, amber, red, accent-rust); nothing new.
 */

const LINK = 'text-accent-rust hover:underline';
const SMALL_BYTES = 10 * 1024 * 1024;

export function fmtBytes(b: number | null): string {
  if (b == null) return '–';
  if (b >= 1e9) return `${(b / 1e9).toFixed(b >= 1e10 ? 0 : 1)} GB`;
  if (b >= 1e6) return `${(b / 1e6).toFixed(b >= 1e8 ? 0 : 1)} MB`;
  if (b >= 1e3) return `${Math.round(b / 1e3)} KB`;
  return `${b} B`;
}
const fmtCount = (n: number | null) => (n == null ? '–' : n.toLocaleString('en-GB'));

/** Width class by weight: four steps from 10 MB up, so 28 GB and 12 MB both stay readable. */
function sizeClass(b: number | null): string {
  const x = b ?? 0;
  if (x >= 1e10) return 'w-44 sm:w-56 h-20';
  if (x >= 1e9) return 'w-36 sm:w-44 h-16';
  if (x >= 1e8) return 'w-32 sm:w-36 h-14';
  return 'w-28 h-12';
}

function boxTone(b: DataBox, selected: boolean, onPath: boolean): string {
  const base = b.status === 'dead' ? 'bg-stone-100 text-stone-400 border-stone-200'
    : b.status === 'half-built' ? 'bg-white text-stone-800 border-amber-400'
      : 'bg-white text-stone-900 border-stone-300';
  const dash = b.unknown ? ' border-dashed' : '';
  const ring = selected ? ' ring-2 ring-stone-900' : onPath ? ' ring-2 ring-accent-rust' : '';
  return `${base}${dash}${ring}`;
}

function Box({ b, selected, step, onClick }: { b: DataBox; selected: boolean; step: number | null; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} aria-pressed={selected} title={`${b.name}: ${b.purpose}`}
      className={`relative shrink-0 rounded border px-2 py-1 text-left grid content-between min-w-0 ${sizeClass(b.bytes)} ${boxTone(b, selected, step != null)}`}>
      <span className={`text-xs font-medium truncate ${b.other ? 'italic' : ''}`}>{b.unknown ? '? ' : ''}{b.name}</span>
      <span className="text-xs tabular-nums text-stone-500">{fmtBytes(b.bytes)}{b.engine === 'postgres' ? ' · pg' : ''}</span>
      {step != null && <span className="absolute -top-2 -right-2 rounded-full bg-accent-rust text-white text-xs w-5 h-5 grid place-items-center tabular-nums">{step}</span>}
    </button>
  );
}

function Chip({ b, selected, step, onClick }: { b: DataBox; selected: boolean; step: number | null; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} aria-pressed={selected} title={`${b.name}: ${b.purpose}`}
      className={`rounded border px-1.5 py-0.5 text-xs ${boxTone(b, selected, step != null)} ${b.other ? 'italic' : ''}`}>
      {step != null && <span className="text-accent-rust font-medium tabular-nums">{step}·</span>}
      {b.unknown ? '? ' : ''}{b.name} <span className="text-stone-400 tabular-nums">{fmtBytes(b.bytes)}</span>
    </button>
  );
}

function Field({ k, children }: { k: string; children: React.ReactNode }) {
  return (
    <div className="grid grid-cols-[7rem_1fr] gap-2 text-sm min-w-0">
      <dt className="text-stone-500">{k}</dt>
      <dd className="text-stone-800 break-words min-w-0">{children}</dd>
    </div>
  );
}

function Files({ xs, n }: { xs?: string[]; n?: number }) {
  if (!xs?.length) return <span className="text-stone-500">none found in the code</span>;
  return (
    <span className="grid gap-0.5">
      {xs.map((f) => <code key={f} className="text-xs break-all">{f}</code>)}
      {n != null && n > xs.length && <span className="text-xs text-stone-500">and {n - xs.length} more</span>}
    </span>
  );
}

function Detail({ b, onClose }: { b: DataBox; onClose: () => void }) {
  const r = b.row;
  const pr = r.provenance;
  return (
    <div className="rounded border border-stone-300 bg-white p-3 grid gap-2 min-w-0">
      <div className="flex items-baseline gap-2 min-w-0">
        <h3 className="font-medium text-stone-900 break-all">{b.name}</h3>
        <span className="text-xs text-stone-500">{b.engine === 'mongo' ? 'MongoDB' : 'Postgres'} · {b.status}{b.unknown ? ' · purpose unknown' : ''}</span>
        <button type="button" onClick={onClose} className={`ml-auto text-sm ${LINK}`}>Close</button>
      </div>
      <p className="text-sm text-stone-800">{r.purpose === 'unknown' ? 'Nobody could place this from the code.' : r.purpose}</p>
      <dl className="grid gap-1.5">
        <Field k="Size">{fmtCount(b.count)} rows · {fmtBytes(b.bytes)} on disk with indexes</Field>
        <Field k="Layer, block">{r.layer ?? 'not placed'}{r.block ? ` · ${r.block}` : ''}{r.owner && r.owner !== 'sourcelibrary' ? ` · owner: ${r.owner}` : ''}</Field>
        <Field k="Written by"><Files xs={r.writes} n={r.code?.writers} /></Field>
        <Field k="Read by"><Files xs={r.reads} n={r.code?.readers} /></Field>
        <Field k="Robustness">{r.robustness?.kind ?? '–'}{r.robustness?.rebuild_from ? `, from ${r.robustness.rebuild_from}` : ''}</Field>
        <Field k="Stability">{r.stability?.public_id ? `public: ${r.stability.public_id}. Kept by: ${r.stability.kept_by ?? 'nothing named'}` : 'no public id'}</Field>
        <Field k="Provenance">{pr?.required ? `must say who wrote each row${pr.field ? ` (${pr.field})` : ''}: ${pr.share != null ? `${Math.round(pr.share * 100)}% do (${pr.measured_at}, ${pr.how})` : `not measured${pr.how ? `: ${pr.how}` : ''}`}` : pr?.why_not ? `not required: ${pr.why_not}` : 'not required'}</Field>
        <Field k="Integrity">{r.integrity?.rule ? `${r.integrity.rule}. Enforced: ${r.integrity.enforced ?? 'not stated'}${r.integrity.where ? ` (${r.integrity.where})` : ''}` : 'no rule stated'}</Field>
        {r.note && <Field k="Note">{r.note}</Field>}
        {r.evidence && <Field k="Placed from"><code className="text-xs break-all">{r.evidence}</code></Field>}
      </dl>
    </div>
  );
}

function Layer({ layer, selected, setSelected, stepOf }: { layer: DataLayer; selected: string | null; setSelected: (id: string | null) => void; stepOf: Map<string, number> }) {
  const big = layer.boxes.filter((b) => (b.bytes ?? 0) >= SMALL_BYTES);
  const small = layer.boxes.filter((b) => (b.bytes ?? 0) < SMALL_BYTES);
  const sel = layer.boxes.find((b) => b.id === selected) ?? null;
  const smallHasMark = small.some((b) => b.id === selected || stepOf.has(b.id));
  const dead = layer.boxes.filter((b) => b.status === 'dead').length;
  const unknown = layer.boxes.filter((b) => b.unknown).length;
  const toggle = (id: string) => setSelected(selected === id ? null : id);
  return (
    <section className="grid gap-2 content-start min-w-0">
      <div className="flex items-baseline gap-2 flex-wrap">
        <h3 className="text-xs uppercase tracking-wider text-stone-500">{layer.title} <span className="tabular-nums">({layer.boxes.length})</span></h3>
        <span className="text-xs text-stone-500 tabular-nums">{fmtBytes(layer.bytes)}{dead ? ` · ${dead} dead` : ''}{unknown ? ` · ${unknown} unknown` : ''}</span>
      </div>
      <p className="text-xs text-stone-500 -mt-1">{layer.rule}</p>
      <div className="flex flex-wrap gap-1.5">
        {big.map((b) => <Box key={b.id} b={b} selected={b.id === selected} step={stepOf.get(b.id) ?? null} onClick={() => toggle(b.id)} />)}
      </div>
      {small.length > 0 && (
        <details open={smallHasMark || undefined} className="text-sm">
          <summary className={`cursor-pointer ${LINK}`}>{small.length} smaller, under 10 MB</summary>
          <div className="flex flex-wrap gap-1 mt-1.5">
            {small.map((b) => <Chip key={b.id} b={b} selected={b.id === selected} step={stepOf.get(b.id) ?? null} onClick={() => toggle(b.id)} />)}
          </div>
        </details>
      )}
      {sel && <Detail b={sel} onClose={() => setSelected(null)} />}
    </section>
  );
}

function Paths({ paths, shown, setShown, select }: { paths: DataPath[]; shown: string | null; setShown: (k: string | null) => void; select: (id: string) => void }) {
  if (!paths.length) return null;
  return (
    <section className="grid gap-2">
      <h2 className="text-xs uppercase tracking-wider text-stone-500">Five paths through the data</h2>
      <ul className="grid rounded border border-stone-200 bg-white divide-y divide-stone-100">
        {paths.map((p) => (
          <li key={p.key} className="px-3 py-2 grid gap-1 min-w-0">
            <div className="flex items-baseline gap-2">
              <span className="font-medium text-sm text-stone-900">{p.title}</span>
              <span className="text-xs text-stone-500 tabular-nums">{p.steps.length} steps</span>
              <button type="button" onClick={() => setShown(shown === p.key ? null : p.key)} aria-pressed={shown === p.key} className={`ml-auto text-sm ${LINK}`}>
                {shown === p.key ? 'Unmark' : 'Mark on the map'}
              </button>
            </div>
            {shown === p.key && (
              <>
                <ol className="grid gap-0.5 text-sm list-decimal pl-5">
                  {p.steps.map((s, i) => (
                    <li key={i} className="text-stone-700">
                      <button type="button" onClick={() => select(`${s.engine}:${s.name}`)} className={LINK}>{s.name}</button>
                      <span className="text-stone-500"> {s.engine === 'postgres' ? '(pg) ' : ''}{s.op}:</span> {s.does} <code className="text-xs text-stone-500 break-all">{s.at}</code>
                    </li>
                  ))}
                </ol>
                {p.gaps && <p className="text-sm text-amber-700">{p.gaps}</p>}
              </>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

export default function DataMap({ m }: { m: Model }) {
  const [selected, setSelected] = useState<string | null>(null);
  const [shown, setShown] = useState<string | null>(null);
  const stepOf = useMemo(() => {
    const out = new Map<string, number>();
    m.paths.find((p) => p.key === shown)?.steps.forEach((s, i) => { const id = `${s.engine}:${s.name}`; if (!out.has(id)) out.set(id, i + 1); });
    return out;
  }, [m.paths, shown]);
  const c = m.counts;
  return (
    <div className="grid gap-6">
      <header className="grid gap-1">
        <h1 className="text-xl font-medium text-stone-900">What is in the database</h1>
        <p className="text-sm text-stone-700">
          <span className="tabular-nums">{c.rows}</span> collections and tables (<span className="tabular-nums">{c.by_engine.mongo ?? 0}</span> MongoDB, <span className="tabular-nums">{c.by_engine.postgres ?? 0}</span> Postgres) ·{' '}
          <span className="tabular-nums">{c.unknown_purpose}</span> with a purpose nobody could place · <span className="tabular-nums">{c.by_status.dead ?? 0}</span> dead · <span className="tabular-nums">{c.by_status['half-built'] ?? 0}</span> half-built
        </p>
        <p className="text-xs text-stone-500">
          Sizes {m.sizes_from === 'check' ? `from the daily check, ${m.sizes_at.slice(0, 16).replace('T', ' ')} UTC` : `from the registry, ${m.sizes_at} (the daily check has not run yet)`}. One row each in{' '}
          <code>infrastructure/data-registry.json</code>; a new collection needs a row there.
        </p>
        {m.truth
          ? m.truth.ok
            ? <p className="text-sm text-stone-700">The registry matches both databases (checked {m.truth.at.slice(0, 10)}).{m.truth.unverifiable.length ? ` Not read: ${m.truth.unverifiable.join('; ')}.` : ''}</p>
            : <p className="text-sm text-red-700">The registry does not match: {[...m.truth.unregistered.map((x) => `${x} not registered`), ...m.truth.gone.map((x) => `${x} gone`)].join(', ')}.</p>
          : <p className="text-sm text-amber-700">The daily check has not written its result yet.</p>}
      </header>

      <section className="grid gap-2">
        <h2 className="text-xs uppercase tracking-wider text-stone-500">Is it safe?</h2>
        <ul className="grid rounded border border-stone-200 bg-white divide-y divide-stone-100">
          {m.scorecard.map((l) => (
            <li key={l.word} className="px-3 py-2 grid gap-0.5 min-w-0">
              <div className="flex flex-wrap sm:flex-nowrap items-baseline gap-x-2 min-w-0">
                <span className="font-medium text-sm text-stone-900 capitalize w-24 shrink-0">{l.word}</span>
                <span className={`tabular-nums text-sm font-medium whitespace-nowrap ${l.n === l.m ? 'text-stone-900' : 'text-amber-700'}`}>{l.n} of {l.m}</span>
                <span className="text-sm text-stone-700 min-w-0 basis-full sm:basis-auto">{l.line}</span>
              </div>
              <p className="text-xs text-stone-500 sm:pl-26">{l.detail}</p>
              {l.missing.length > 0 && (
                <details className="text-xs sm:pl-26">
                  <summary className={`cursor-pointer ${LINK}`}>{l.missing.length} not yet</summary>
                  <div className="flex flex-wrap gap-1 mt-1">
                    {l.missing.map((id) => <button key={id} type="button" onClick={() => setSelected(id)} className={`rounded border border-stone-200 px-1.5 py-0.5 ${LINK}`}>{id.replace(/^mongo:/, '').replace(/^postgres:/, 'pg ')}</button>)}
                  </div>
                </details>
              )}
            </li>
          ))}
        </ul>
      </section>

      <p className="text-xs text-stone-500 flex flex-wrap gap-x-3 gap-y-1">
        <span><span className="inline-block w-3 h-3 align-middle rounded border border-stone-300 bg-white" /> live</span>
        <span><span className="inline-block w-3 h-3 align-middle rounded border border-amber-400 bg-white" /> half-built</span>
        <span><span className="inline-block w-3 h-3 align-middle rounded border border-stone-200 bg-stone-100" /> dead</span>
        <span><span className="inline-block w-3 h-3 align-middle rounded border border-dashed border-stone-300 bg-white" /> ? purpose unknown</span>
        <span>box width: weight on disk · pg: Postgres</span>
      </p>

      <div className="grid gap-6">
        {m.layers.map((l) => <Layer key={l.key} layer={l} selected={selected} setSelected={setSelected} stepOf={stepOf} />)}
      </div>

      <Paths paths={m.paths} shown={shown} setShown={setShown} select={setSelected} />
    </div>
  );
}
