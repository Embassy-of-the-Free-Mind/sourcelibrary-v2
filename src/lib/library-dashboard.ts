/**
 * Readers and types for the /admin library dashboard (#3943).
 *
 * PRIOR ART: src/lib/dashboard-snapshot.ts — owns the hourly canon/coverage
 * totals and is reused here unchanged; this file adds the DAILY breakdown doc
 * (`system_config.library_dashboard`, written on Hetzner by
 * scripts/analytics/snapshot-library-dashboard.mjs) and the small reads the
 * page needs (metrics snapshot/history, homepage stats). Every function here
 * is a findOne or a bounded find: the page never aggregates on request (#2980).
 */
import type { Db } from 'mongodb';

export const LIBRARY_DASHBOARD_ID = 'library_dashboard';
/** The daily job runs at 05:55 UTC; two missed runs is the signal to look at the Hetzner log. */
export const LIBRARY_DASHBOARD_STALE_AFTER_MS = 2 * 24 * 60 * 60 * 1000;

export interface Totals { books: number; pages: number; ocr: number; translated: number; archived: number; blank: number }
export interface LanguageRow { name: string; books: number; pages: number; ocr: number; translated: number }
/** Per-group completion of live books: page sums plus the mean per-book share transcribed / translated and the readable count (ladder predicate). */
export interface CompletionGroup { books: number; pages: number; ocr: number; translated: number; meanOcrPct: number; meanTrPct: number; readable: number; english: number }
export interface CenturyRow extends Partial<CompletionGroup> { label: string; books: number; pages: number }
export interface LanguageAllRow extends CompletionGroup { name: string }
/** 20 bins of 5%: how many live books have that share of pages transcribed / translated. */
export interface Completion { bins: number; ocr: number[]; translated: number[]; books: number }
export type Rung = 'no_text' | 'transcribing' | 'transcribed' | 'translating' | 'readable' | 'complete';
export interface Ladder { en: Partial<Record<Rung, number>>; other: Partial<Record<Rung, number>>; unstamped: number }
export interface StepRow { live: number; hidden: number; pages_live: number; pages_hidden: number }
export interface PipelineDay { day: string; books: number; total: number | null; ocr: number | null; translated: number | null; funnel: Record<string, number | null> }
export interface GeminiDay { day: string; ocr: number; translation: number; enrich: number; other: number; pagesOcr: number; pagesTranslated: number }

/** Pages left in live books (#5599). A book whose source is dead, restricted or unreachable is counted, not costed. */
export interface Finish { books: number; ocrPages: number; trPages: number; blockedBooks: number }
/**
 * Live editions clustered by work_id (#5599). Clustering under-merges, so `works` is an upper bound.
 * `toOpen` works have no edition readable in English; their pages are those left in the edition with the fewest.
 */
export interface Works { works: number; editions: number; multiEdition: number; readable: number; toOpen: number; toOpenOcrPages: number; toOpenTrPages: number; unreachable: number }

/** Model cost per page, low to high, September 2026 measured (ops spend report): OCR lite batch; translation lite batch to Flash. */
export const RATES = { ocr: [0.00106, 0.00138], tr: [0.00058, 0.00174] } as const;

export interface LibraryDashboard {
  generatedAt: Date | string;
  elapsedSec: number;
  totals: { live: Totals; all: Totals; readableLive: number; readableAll: number; held: number; /** Held as not acquired (manifest-only catalogue records, #7860); absent before 2026-10-31, when `held` included them. */ notAcquired?: number; feedbackOpen: number; visibleCollections: number };
  byLanguage: LanguageRow[];
  noLanguage: number;
  byCentury: CenturyRow[];
  yearMissing: number;
  ladder: { rungs: Rung[]; live: Ladder; all: Ladder };
  statusLive: { status: string; n: number }[];
  libraries: { name: string; books: number }[];
  noLibrary: number;
  addedByMonth: { month: string; books: number; pages: number }[];
  collections: { name: string; slug: string; texts: number; readable: number; art: number }[];
  nextStep: { steps: Record<string, StepRow>; ocrBacklog: { name: string; books: number; pages: number }[] };
  /** Added 2026-10-01 (second snapshot version); absent on a doc written by the first. */
  completion?: Completion;
  languagesAll?: LanguageAllRow[];
  /** Added 2026-10-02 (#5599); absent on older docs. */
  finish?: Finish;
  works?: Works;
  pipeline: { days: PipelineDay[]; funnel: string[] };
  gemini: GeminiDay[];
}

export interface MetricsHistoryRow {
  date: string; mau: number; avgDau: number; signupsTotal: number; verified: number; humanPvs7: number; dwellMedianSec: number;
  storage?: { r2_bytes: number; r2_objects: number; text_bytes_est: number; pages_total: number };
  /** Likely-human visitors per country over the 24h before the snapshot; from 2026-11-11 (#8522). */
  geoLikely?: Record<string, number>;
}

/** One traffic tier of `MetricsSnapshot.standard` (scripts/lib/standard-metrics.mjs `summarise`). */
export interface StandardTier {
  /** Plausible: one visitor per address + browser per UTC day, so a month's visitors are the sum of its days. */
  visitors: number; visitorsPerDayMedian: number; visitorsPerDayMedianLast14: number; visitorsPerDayMean: number;
  visits: number; pageviews: number; viewsPerVisit: number; bounceRate: number;
  engagedVisits: number; engagementRate: number; visitDurationMeanSec: number; visitDurationMedianSec: number;
  counter: {
    totalItemInvestigations: number; uniqueItemInvestigations: number; totalItemRequests: number; uniqueItemRequests: number;
    uniqueTitleInvestigations: number; uniqueTitleRequests: number; doubleClicksRemoved: number;
  };
  /** Kept on the `likely` and `strict` tiers only. */
  daily?: { date: string; visitors: number; pageviews: number; visits: number; uniqueItemRequests: number }[];
}

export interface LikelyDay { date: string; all: number; likely: number; strict: number; pageviews: number; likelyPageviews: number }

/** The subset of system_config.metrics_snapshot the dashboard renders (full shape: scripts/analytics/snapshot-metrics.mjs). */
export interface MetricsSnapshot {
  generatedAt: Date | string;
  users: { total: number; verified: number; everLoggedIn: number; new30: number; new7: number };
  engagement: { mau: number; avgDau: number; dwellMedianSec: number };
  deltas: { signups7: { now: number; prev: number }; pageviews7: { now: number; prev: number } };
  conversion: { uniqVisitors: number; returningVisitors: number; newSignups?: number };
  traffic: {
    humanPvs: number; dailyPageviews: { date: string; hits: number }[];
    topBooks?: { key: string; hits: number; title: string; author: string }[];
    topCollections?: { slug: string; hits: number }[];
    /** Sources ordered by visitors: utm tag first, then referrer (scripts/lib/pageview-source.mjs). `hits` are pageviews, not arrivals. `visitors` is absent on snapshots before the tag was read. */
    topReferrers?: { referrer: string; hits: number; visitors?: number }[];
    /** Readers arriving from an assistant, all assistants together; absent on older snapshots. Tags are stored from `utmSince` only. */
    fromAssistants?: { visitors: number; pageviews: number; utmSince: string; bySource: { source: string; visitors: number; pageviews: number }[]; byDay?: { date: string; visitors: number }[] };
  };
  series: {
    signupsByDay: { date: string; n: number }[];
    /** Fingerprints per full UTC day: all, likely human, strict (referred or phone). Absent before #48. */
    likelyDaily?: LikelyDay[];
  };
  /**
   * The readers headline (#48): fingerprints that behave like readers, by the
   * rule in scripts/lib/likely-human.mjs. `mau`/`dau` above count every
   * fingerprint, fleets included. Absent on snapshots written before #48.
   */
  likely?: {
    method: string;
    mau: number; mauStrict: number; mauAll: number;
    pageviews30: number; pageviewsAll30: number;
    /** Median per day over the last `dauDays` full days. */
    dau: number; dauStrict: number; dauAll: number; dauDays: number;
  };
  /**
   * Audience numbers in standard definitions (#820): visitors, visits and
   * pageviews as Plausible and GA4 define them (computed without cookies), and
   * book use as COUNTER 5.1 counts it. One block per traffic tier; `likely` is
   * the headline. Definitions: .claude/docs/metric-definitions.md. Absent on
   * snapshots written before #826.
   */
  standard?: {
    method: string;
    from: string; to: string; days: number;
    tiers: Record<'stored' | 'counter' | 'standard' | 'likely' | 'strict', StandardTier>;
    robots?: { counterOnly: number; crawlerOnly: number; both: number };
    topBooks: { book: string; slug: string | null; title: string; author: string; totalItemRequests: number; uniqueTitleRequests: number; totalItemInvestigations: number; uniqueTitleInvestigations: number }[];
    booksRequested: number;
  };
  /** Likely-human visitors by country, 30 days (#8522); absent on snapshots before 2026-11-11. */
  geo?: { windowDays: number; since?: string; method: string; countries: { country: string; all: number; likely: number; referred: number }[] };
  /** Keyword tallies over /welcome introductions; counts only, never text (#8541). */
  introductions?: { n: number; kinds?: Record<string, number>; interests?: Record<string, number> };
  /** Reader pages by country, last 30 days, from our own page views (#804; the rule is READER_PAGE in snapshot-metrics.mjs). */
  geoReaders?: { windowDays: number; since?: string; source: string; method: string; countries: { country: string; all: number; likely: number; referred: number }[] };
  /** Reader pages by month and country since 2026-06: the tracker archive to 2026-11-23, our own page views from 2026-12 (#804). */
  readersMonthly?: { source: string; method: string; months: Record<string, Record<string, number>> };
  /** `human` excludes known bots and, from #48, our own probe and tools (`ownTools` counts what was removed). */
  search: { human: number; ownTools?: number; zeroResult: number; topQueries: { query: string; count: number }[]; zeroQueries: { query: string; count: number }[] };
  missionActions: { download: number; cite: number; share: number };
  social: { feedbackUnread: number; likes?: number; likeVisitors?: number };
  /** Model-backed reader features (librarian, search expansion, voice, MCP), last 30 days. */
  ai?: { feature: string; calls: number; cost: number; avgMs: number }[] | null;
  readingMembers?: { users: number; sessions: number; books: number; median: number; p90: number; deep: number; veryDeep: number; multiDayUsers: number; multiBookUsers: number; top10PctPageShare: number;
    /** Sessions faster than machinePacePpm pages/minute: signed-in bulk fetching, not reading. */
    fastSessions?: number; pacedSessions?: number; fastPages?: number; totalPages?: number; machinePacePpm?: number };
}

export interface HomepageStats { totalBooks: number; translatedToEnglish: number; languageCount: number; authorCount: number; artworkCount: number; illustrationCount: number; firstTranslationCount: number; firstTranslatedWorksProvisional?: number; updatedAt?: Date | string }

const byId = (id: string) => ({ _id: id as unknown as import('mongodb').ObjectId });

export async function readLibraryDashboard(db: Db): Promise<{ data: LibraryDashboard; ageMs: number; stale: boolean } | null> {
  const doc = await db.collection('system_config').findOne(byId(LIBRARY_DASHBOARD_ID));
  if (!doc?.generatedAt) return null;
  const ageMs = Date.now() - new Date(doc.generatedAt).getTime();
  return { data: doc as unknown as LibraryDashboard, ageMs, stale: ageMs > LIBRARY_DASHBOARD_STALE_AFTER_MS };
}

export async function readMetricsSnapshot(db: Db): Promise<{ data: MetricsSnapshot; ageMs: number } | null> {
  const doc = await db.collection('system_config').findOne(byId('metrics_snapshot'));
  if (!doc?.generatedAt) return null;
  return { data: doc as unknown as MetricsSnapshot, ageMs: Date.now() - new Date(doc.generatedAt).getTime() };
}

export async function readHomepageStats(db: Db): Promise<HomepageStats | null> {
  const doc = await db.collection('system_config').findOne(byId('homepage_stats'));
  return (doc as unknown as HomepageStats) ?? null;
}

/** One row per day since the register began (2026-06-28); a few hundred small docs at most. */
export async function readMetricsHistory(db: Db): Promise<MetricsHistoryRow[]> {
  const rows = await db.collection('metrics_history')
    .find({}, { projection: { date: 1, mau: 1, avgDau: 1, signupsTotal: 1, verified: 1, humanPvs7: 1, dwellMedianSec: 1, storage: 1, geoLikely: 1 } })
    .sort({ date: 1 }).limit(2000).toArray();
  return rows as unknown as MetricsHistoryRow[];
}
