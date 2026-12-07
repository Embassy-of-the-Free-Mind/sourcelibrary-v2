/**
 * The machines table on /admin/work (v3 #630): every machine in infrastructure/machines.json with cost and use side
 * by side, the same rows `situation` prints.
 *
 * PRIOR ART: src/lib/work-board.ts renders gpu-lease-watchdog's infra FLAGS (a server with no lease, or idle) on the
 * same page; it lists only flagged Hetzner/Scaleway servers and has no registry, so a machine that is fine is not
 * shown and gex45 never is. The rows themselves come from scripts/lib/machines.mjs machineRows(), shared with
 * situation.mjs, so the page and the terminal cannot disagree; this file only reads the documents.
 *
 * Documents (ops_reports): `machine:<name>` (heartbeats: work-board-push.mjs on the job boxes, machines-heartbeat.mjs
 * --ssh on main for the database and web boxes) and `machines:truth` (machines-check.mjs, daily on main).
 */
import { getDb } from '@/lib/mongodb';
import registry from '../../infrastructure/machines.json';
import { machineRows, costByProject, gpuCell, HEARTBEAT_PREFIX, TRUTH_DOC_ID } from '../../scripts/lib/machines.mjs';

export interface MachineRow {
  name: string; aliases: string[]; role: string; project: string; provider: string;
  up: string; up_why: string | null; load_per_core: number | null; mem_pct: number | null; disk_pct: number | null;
  monthly: number; currency: string; monthly_usd: number; lease: string; days_idle: number | null; heartbeat: string;
  gpu: unknown; owner_issue: string | null; flags: string[];
}
export interface MachinesBoard {
  rows: MachineRow[];
  total_usd: number;
  cost: Record<string, { usd: number; machines: number }>;
  truth: { at: string; ok: boolean; unregistered: number; gone: number; unverifiable: string[] } | null;
}

/** Pure over the documents and the clock (tests/unit/machines.test.ts). */
export function machinesBoard(docs: { _id: string; [k: string]: unknown }[], now: Date = new Date()): MachinesBoard {
  const heartbeats: Record<string, unknown> = {};
  type Truth = { at: string | Date; result: { ok: boolean; unregistered: unknown[]; gone: unknown[]; unverifiable: { name: string }[] } };
  let truth = null as Truth | null;
  for (const d of docs) {
    if (d._id === TRUTH_DOC_ID) truth = d as unknown as Truth;
    else if (String(d._id).startsWith(HEARTBEAT_PREFIX)) heartbeats[String(d._id).slice(HEARTBEAT_PREFIX.length)] = d;
  }
  const rows = machineRows(registry, { heartbeats, truth: truth as never }, now.getTime()) as MachineRow[];
  return {
    rows,
    total_usd: Math.round(rows.reduce((a, r) => a + r.monthly_usd, 0)),
    cost: costByProject(registry) as MachinesBoard['cost'],
    truth: truth ? {
      at: new Date(truth.at).toISOString(), ok: truth.result.ok,
      unregistered: truth.result.unregistered.length, gone: truth.result.gone.length,
      unverifiable: truth.result.unverifiable.map((u: { name: string }) => u.name),
    } : null,
  };
}

export const gpuText = (g: unknown): string => gpuCell(g);

export async function getMachineDocs() {
  const db = await getDb();
  return (await db.collection('ops_reports').find({ $or: [{ type: 'machine-heartbeat' }, { _id: TRUTH_DOC_ID as unknown as never }] }).toArray()) as unknown as { _id: string; [k: string]: unknown }[];
}
