/**
 * The data part of /admin/system-map (v3 #716): every collection and table in infrastructure/data-registry.json,
 * grouped into the three layers plus operations, sized by what it weighs, with the four-line scorecard on top.
 *
 * PRIOR ART: src/lib/machines-board.ts is the same split for machines (registry file + the daily check's ops_reports
 * document → one pure model the page renders); this copies it. The service diagram already on the page
 * (src/app/admin/system-map/SystemMapFlow.tsx) is hand-written boxes and knows nothing of the registry.
 *
 * The page never asks either database what it holds: sizes come from the check's snapshot (ops_reports
 * `data-registry:truth`, scripts/maintenance/data-registry-check.mjs, daily on main) and fall back to the registry's
 * own sizes of 2026-11-21 when the check has not run yet.
 */
import { getDb } from '@/lib/mongodb';
import { scorecard, registryCounts, TRUTH_DOC_ID } from '../../scripts/lib/data-registry.mjs';

type Obj = Record<string, unknown>;
export interface RegistryRow {
  engine: 'mongo' | 'postgres'; name: string; purpose: string; owner?: string; layer: string | null; block: string | null;
  status: 'live' | 'half-built' | 'dead';
  robustness?: { kind?: string | null; rebuild_from?: string | null } | null;
  stability?: { public_id?: string | null; kept_by?: string | null } | null;
  provenance?: { required?: boolean; field?: string | null; share?: number; measured_at?: string; how?: string; why_not?: string } | null;
  integrity?: { rule?: string | null; enforced?: string | null; where?: string | null } | null;
  evidence?: string | null; note?: string | null;
  size?: { count: number | null; bytes: number | null; read_at: string };
  writes?: string[]; reads?: string[];
  code?: { writers: number; readers: number; other_refs: number; archived_refs: number; scheduled: string[]; app: boolean };
}
export interface PathStep { engine: 'mongo' | 'postgres'; name: string; op: string; does: string; at: string }
export interface DataPath { key: string; title: string; steps: PathStep[]; gaps?: string | null }
export interface Registry { rows: RegistryRow[]; backups: Obj; paths?: DataPath[]; layers: Record<string, string>; [k: string]: unknown }

export interface DataBox {
  id: string; engine: 'mongo' | 'postgres'; name: string; purpose: string; unknown: boolean; status: RegistryRow['status'];
  other: boolean; bytes: number | null; count: number | null; row: RegistryRow;
}
export interface DataLayer { key: string; title: string; rule: string; bytes: number; boxes: DataBox[] }
export interface ScoreLine { word: string; n: number; m: number; line: string; detail: string; missing: string[] }
export interface DataMap {
  sizes_at: string; sizes_from: 'check' | 'registry';
  layers: DataLayer[];
  scorecard: ScoreLine[];
  counts: { rows: number; unknown_purpose: number; by_status: Record<string, number>; by_engine: Record<string, number>; other_project: number };
  truth: { at: string; ok: boolean; unregistered: string[]; gone: string[]; unverifiable: string[] } | null;
  paths: DataPath[];
}

const LAYER_ORDER: { key: string; title: string }[] = [
  { key: 'corpus', title: 'Corpus' },
  { key: 'people', title: 'People' },
  { key: 'telemetry', title: 'Telemetry' },
  { key: 'operations', title: 'Operations' },
  { key: 'unplaced', title: 'Not placed' },
];
const UNPLACED_RULE = 'No layer: another project\'s tables in our database, or a purpose nobody could place from the code.';

/** Pure over the registry, the check's document and the clock (tests/unit/data-registry.test.ts). */
export function dataMap(reg: Registry, truthDoc: Obj | null, now: Date = new Date()): DataMap {
  const sizes = (truthDoc?.sizes ?? null) as Record<string, Record<string, { count: number | null; bytes: number | null }>> | null;
  const boxes: DataBox[] = reg.rows.map((r) => {
    const s = sizes?.[r.engine]?.[r.name] ?? r.size ?? null;
    return {
      id: `${r.engine}:${r.name}`, engine: r.engine, name: r.name, purpose: r.purpose,
      unknown: r.purpose.trim().toLowerCase() === 'unknown', status: r.status, other: String(r.owner ?? '').startsWith('other'),
      bytes: s?.bytes ?? null, count: s?.count ?? null, row: r,
    };
  });
  const layerOf = (b: DataBox) => (b.other || !b.row.layer ? 'unplaced' : b.row.layer);
  const layers = LAYER_ORDER.map(({ key, title }) => {
    const bs = boxes.filter((b) => layerOf(b) === key).sort((a, b) => (b.bytes ?? 0) - (a.bytes ?? 0) || a.name.localeCompare(b.name));
    return { key, title, rule: key === 'unplaced' ? UNPLACED_RULE : reg.layers[key], bytes: bs.reduce((a, b) => a + (b.bytes ?? 0), 0), boxes: bs };
  });
  const card = (truthDoc?.scorecard as ScoreLine[] | undefined)
    ?? scorecard(reg, { tests: { mongo: null, postgres: (reg.backups as Obj)?.postgres ? ((reg.backups as Obj).postgres as Obj).last_restore_test : null }, now: now.getTime() });
  type Result = { ok: boolean; unregistered: { engine: string; name: string }[]; gone: { engine: string; name: string }[]; unverifiable: { engine: string; why: string }[] };
  const result = truthDoc?.result as Result | undefined;
  return {
    sizes_at: sizes && truthDoc?.at ? new Date(truthDoc.at as string).toISOString() : String(reg.read_at),
    sizes_from: sizes ? 'check' : 'registry',
    layers,
    scorecard: card,
    counts: registryCounts(reg),
    truth: result && truthDoc ? {
      at: new Date(truthDoc.at as string).toISOString(), ok: result.ok,
      unregistered: result.unregistered.map((u) => `${u.engine}:${u.name}`), gone: result.gone.map((g) => `${g.engine}:${g.name}`),
      unverifiable: result.unverifiable.map((u) => `${u.engine}: ${u.why}`),
    } : null,
    paths: reg.paths ?? [],
  };
}

export async function getDataRegistryTruth(): Promise<Obj | null> {
  const db = await getDb();
  return (await db.collection('ops_reports').findOne({ _id: TRUTH_DOC_ID as unknown as never })) as Obj | null;
}
