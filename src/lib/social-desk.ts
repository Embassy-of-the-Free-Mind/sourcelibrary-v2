/**
 * The social desk (#1225): what social media sent the site each week, the days a network
 * suddenly sent far more than usual, campaign tags, and the numbers a caption may quote.
 *
 * PRIOR ART: src/lib/visitor-cast-report.ts and src/lib/model-usage-report.ts — the same
 * split (one `ops_reports` document written by a script, the page computes nothing), copied
 * here. The source of a pageview is scripts/lib/pageview-source.mjs (`pageviewSource`, utm tag
 * first, PR #130) and the network grouping sits in the same file (`socialNetwork`); the visitor
 * is the address plus user agent for one UTC day (.claude/docs/metric-definitions.md). Neither
 * is redefined here. scripts/analytics/usage-deepdive.mjs and snapshot-metrics.mjs list
 * sources over 30 days but have no per-network week view, no burst rule and no campaigns.
 *
 * Writer: scripts/analytics/social-desk.ts --apply. Reader: /analytics/social.
 * Pure functions (weeks, bursts) live here so the writer and the tests share them.
 */
import { getReadDb } from '@/lib/mongodb';

export const SOCIAL_DESK_REPORT_ID = 'social-desk';

const DAY_MS = 86_400_000;

// ── The burst rule ───────────────────────────────────────────────────────────────
// A day is a burst for a network when it sent at least BURST_RATIO times its usual
// AND at least BURST_FLOOR visitor-days. "Usual" is the median of the BASELINE_DAYS
// days before it, zeros included, so one earlier burst does not raise its own bar.
// Chosen once, before looking at the November Threads days (#1225 positive control);
// do not tune these to make a day appear or disappear.
export const BURST_RATIO = 3;
export const BURST_FLOOR = 25;
export const BASELINE_DAYS = 28;

export interface DayCount { date: string; n: number }
export interface Ranked { key: string; n: number }

export interface WeekWindow { from: string; to: string } // from inclusive, to exclusive, YYYY-MM-DD

export interface WeekSeries {
  /** Latest week first: weeks[0] is the 7 days ending yesterday. */
  weeks: number[];
  /** Mean of weeks[1..4]. */
  prior_avg: number;
  by_day: DayCount[];
}

export interface NetworkWeek extends WeekSeries {
  network: string;
  /** Visitor-days from this network that also began a sign-up that day, by week. */
  signup_starts: number[];
  /** How the visitor-days were recognised in the latest week: referrer, utm tag or in-app browser. */
  via: { referrer: number; utm: number; in_app: number };
}

export interface Burst {
  date: string;
  network: string;
  visitor_days: number;
  /** Median of the 28 days before. */
  usual: number;
  /** visitor_days / max(usual, 1). */
  ratio: number;
  landing: Ranked[];
  countries: Ranked[];
  signups_that_day: number;
  volunteers_that_day: number;
  signup_starts_from_network: number;
}

export interface CampaignRow {
  campaign: string;
  source: string;
  medium: string | null;
  visitor_days: number;
  pageviews: number;
  signup_starts: number;
  first_seen: string;
  last_seen: string;
}

export interface QuotableNumbers {
  books: number;
  readableInEnglish: number;
  firstTranslations: number;
  languages: number;
  /** system_config.homepage_stats.updatedAt, as the public pages read it. */
  as_of: string | null;
}

export interface SocialDeskReport {
  _id: string;
  type: 'social_desk';
  generated_at: string;
  generated_by: string;
  /** The 5 week windows, latest first. */
  weeks: WeekWindow[];
  window: { from: string; to: string };
  unit: string;
  utm_note: string;
  networks: NetworkWeek[];
  /** Any social network; a visitor-day that came from two networks counts once. */
  social_total: WeekSeries & { signup_starts: number[] };
  signups: WeekSeries;
  volunteers: WeekSeries;
  bursts: Burst[];
  /** The same days grouped per network into runs (burstEpisodes), latest first. */
  episodes: BurstEpisode[];
  burst_rule: { ratio: number; floor: number; baseline_days: number; text: string };
  campaigns: CampaignRow[];
  /** Numbers from inside the networks (followers, reach, per-post views). Not connected: needs account access. */
  platform_numbers: null;
  quotable: QuotableNumbers | null;
  excluded: { pool_fingerprints: number; non_public_host_rows: number };
}

/** YYYY-MM-DD of a moment, UTC. */
export function utcDate(d: Date): string {
  return d.toISOString().slice(0, 10);
}

/**
 * Five 7-day windows ending at `end` (exclusive, a UTC midnight), latest first.
 * Run on a Monday, weeks[0] is Monday to Sunday of last week.
 */
export function weekWindows(end: Date, count = 5): WeekWindow[] {
  const endMs = Date.UTC(end.getUTCFullYear(), end.getUTCMonth(), end.getUTCDate());
  return Array.from({ length: count }, (_, i) => ({
    from: utcDate(new Date(endMs - (i + 1) * 7 * DAY_MS)),
    to: utcDate(new Date(endMs - i * 7 * DAY_MS)),
  }));
}

/** Every date from `from` (inclusive) to `to` (exclusive). */
export function dateRange(from: string, to: string): string[] {
  const out: string[] = [];
  for (let t = Date.parse(`${from}T00:00:00Z`); t < Date.parse(`${to}T00:00:00Z`); t += DAY_MS) out.push(utcDate(new Date(t)));
  return out;
}

export function median(values: number[]): number {
  if (!values.length) return 0;
  const s = [...values].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/** Sum a per-day map into the week windows, latest first. */
export function weekSums(perDay: Map<string, number>, weeks: WeekWindow[]): number[] {
  return weeks.map((w) => dateRange(w.from, w.to).reduce((s, d) => s + (perDay.get(d) || 0), 0));
}

export function weekSeries(perDay: Map<string, number>, weeks: WeekWindow[]): WeekSeries {
  const sums = weekSums(perDay, weeks);
  const prior = sums.slice(1);
  const oldest = weeks[weeks.length - 1].from;
  const newest = weeks[0].to;
  return {
    weeks: sums,
    prior_avg: prior.length ? Math.round((prior.reduce((a, b) => a + b, 0) / prior.length) * 10) / 10 : 0,
    by_day: dateRange(oldest, newest).map((date) => ({ date, n: perDay.get(date) || 0 })),
  };
}

/**
 * Days in [from, to) on which a network's count is a burst under the rule above.
 * `perDay` must cover BASELINE_DAYS before `from`; a missing day counts as zero.
 */
export function findBurstDays(
  perDay: Map<string, number>,
  from: string,
  to: string,
  rule = { ratio: BURST_RATIO, floor: BURST_FLOOR, baselineDays: BASELINE_DAYS },
): { date: string; n: number; usual: number; ratio: number }[] {
  const out: { date: string; n: number; usual: number; ratio: number }[] = [];
  for (const date of dateRange(from, to)) {
    const n = perDay.get(date) || 0;
    if (n < rule.floor) continue;
    const t = Date.parse(`${date}T00:00:00Z`);
    const before = Array.from({ length: rule.baselineDays }, (_, i) => perDay.get(utcDate(new Date(t - (i + 1) * DAY_MS))) || 0);
    const usual = median(before);
    if (n >= rule.ratio * usual) out.push({ date, n, usual, ratio: Math.round((n / Math.max(usual, 1)) * 10) / 10 });
  }
  return out;
}

/**
 * Flagged days of one network that run together (no more than one quiet day between
 * them), as one episode: what someone goes looking for is the post, not each day.
 * Presentation only: every day in an episode passed the rule on its own.
 */
export interface BurstEpisode {
  network: string;
  from: string;
  to: string; // inclusive
  days: number;
  visitor_days: number;
  peak: Burst;
}

export function burstEpisodes(bursts: Burst[]): BurstEpisode[] {
  const byNet = new Map<string, Burst[]>();
  for (const b of bursts) {
    if (!byNet.has(b.network)) byNet.set(b.network, []);
    byNet.get(b.network)!.push(b);
  }
  const out: BurstEpisode[] = [];
  for (const [network, list] of byNet) {
    const sorted = [...list].sort((a, b) => a.date.localeCompare(b.date));
    let cur: Burst[] = [];
    const flush = () => {
      if (!cur.length) return;
      const peak = cur.reduce((m, b) => (b.visitor_days > m.visitor_days ? b : m), cur[0]);
      out.push({ network, from: cur[0].date, to: cur[cur.length - 1].date, days: cur.length, visitor_days: cur.reduce((s, b) => s + b.visitor_days, 0), peak });
      cur = [];
    };
    for (const b of sorted) {
      const last = cur[cur.length - 1];
      if (last && Date.parse(`${b.date}T00:00:00Z`) - Date.parse(`${last.date}T00:00:00Z`) > 2 * DAY_MS) flush();
      cur.push(b);
    }
    flush();
  }
  return out.sort((a, b) => b.to.localeCompare(a.to) || b.visitor_days - a.visitor_days);
}

/** Change of the latest week against the mean of the four before, as a whole percent; null when there is no base. */
export function changePct(series: Pick<WeekSeries, 'weeks' | 'prior_avg'>): number | null {
  if (!series.prior_avg) return null;
  return Math.round(((series.weeks[0] - series.prior_avg) / series.prior_avg) * 100);
}

/** The stored snapshot, or null when it has never been written. */
export async function getSocialDeskReport(): Promise<SocialDeskReport | null> {
  const db = await getReadDb();
  return (await db.collection('ops_reports').findOne({ _id: SOCIAL_DESK_REPORT_ID as never })) as unknown as SocialDeskReport | null;
}

/**
 * Wording a caption may use for each number, and what it may not say. The first-translation
 * line follows the hedge in src/app/api/mcp/route.ts (a researched claim, not proof;
 * .claude/docs/invariants/first-translation-claims.md). The "do not say" lines are the two
 * wrong claims the 2026-11-27 audit found in drafts.
 */
export const QUOTE_RULES = {
  books: 'rare books and manuscripts you can read',
  readableInEnglish: 'books you can read in English',
  firstTranslations: 'books in which we found no earlier English translation (a researched claim, not proof: say "possible first English translations")',
  languages: 'languages',
  doNotSay: [
    '"translated for the first time in English" about the whole library: only the first-translation count may carry that idea, hedged',
    '"ancient texts" for the whole library: say "rare books and manuscripts"',
    '"the biggest collection" of anything: nobody has measured it',
    'Derek as "founder": his title is cofounder and director',
  ],
};
