/**
 * The morning brief's three parts on top of /admin/work (#404): needs you, broke, fine.
 *
 * PRIOR ART: src/lib/spend-check.ts and src/lib/work-board.ts read ops_reports documents for the same page (the
 * pattern followed). Kept apart from both: this document is hourly, theirs are daily and 10-minutely, and its age
 * limit is its own. The document is written by `scripts/maintenance/situation.mjs --brief --push` on main (the same
 * briefOf() object the 07:23 phone brief is built from, redacted as the send is); this file only shapes it.
 *
 * briefSections() is pure over the document and the clock, pinned by tests/unit/morning-brief.test.ts.
 */
import { getDb } from '@/lib/mongodb';
import type { WaitingItem } from '@/lib/work-board';

export const BRIEF_DOC_ID = 'brief:latest';
/** Pushed hourly; past this the age beside the heading turns red. */
export const BRIEF_STALE_MIN = 120;

const V2 = 'https://github.com/Embassy-of-the-Free-Mind/sourcelibrary-v2';
const V3 = 'https://github.com/Embassy-of-the-Free-Mind/sourcelibrary-v3';

export interface BriefRow { title: string; default: string; ref: string | null }
export interface BriefDoc {
  _id: string;
  generated_at: Date | string;
  /** The phone's three (queue rows first, then the oldest job questions). */
  needs?: BriefRow[];
  /** Every DECISIONS-PENDING Open row, or null when the ops repo could not be read. */
  queue?: BriefRow[] | null;
  job_questions?: number;
  broke?: { what: string; owner: string | null }[];
  policy_flags?: number;
  watch?: string[];
  fine?: {
    day: string | null;
    ocr_pages: number | null; translated_pages: number | null; enrich_books: number | null; ft_books: number | null;
    qa_books: number | null; qa_last: string | null; done_books: number | null; done_delta: number | null;
    pools?: { pool: string; left: number | null }[];
    accounts?: { who: string; week: number | null }[];
    spend: { day: string; paid_usd: number; status?: string } | null;
    dial: { paused?: boolean; daily_budget_usd?: number } | null;
    /** What each project pays a month in machines (v3 #630), from infrastructure/machines.json. */
    machines?: Record<string, { usd: number; machines: number }> | null;
  };
}

export interface NeedRow { title: string; default: string; ref: string | null; href: string | null }
export interface BrokeRow { what: string; owner: string | null; href: string | null }
export type BriefSections =
  | { state: 'missing'; why: string }
  | {
      state: 'ok';
      generated_at: string; age_min: number; stale: boolean;
      /** null: the queue could not be read when the brief was built (said, never shown as "nothing"). */
      needs: NeedRow[] | null;
      job_questions: number;
      broke: BrokeRow[];
      unowned: number;
      fine: string[];
    };

/**
 * "v2#8632" → its v2 issue; "v3#90" → v3; anything else → no link. A bare "#N" is not linked: the decision queue,
 * the cron registry, job reports_to and alarm text all still carry v2 numbers without the prefix (#4406, #5301:
 * absent on v3), while new rows mean v3, and a wrong guess links a 404. The number is still shown.
 */
export function refHref(ref: string | null | undefined): string | null {
  const m = String(ref ?? '').match(/^(v[23])\s?#(\d+)$/);
  return m ? `${m[1] === 'v2' ? V2 : V3}/issues/${m[2]}` : null;
}

const num = (n: number | null | undefined) => (n == null ? '?' : n.toLocaleString('en-US'));
const MACHINE_PROJECT: Record<string, string> = { sourcelibrary: 'Source Library', earthlove: 'earthlove', makemode: 'MakeMode' };
/** "Machines a month: Source Library $584 · earthlove $137 · MakeMode $42 (total $762)" (v3 #630). */
export function machinesLine(m: Record<string, { usd: number }>): string {
  const total = Object.values(m).reduce((a, o) => a + (o.usd || 0), 0);
  return `Machines a month: ${Object.entries(m).map(([p, o]) => `${MACHINE_PROJECT[p] ?? p} $${Math.round(o.usd)}`).join(' · ')} (total $${Math.round(total)})`;
}
const kilo = (n: number | null | undefined) => (n == null ? '?' : n >= 10_000 ? `${Math.round(n / 1000)}K` : num(n));
const pct = (f: number | null | undefined) => (f == null ? '?' : `${Math.round(f * 100)}%`);

/** The FINE part as lines: yesterday per stage, agy pools, Claude weeks, spend and the dial. A missing count reads "?". */
export function fineLines(f: BriefDoc['fine']): string[] {
  if (!f) return ['Yesterday: not in the document.'];
  const qa = `QA ${kilo(f.qa_books)} books${f.qa_books === 0 && f.qa_last ? ` (last ${f.qa_last.slice(5)})` : ''}`;
  const done = `finished ${f.done_delta == null ? '?' : `${f.done_delta >= 0 ? '+' : ''}${num(f.done_delta)}`} books`;
  const pools = f.pools ?? [];
  const accounts = f.accounts ?? [];
  return [
    `Yesterday${f.day ? ` (${f.day.slice(5)})` : ''}: OCR ${kilo(f.ocr_pages)} pages · translated ${kilo(f.translated_pages)} pages · enriched ${kilo(f.enrich_books)} books · FT ${kilo(f.ft_books)} books · ${qa} · ${done}`,
    pools.length ? `agy week left: ${pools.map(p => `${p.pool} ${pct(p.left)}`).join(', ')}` : 'agy pools: unread',
    accounts.length ? `Claude week used: ${accounts.map(a => `${a.who} ${a.week ?? '?'}%`).join(', ')}` : 'Claude accounts: unread',
    `${f.spend ? `Paid ${f.spend.day.slice(5)}: $${Number(f.spend.paid_usd).toFixed(2)}${f.spend.status && f.spend.status !== 'PASS' ? ` (spend check ${f.spend.status})` : ''}` : 'Paid spend: unread'} · dial $${f.dial?.daily_budget_usd ?? '?'}/day${f.dial?.paused ? ', PAUSED' : ''}`,
    ...(f.machines ? [machinesLine(f.machines)] : []),
  ];
}

/** Pure: the document and the clock → the three parts. No document reads as "brief not pushed yet". */
export function briefSections(doc: BriefDoc | null, now: Date = new Date()): BriefSections {
  if (!doc) return { state: 'missing', why: 'brief not pushed yet' };
  const t = new Date(doc.generated_at).getTime();
  if (Number.isNaN(t)) return { state: 'missing', why: 'brief document has no readable generated_at' };
  const age = Math.max(0, Math.round((now.getTime() - t) / 60_000));
  // Documents pushed before `queue` existed carry only the phone's three: show those rather than nothing.
  const rows = doc.queue === undefined ? doc.needs ?? [] : doc.queue;
  const broke = (doc.broke ?? []).map(b => ({ what: b.what, owner: b.owner, href: refHref(b.owner) }));
  return {
    state: 'ok',
    generated_at: new Date(t).toISOString(), age_min: age, stale: age > BRIEF_STALE_MIN,
    needs: rows === null ? null : rows.map(r => ({ title: r.title, default: r.default, ref: r.ref, href: refHref(r.ref) })),
    job_questions: doc.job_questions ?? 0,
    broke,
    unowned: broke.filter(b => !b.owner).length,
    fine: fineLines(doc.fine),
  };
}

/**
 * One list of what waits on Derek (#404 item 3). "Needs you" holds the DECISIONS-PENDING queue; "Waiting on you"
 * below holds DECISION lines on issues. A waiting row whose issue a queue row already names (v2#N / v3#N) is shown
 * once, above. A queue row naming a bare "#N" cannot be placed on a repo, so it is not matched.
 */
export function waitingNotInQueue(waiting: WaitingItem[], s: BriefSections): { rest: WaitingItem[]; above: number } {
  if (s.state !== 'ok' || !s.needs) return { rest: waiting, above: 0 };
  const queued = new Set(s.needs.map(n => n.href).filter(Boolean));
  const rest = waiting.filter(w => !queued.has(w.issue.url));
  return { rest, above: waiting.length - rest.length };
}

export async function getBriefDoc(): Promise<BriefDoc | null> {
  const db = await getDb();
  return (await db.collection('ops_reports').findOne({ _id: BRIEF_DOC_ID as never })) as unknown as BriefDoc | null;
}
