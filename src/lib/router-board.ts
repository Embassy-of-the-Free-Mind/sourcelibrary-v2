/**
 * PRIOR ART: src/lib/work-board.ts / src/lib/pipeline-now.ts — read ops_reports documents pushed from a box for an
 * admin page (the pattern followed). Neither knows the router table.
 *
 * Router board (/admin/router, #7913): per router cell, the route production runs against the route the router
 * decided, with the evidence behind the decision. The one document is written hourly by
 * scripts/maintenance/router-board-push.mjs (its drift report plus each cell's evidence). Read-only:
 * nothing but the page consumes it.
 */
import { getDb } from '@/lib/mongodb';

export const ROUTER_BOARD_TYPE = 'router-board';
export const ROUTER_BOARD_ID = 'router-board:latest';
/** The pusher runs hourly; older than this and the page says so in red: a dead pusher must not look like a calm table. */
export const ROUTER_BOARD_STALE_MIN = 150;

export type CellStatus = 'mismatch' | 'unshipped' | 'waived' | 'served' | 'stored' | 'undecided' | 'idle';

export interface CellLane {
  box: string; lane: string; runs: string; runs_kn: string | null; status: string;
  schedule: string; comment: string; waiver_until?: string;
}
export interface CellEvidence {
  route: string; k_of_n: string | null; n: number | null; n_eff: number | null; accept_mean: number | null;
  wrong_text_pages: string | null;
  defects: { books: number; words: number; misleads_per_1k: number | null; wrong_text_per_1k: number | null } | null;
}
/** One tested (or untested) route of a cell, from router-board-push.mjs routeRows (#240). */
export interface RouteRow {
  id: string; stage: string | null; lane: string | null;
  /** false: `rate` and `ci90` are the PRIOR, not a measurement */
  tested: boolean;
  k: number | null; n: number | null; rate: number | null; ci90: [number, number] | null;
  wrong_text: number | null; invented_or_wrong_leaf: string | null; hard_floor_block: boolean;
  written_of_drawn: string | null; paired: Record<string, string> | null;
  /** posteriors [low, mid, high] per 1,000 words */
  defects: { books: number; words: number; misleads_per_1k: number[] | null; wrong_text_per_1k: number[] | null } | null;
  /** units per accepted page; null = no new call (the stored text) */
  cost: { unit: string; low: number | null; mid: number | null; high: number | null } | null;
  in_use: boolean; decided: boolean;
  /** engine ids infrastructure/engines.json marks unavailable among the route's steps (#2182); absent before it */
  engine_off?: string[];
}
export interface RouterCell {
  cell: string; title: string | null; status: CellStatus;
  decision: string; decision_label: string; route: string; table: string; decided_set: string | null;
  /** engine ids infrastructure/engines.json marks unavailable on the decided route (#2182); absent before it */
  engine_off?: string[];
  evidence: CellEvidence | null;
  judge: { stratum: string; valid: boolean | null } | null;
  pages_waiting: number;
  lanes: CellLane[]; production: string[];
  /** every route in the table row (#240); absent in a document pushed before it */
  routes?: RouteRow[];
  waivers: { lane: string | null; set: string; until: string; live: boolean; reason: string }[];
  routing_row: boolean;
  /** the newest build after the pointer, as it sees this cell (v3#460); absent in a document pushed before it */
  newest_build?: { table: string; decision: string | null; route: string | null; n: number | null } | null;
}
/** One stale-route finding (scripts/lib/stale-routes.mjs, v3#460): the decision behind the route wants another look. */
export interface StaleRoute {
  cell: string | null;
  rule: 'production' | 'waiver' | 'evidence' | 'thin' | 'undecided' | 'tables' | 'pointer';
  why: string;
  pages_waiting: number;
}
export interface RouterBoardDoc {
  _id: string; type: typeof ROUTER_BOARD_TYPE; generated_at: Date | string; commit: string | null;
  as_of: string; table: string; pointer_set: string | null; crontabs: string[];
  tally: Partial<Record<CellStatus, { cells: number; pages_waiting: number }>>;
  routing_tables: { file: string; as_of: string | null; changed: string | null; days_behind_pointer: number | null }[];
  cells: RouterCell[];
  /** dated builds set after the pointer (v3#460) */
  builds_since_pointer?: string[];
  /** stale routes, computed by the push (v3#460); absent in a document pushed before it */
  stale?: StaleRoute[];
}

export async function getRouterBoard(): Promise<RouterBoardDoc | null> {
  const db = await getDb();
  return (await db.collection('ops_reports').findOne({ _id: ROUTER_BOARD_ID as never })) as unknown as RouterBoardDoc | null;
}

/**
 * One nightly bind (v3 #360): what the guard did with the rebuild's moves. Written by lane-judge-sampler.mjs rebuild
 * (bindRecord), `_id` router-bind:<date>. outcome: applied (a tier:auto PR), held (over 3 cells or 200,000 pages: an
 * issue and one page), hand-blocked (an open bind PR carries `blocked`), none (nothing to move).
 */
export interface RouterBindRecord {
  _id: string; type: 'router-bind'; generated_at: Date | string; name: string; main_sha: string;
  outcome: 'applied' | 'held' | 'hand-blocked' | 'none'; pr: number | null; issue: number | null; accepted: string | null;
  cells: number; pages: number; limits: { maxCells: number; maxPages: number }; over: string[];
  moved: { cell: string; from: string | null; to: string | null; kn_from: string | null; kn_to: string | null; pages_waiting: number; decision: string }[];
  waived: { cell: string; until: string }[];
  not_moved: { cell: string; why: string }[];
}

/** The last `limit` nightly binds, newest first. */
export async function getRouterBinds(limit = 14): Promise<RouterBindRecord[]> {
  const db = await getDb();
  return (await db.collection('ops_reports').find({ type: 'router-bind' }).sort({ generated_at: -1 }).limit(limit).toArray()) as unknown as RouterBindRecord[];
}

/** Minutes since the push, or null without one. */
export function ageMin(doc: Pick<RouterBoardDoc, 'generated_at'> | null, now: Date = new Date()): number | null {
  if (!doc?.generated_at) return null;
  const t = new Date(doc.generated_at).getTime();
  return Number.isFinite(t) ? Math.round((now.getTime() - t) / 60000) : null;
}

/** The decided cells (what the drift audit grades) and the rest (undecided, with lanes or pages waiting). */
export function splitCells(cells: RouterCell[]): { decided: RouterCell[]; undecided: RouterCell[] } {
  return { decided: cells.filter((c) => c.status !== 'undecided'), undecided: cells.filter((c) => c.status === 'undecided') };
}

/** Days from `today` (YYYY-MM-DD) to a waiver's `until`; negative = expired. */
export function daysLeft(until: string, today: string): number {
  return Math.round((Date.parse(until) - Date.parse(today)) / 864e5);
}
