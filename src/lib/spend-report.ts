/**
 * Private spend & unit-cost report (/admin/spend, #5225).
 *
 * PRIOR ART: src/lib/auth-helpers.ts (requireInnerCircle / isPlatformSuperadmin) — the
 * role gates there answer "is this an admin?"; this page needs a NAMED allow-list
 * narrower than any role, and a second, narrower list for the people/hours sections.
 *
 * The public repo (AGPL) holds only the renderer. Every figure, invoice, vendor
 * note, narrative sentence and person's name lives in ONE private Mongo document
 * written by the ops repo's `costs/spend-dashboard/build-data.py --push`. The
 * allow-lists live in a sibling document so a data refresh can never widen access
 * and an access change never needs a data rebuild. Both are read server-side, after
 * the gate, and nothing here is reachable through an API route.
 *
 * Why Mongo and not R2 or env: the ops scripts already hold MONGODB_URI (they
 * read `books` for the backlog tally), the document is ~40 KB, and a refresh must
 * not require a deploy — an env var would. Fail-closed throughout: no access
 * document → only platform superadmins pass; no data document → the page says so.
 */
import { redirect } from 'next/navigation';
import type { Session } from 'next-auth';
import { getDb } from '@/lib/mongodb';
import { getSession, isPlatformSuperadmin } from '@/lib/auth-helpers';

export const OPS_REPORTS_COLLECTION = 'ops_reports';
export const SPEND_REPORT_ID = 'spend-dashboard';
export const SPEND_ACCESS_ID = 'spend-dashboard-access';
export const SPEND_REPORT_SCHEMA_VERSION = 1;

export type Grade = 'settled' | 'est' | 'unknown' | 'export';

export interface MonthlyVendorCell { v: number; grade: Grade; note?: string }
export interface MonthlyRow { month: string; vendors: Record<string, MonthlyVendorCell> }
export interface DailyRow { day: string; byDriver: number[]; byProject: number[] }
export interface SkuRow { month: string; project: string; service: string; sku: string; cost: number }
export interface PerBookRow { category: string; what: string; low: number; high: number }
export interface BacklogRow {
  lane: 'hidden' | 'live'; category: string; books: number; pages: number;
  ocr_pages_needed: number; translation_pages_needed: number; low_usd: number; high_usd: number;
}
export interface BacklogSummary { books: number; ocr_pages: number; tr_pages: number; low_usd: number; high_usd: number }
export interface ExampleRow {
  title: string; url: string; lang: string; source: string; note?: string; pages: number;
  ocr: number; translation: number; images: number; other: number; total: number;
}
/** One edition language (books.language, first listed), from the ops lang-projection.py. */
export interface LanguageRow {
  language: string; books: number; live_books?: number; hidden_books?: number; pages: number;
  pages_ocr: number; pages_translated: number; books_done: number; books_started: number;
  ocr_pages_needed: number; translation_pages_needed: number;
  low_usd: number; high_usd: number; live_low_usd?: number; live_high_usd?: number;
}
export interface OutputMonth { month: string; ocr_pages: number; translated_pages: number }
export interface HoursMonth { hours: number; active_days: number; prompts: number }
export interface Person { name: string; role: string; monthly_usd: number | null; note?: string }

/**
 * Prose that carries figures or names. Authored in the ops repo
 * (`costs/spend-dashboard/narrative.json`), never here. Rendered as plain text
 * except `findings` / `checks_findings`, whose items may carry `<b>` and `<a>`.
 */
export interface SpendNarrative {
  languages_intro?: string;
  findings_as_of?: string;
  findings?: string[];
  still_unknown?: string;
  output_intro?: string;
  per_book_intro?: string;
  checks_intro?: string;
  checks_findings?: string[];
  backlog_intro?: string;
  phase_intro?: string;
  hours_intro?: string;
  people_intro?: string;
  notes?: string[];
  /** Denominator for the all-in cost per book tile (books ≥90% translated). */
  per_book_denominator?: number;
  /** Column labels for `phases`, in display order; keys match `phases`. */
  phase_columns?: { key: string; label: string }[];
  /** Daily AI budgets for the pace table; `note` marks e.g. the current dial. */
  pace_budgets?: { usd_per_day: number; note?: string }[];
}

export interface SpendData {
  generated: string;
  gcpFrom: string;
  gcpTo: string;
  drivers: string[];
  projects: string[];
  daily: DailyRow[];
  skus: SkuRow[];
  monthly: { note?: string; vendors: string[]; months: MonthlyRow[]; excluded: string[]; people?: Person[] };
  /** { aug: {stage: usd}, sep: {...} } — keys are the ops script's month labels. */
  phases?: Record<string, Record<string, number>> | null;
  hours?: { months: Record<string, HoursMonth> } | null;
  projection?: {
    per_book: PerBookRow[];
    backlog: BacklogRow[];
    summary: Record<'hidden' | 'live', BacklogSummary>;
    checks?: { examples: ExampleRow[] };
    measured?: string;
  } | null;
  output?: {
    months: OutputMonth[];
    books_90pct_translated: number;
    books_any_translation: number;
    pages_translated_total: number;
    pages_ocr_total: number;
    measured?: string;
  } | null;
  /** Progress and remaining cost by language; absent in documents pushed before 2026-09-29. */
  languages?: LanguageRow[] | null;
  /** Per-book completion histograms, 1% bins (index 100 = complete), over books with any OCR. */
  completion?: { ocr: number[]; translation: number[]; books_with_ocr: number; non_english_with_ocr: number } | null;
  text?: SpendNarrative;
}

export interface SpendReportDoc {
  _id: string;
  schema_version: number;
  generated_at: Date | string;
  generated_by: string;
  data: SpendData;
}

export interface SpendAccessDoc {
  _id: string;
  /** Emails allowed to open the page. Platform superadmins pass regardless. */
  viewers: string[];
  /** Emails allowed to see the hours and people sections. NO superadmin fallback. */
  people_viewers: string[];
}

function norm(e: unknown): string {
  return typeof e === 'string' ? e.trim().toLowerCase() : '';
}

export async function getSpendAccess(): Promise<SpendAccessDoc | null> {
  try {
    const db = await getDb();
    const doc = await db
      .collection<SpendAccessDoc>(OPS_REPORTS_COLLECTION)
      .findOne({ _id: SPEND_ACCESS_ID } as Record<string, unknown>);
    if (!doc) return null;
    return {
      _id: doc._id,
      viewers: Array.isArray(doc.viewers) ? doc.viewers.map(norm).filter(Boolean) : [],
      people_viewers: Array.isArray(doc.people_viewers) ? doc.people_viewers.map(norm).filter(Boolean) : [],
    };
  } catch {
    return null; // fail closed: no list → nobody but superadmins
  }
}

export interface SpendViewer {
  session: Session;
  email: string;
  /** May see the hours and people sections. */
  canSeePeople: boolean;
}

/**
 * Decide, without redirecting. Exported so the admin nav and the tests ask the
 * same question the page asks. `null` = not allowed.
 */
export async function resolveSpendViewer(session: Session | null): Promise<SpendViewer | null> {
  const email = norm(session?.user?.email);
  if (!session?.user || !email) return null;
  const access = await getSpendAccess();
  const superadmin = await isPlatformSuperadmin(email);
  const listed = Boolean(access?.viewers.includes(email));
  if (!superadmin && !listed) return null;
  const canSeePeople = Boolean(access?.people_viewers.includes(email));
  return { session, email, canSeePeople };
}

/** Page-side gate. Signed-out → sign-in; signed-in but not listed → /unauthorized. */
export async function requireSpendViewer(): Promise<SpendViewer> {
  const session = await getSession();
  if (!session?.user) redirect('/auth/signin');
  const viewer = await resolveSpendViewer(session);
  if (!viewer) redirect('/unauthorized');
  return viewer;
}

export async function getSpendReport(): Promise<SpendReportDoc | null> {
  const db = await getDb();
  const doc = await db
    .collection<SpendReportDoc>(OPS_REPORTS_COLLECTION)
    .findOne({ _id: SPEND_REPORT_ID } as Record<string, unknown>);
  if (!doc || !doc.data) return null;
  return doc;
}

/** The daily paid-vs-got ledger row (#5499), written by scripts/audit/paid-vs-got.mjs --apply. */
export const PAID_VS_GOT_TYPE = 'paid_vs_got_daily';
export interface PaidVsGotLane {
  lane: string; paid_usd: number; batch_usd: number; estimate_usd: number;
  pages_written: number | null; per_1k_usd: number | null; waste_usd: number; waste_pct: number;
}
export interface PaidVsGotDoc {
  _id: string;
  day: string;
  generated_at: Date | string;
  verdict: { status: 'PASS' | 'WARN' | 'FAIL'; fails: string[]; warns: string[] };
  headline: PaidVsGotLane[];
  collection?: { open: number; at_gemini: number; oldest_h: number };
}

/** The most recent ledger row, or null (never written, or unreadable — the section then hides). */
export async function getLatestPaidVsGot(): Promise<PaidVsGotDoc | null> {
  try {
    const db = await getDb();
    const [doc] = await db
      .collection<PaidVsGotDoc>(OPS_REPORTS_COLLECTION)
      .find({ type: PAID_VS_GOT_TYPE } as Record<string, unknown>, {
        projection: { day: 1, generated_at: 1, verdict: 1, headline: 1, 'collection.open': 1, 'collection.at_gemini': 1, 'collection.oldest_h': 1 },
      })
      .sort({ day: -1 })
      .limit(1)
      .toArray();
    return doc && Array.isArray(doc.headline) ? doc : null;
  } catch {
    return null;
  }
}

/** The weekly cost-per-book and runway row (v3 #1577), written by scripts/maintenance/pipeline-runway.mjs --apply. */
export const RUNWAY_TYPE = 'pipeline-runway';
export interface RunwayPlan {
  calls: number; tokens: number; rows: number; units: number;
  usd_week: number | null; pages_per_call: number | null; per_1k_units_usd: number | null;
}
export interface RunwayLine {
  key: string; stage: string | null; side: 'ocr' | 'translation' | 'book' | 'outside'; label: string;
  counted: boolean; calls: number; tokens: number; measured_share: number | null;
  usd_week: number | null; account_weeks: number | null; per_1k_base_usd: number | null; base: string | null;
  units: Record<string, number>; by_plan: Record<string, RunwayPlan>; unpriced_tokens: number; not_counted_why: string | null;
}
export interface RunwayWork {
  books: number; pages: number; ocr_pages: number; translate_pages: number; usd: number | null; account_weeks: number | null;
  weeks_at_pools?: number | null; weeks_at_page_pace_ocr?: number | null; weeks_at_page_pace_translation?: number | null;
}
export interface RunwayDoc {
  _id: string;
  generated_at: Date | string;
  window: { since: string; until: string; days: number };
  complete: boolean;
  missing_boxes: string[];
  prices: {
    fee_week_usd: number; fee_source: string;
    agy: { share_per_mtok: number; usd_per_mtok: number | null; status: string; window: string; n: string; source: string };
    claude: { list_usd_per_account_week: { mid: number; lo: number; hi: number; status?: string } | null; source: string };
  };
  coverage: { box: string; days_with_rows: number; days_missing: string[]; newest_run: string | null }[];
  base: { first_read_pages: number; translated_pages: number; source: string };
  lines: RunwayLine[];
  headline: {
    ocr_per_1k_usd: number | null; book_overhead_per_1k_usd: number | null; translation_per_1k_usd: number | null;
    one_pass_per_1k_non_english_usd: number | null; one_pass_per_1k_english_usd: number | null;
    avg_live_book_pages: number | null; per_avg_book_non_english_usd: number | null; per_avg_book_english_usd: number | null;
    week_usd: number | null; week_account_weeks: number | null; note: string;
  };
  backlog: {
    source: string; priced_at: string;
    rows: (RunwayWork & { scope: 'live' | 'all'; part: 'ready' | 'held' })[];
    live: RunwayWork; live_ready: RunwayWork;
  };
  pools: { n: number; names: string[]; source: string };
  fixed: { boxes_week_usd: number | null; boxes: number; source: string } | null;
  waste: { source: string; unused_usd: number | null; week?: { from: string; to: string } } | null;
  not_counted: { what: string; why: string }[];
}

/** The newest weekly runway rows, newest first (the first is shown, the rest are the trend). [] when none or unreadable. */
export async function getRunwayReports(limit = 8): Promise<RunwayDoc[]> {
  try {
    const db = await getDb();
    const docs = await db
      .collection<RunwayDoc>(OPS_REPORTS_COLLECTION)
      .find({ type: RUNWAY_TYPE } as Record<string, unknown>, { projection: { 'waste.line': 0 } })
      .sort({ 'window.until': -1 })
      .limit(limit)
      .toArray();
    return docs.filter(d => Array.isArray(d.lines) && d.headline && d.backlog);
  } catch {
    return [];
  }
}

/** The per-book cost ledger of new books (v3 #1585), written daily by scripts/maintenance/book-cost-ledger.mjs --apply. */
export const BOOK_LEDGER_ID = 'book-cost-ledger:latest';
export interface BookLedgerSummary {
  n: number; usd_total: number | null; pages: number;
  median_usd: number | null; p90_usd: number | null; per_1k_pages_usd: number | null;
  median_days: number | null; p90_days: number | null;
}
export interface BookLedgerBook {
  book_id: string; title: string | null; language: string | null; pages: number | null; route: string | null;
  first_call_at: string | null; usd: number | null; calls: number; ocr_metered: boolean; preview_before_cohort?: boolean | null;
  frozen: { finished_at: string; usd: number | null; per_1k_pages_usd: number | null; days: number | null; route: string | null; ocr_metered: boolean } | null;
  usd_after_finish: number | null;
}
export interface BookLedgerDoc {
  _id: string; until: string; generated_at: Date | string;
  cohort: { start: string; rule: string };
  finished_rule: string;
  prices: { fee_week_usd: number; agy: { share_per_mtok: number; usd_per_mtok: number | null; status: string; window: string } };
  coverage: { box: string; days: number; days_with_books: number; days_missing: string[] }[];
  complete: boolean;
  counts: { cohort: number; finished: number; finished_ocr_metered: number; finished_ocr_unmetered: number; in_progress: number; in_progress_usd: number | null };
  summary: BookLedgerSummary & { loaded_median_usd: number | null; loaded_per_1k_pages_usd: number | null };
  summary_ocr_unmetered: BookLedgerSummary;
  by_language: (BookLedgerSummary & { key: string })[];
  by_route: (BookLedgerSummary & { key: string })[];
  overhead: {
    since: string; counted_usd: number | null; attributed_usd: number | null; cohort_usd: number | null; older_books_usd: number | null;
    unattributed_usd: number | null; unattributed_share: number | null; load_factor: number | null; note: string;
  };
  /** The newest finished books only (the loader keeps 20); the full list stays in the document. */
  books: BookLedgerBook[];
}

export async function getBookLedger(): Promise<BookLedgerDoc | null> {
  try {
    const db = await getDb();
    const [doc] = await db.collection(OPS_REPORTS_COLLECTION).aggregate([
      { $match: { _id: BOOK_LEDGER_ID } },
      { $addFields: { books: { $slice: [{ $sortArray: { input: { $filter: { input: '$books', as: 'b', cond: { $ne: ['$$b.frozen', null] } } }, sortBy: { 'frozen.finished_at': -1 } } }, 20] } } },
      { $project: { 'books.by_stage': 0, 'books.frozen.by_stage': 0 } },
    ]).toArray();
    return doc && (doc as unknown as BookLedgerDoc).counts ? (doc as unknown as BookLedgerDoc) : null;
  } catch {
    return null;
  }
}

/** Strip the people-only sections for viewers not on that list. Never mutates. */
export function redactForViewer(data: SpendData, viewer: SpendViewer): SpendData {
  if (viewer.canSeePeople) return data;
  const { hours: _hours, ...rest } = data;
  void _hours;
  const { people: _people, ...monthly } = data.monthly;
  void _people;
  let text: SpendNarrative | undefined;
  if (data.text) {
    const { hours_intro: _h, people_intro: _p, ...keep } = data.text;
    void _h; void _p;
    text = keep;
  }
  return { ...rest, hours: null, monthly, text };
}
