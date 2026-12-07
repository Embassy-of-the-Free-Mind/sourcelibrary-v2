import { getDb } from '@/lib/mongodb';

/**
 * The work ledger on /admin/pipeline (#1374): all the work left, one row per stage, with what readers open, so agy and
 * Opus quota is decided on the whole. Read from system_config `enrichment_snapshot.work_ledger`, which
 * scripts/workers/enrichment-snapshot.mjs writes every 2 hours (rows built by scripts/lib/work-ledger.mjs). A unit cost
 * is shown only where it was measured, with its source and date; otherwise it says unmeasured. Server component.
 */
type Cost = { value: number; unit: string; source: string; date: string; also?: string } | string;
interface Stage { key: string; label: string; books: number | null; pages_left: number | null; reads_90d: number | null; pool: string; unit_cost: Cost; note: string | null }
interface Cell { cell: string; status: string; route: string; pages: number; unit_cost: Cost }
export interface WorkLedgerDoc { stages?: Stage[]; reread_cells?: Cell[]; live_books?: number; reads_window_days?: number; computed_at?: Date | string; error?: string }

export async function getWorkLedger(): Promise<WorkLedgerDoc | null> {
  const db = await getDb();
  const doc = await db.collection('system_config').findOne({ _id: 'enrichment_snapshot' as never }, { projection: { work_ledger: 1 } });
  return (doc?.work_ledger as WorkLedgerDoc | undefined) ?? null;
}

const n = (v: number | null | undefined) => (v == null ? '–' : Math.round(v).toLocaleString('en-US'));
const muted = { color: 'var(--text-muted)' };
const faint = { color: 'var(--text-faint)' };
const cost = (c: Cost) => (typeof c === 'string' ? c : `${c.value} ${c.unit}`);
const costTitle = (c: Cost) => (typeof c === 'string' ? undefined : `${c.source}, ${c.date}${c.also ? `; ${c.also}` : ''}`);

export function WorkLedger({ ledger, error }: { ledger: WorkLedgerDoc | null; error?: string | null }) {
  const stages = ledger?.stages;
  return (
    <section id="work-ledger" className="rounded-xl border p-4" style={{ borderColor: 'var(--border-light)', background: 'white' }}>
      <h2 className="text-xs font-medium uppercase tracking-wider" style={muted}>Work ledger</h2>
      {!stages ? (
        <p className="text-xs mt-2" style={faint}>
          {error ? `Could not read the ledger: ${error}` : ledger?.error ? `The snapshot could not build the ledger: ${ledger.error}` : 'No ledger yet (scripts/workers/enrichment-snapshot.mjs).'}
        </p>
      ) : (
        <>
          <p className="text-xs mt-1 mb-3 max-w-4xl leading-snug" style={faint}>
            All the work left over {n(ledger?.live_books)} live books (visible, with pages). Reads = human book and page reads of those books in
            the last {ledger?.reads_window_days ?? 90} days. Unit costs are measured figures with their source and date (hover), or say unmeasured.
            Computed {ledger?.computed_at ? new Date(ledger.computed_at).toISOString().slice(0, 16).replace('T', ' ') : '–'} UTC.
          </p>
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead style={muted}><tr>
                <th className="text-left py-1 px-2 font-medium">Stage</th><th className="text-right py-1 px-2 font-medium">Books</th>
                <th className="text-right py-1 px-2 font-medium">Pages left</th><th className="text-right py-1 px-2 font-medium">Reads, 90 days</th>
                <th className="text-left py-1 px-2 font-medium">Pool</th><th className="text-left py-1 px-2 font-medium">Unit cost</th>
                <th className="text-left py-1 px-2 font-medium">Note</th>
              </tr></thead>
              <tbody>
                {stages.map((s) => (
                  <tr key={s.key} className="border-t align-top" style={{ borderColor: 'var(--border-light)' }}>
                    <td className="py-1.5 px-2">{s.label}</td>
                    <td className="py-1.5 px-2 text-right tabular-nums">{s.books == null ? 'not measured' : n(s.books)}</td>
                    <td className="py-1.5 px-2 text-right tabular-nums">{s.pages_left == null ? (s.key.startsWith('enrichment') ? 'per book' : '–') : n(s.pages_left)}</td>
                    <td className="py-1.5 px-2 text-right tabular-nums">{s.reads_90d == null ? 'not measured' : n(s.reads_90d)}</td>
                    <td className="py-1.5 px-2">{s.pool}</td>
                    <td className="py-1.5 px-2" title={costTitle(s.unit_cost)}>{cost(s.unit_cost)}</td>
                    <td className="py-1.5 px-2 max-w-md" style={faint}>{s.note}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {ledger?.reread_cells && ledger.reread_cells.length > 0 && (
            <details className="mt-4 text-xs">
              <summary style={muted}>OCR re-read by router cell: {ledger.reread_cells.length} cells whose decided route is not running yet</summary>
              <table className="w-full mt-2">
                <thead style={muted}><tr>
                  <th className="text-left py-1 px-2 font-medium">Cell</th><th className="text-left py-1 px-2 font-medium">Status</th>
                  <th className="text-left py-1 px-2 font-medium">Decided route</th><th className="text-right py-1 px-2 font-medium">Pages in frame</th>
                  <th className="text-left py-1 px-2 font-medium">Unit cost</th>
                </tr></thead>
                <tbody>
                  {ledger.reread_cells.map((c) => (
                    <tr key={c.cell} className="border-t" style={{ borderColor: 'var(--border-light)' }}>
                      <td className="py-1 px-2">{c.cell}</td><td className="py-1 px-2">{c.status}</td><td className="py-1 px-2">{c.route}</td>
                      <td className="py-1 px-2 text-right tabular-nums">{n(c.pages)}</td>
                      <td className="py-1 px-2" title={costTitle(c.unit_cost)}>{cost(c.unit_cost)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </details>
          )}
        </>
      )}
    </section>
  );
}
