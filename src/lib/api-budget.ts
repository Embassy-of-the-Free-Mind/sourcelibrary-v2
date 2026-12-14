/**
 * Daily page-equivalent budget for bulk read endpoints (currently /text).
 *
 * Defends the paid-tier business model: the public API is open enough for
 * casual research, single-book deep reads, and the website's own compare/parallel
 * view — but not for whole-corpus extraction. The dataset endpoints (/dataset/v1)
 * remain the supported path for bulk JSONL export.
 *
 * Budgets are per identity per rolling 24h. Same-origin browser callers (the
 * website itself) get the signed-in budget; this is enough for any human reader
 * and stops Origin-spoofing scrapers from getting unlimited access.
 *
 * A key's cap is its own `rate_limit.pages_per_day` when it has one, else its
 * tier's (pickLimit). One pool per key covers every door that charges pages:
 * /text, /quote, /book/<id>/read, the MCP text tools AND the bulk door
 * /api/dataset/v1/pages (#828; before it the bulk door kept a second count, so
 * a 2,000-page key got 2,000 on each side). Images are a pool of their own.
 */
import type { ApiIdentity } from '@/lib/api-auth';
import type { NextRequest } from 'next/server';
import { freeKeyHolder, getAnonPagesServedToday, getPagesServedLast24h, writeApiUsage, writeReservationRow, SEPARATE_BUDGET_ROUTES } from '@/lib/api-usage';
import { DATASET_TIERS, type DatasetTier } from '@/lib/dataset/types';
import { API_LIMITS } from '@/lib/api-limits';

export interface BudgetCheck {
  allowed: boolean;
  used: number;
  limit: number;
  remaining: number;
  /** Why we picked this limit, for the error body and logs. */
  tier: 'apikey' | 'session' | 'anon';
  /** True for a free key: its pages are counted across all of its holder's keys (#828). */
  perHolder?: boolean;
  /** Refused only because this caller's other calls hold the pages right now (#855): retry in seconds, not an hour. */
  busy?: boolean;
}

// Raised 2026-07-05 as part of the open-access + reserved-training posture
// (#2963 follow-on): the caps exist to price BULK extraction, not to stop an
// agentic research session — one assistant reading a 400-page book cold hits
// the old 100 in minutes, while IP-rotating scrapers never feel a per-IP cap.
// 500/1,000 keeps roughly a book-a-day of headroom per caller; the real
// anti-bulk levers are the bot gate (20%/book for declared AI crawlers) and
// the training license (/licensing). Previous tuning (2026-05-11, log-only
// data): 100/200 with heaviest observed legit caller at 65 pages/day.
const ANON_DAILY_PAGES = Number(process.env.API_ANON_PAGES_PER_DAY || API_LIMITS.anon.pagesPerDay);
const SESSION_DAILY_PAGES = Number(process.env.API_SESSION_PAGES_PER_DAY || API_LIMITS.session.pagesPerDay);
// Env override for instant rollback: set it to the anon figure to undo #8161.
const ASSISTANT_DAILY_PAGES = Number(process.env.API_ASSISTANT_PAGES_PER_DAY || API_LIMITS.assistantFetcher.pagesPerDay);

/**
 * Map a caller identity to its daily /text page limit. Exported for unit tests
 * that pin the business-model invariant (free Explorer keys are capped; paid
 * tiers are not). `Number.POSITIVE_INFINITY` means uncapped.
 */
export function pickLimit(identity: ApiIdentity): { limit: number; tier: BudgetCheck['tier'] } {
  // Verified bots (Googlebot etc.) stay unlimited — SEO indexing must never wall.
  if (identity.kind === 'bot') {
    return { limit: Number.POSITIVE_INFINITY, tier: 'apikey' };
  }
  // API keys honour their TIER's published daily page cap on /text — not a blanket
  // pass. Paid tiers (language/domain/full/enterprise) carry pagesPerDay: 0 =
  // unlimited, so they're unaffected. The free Explorer tier keeps its published
  // daily cap here too (DATASET_TIERS.explorer.pagesPerDay, 2,000 since #4366); without this a free key was an uncapped bulk-extraction
  // token (the /text budget treated every valid key as unlimited), letting explorer
  // keys pull ~2M pages for free — exactly the bulk use the paid tiers exist to price.
  // An unknown/absent tier is treated as Explorer (the safe floor), never unlimited.
  if (identity.kind === 'apikey') {
    const cfg = identity.apiKeyTier
      ? DATASET_TIERS[identity.apiKeyTier as DatasetTier]
      : undefined;
    const tierPerDay = (cfg ? cfg.pagesPerDay : DATASET_TIERS.explorer.pagesPerDay);
    // The key's own cap (#828). On a capped tier it can only RAISE the number:
    // free keys minted before the 100 -> 2,000 raise still store 100. On an
    // uncapped tier any stored number is the cap, which is how a partner key
    // gets a daily limit without dropping to the free tier.
    const own = identity.apiKeyPagesPerDay && identity.apiKeyPagesPerDay > 0 ? identity.apiKeyPagesPerDay : 0;
    const perDay = tierPerDay > 0 ? Math.max(own, tierPerDay) : own;
    return perDay > 0
      ? { limit: perDay, tier: 'apikey' }
      : { limit: Number.POSITIVE_INFINITY, tier: 'apikey' };
  }
  if (identity.kind === 'session') {
    return { limit: SESSION_DAILY_PAGES, tier: 'session' };
  }
  // Set only after name AND published address both matched (api-auth.ts). Still
  // counted per IP, so it stays a ceiling, not a pass.
  if (identity.assistantFetcher) {
    return { limit: ASSISTANT_DAILY_PAGES, tier: 'anon' };
  }
  // 'anon' includes same-origin browser fetches. The api-auth gate already lets
  // them through the rate limiter; here we still apply the (more generous than
  // pure-anon) session-level page budget so the website's compare feature works
  // for any logged-in reader and is gently capped for logged-out browsers.
  return { limit: ANON_DAILY_PAGES, tier: 'anon' };
}

/**
 * A global daily ceiling on anonymous text, summed over ALL addresses (v3 #1470, round 5).
 * Every allowance above counts one exact address, so a pool of home connections multiplies it
 * by the pool's size. Same shape as LIBRARIAN_ANON_DAILY_CEILING (src/app/api/embassy/chat/route.ts):
 * an env number, `0` or unset meaning the default, one day (UTC) at a time. Past it an anonymous
 * caller keeps the free sample and loses what lies beyond it; accounts, keys, the pipeline and
 * partner rooms are never asked (callers pass only an anonymous identity).
 */
export const ANON_FULLTEXT_DEFAULT_CEILING = 20000;

export function anonFulltextCeiling(): number {
  return Number(process.env.ANON_FULLTEXT_DAILY_CEILING) || ANON_FULLTEXT_DEFAULT_CEILING;
}

/**
 * Has today's shared anonymous allowance run out? False for any identity but an anonymous one.
 * The count is the same api_usage rows the reservations write (insert-only; no second counter),
 * read through getAnonPagesServedToday, which keeps the total per instance for under a minute.
 * FAILS OPEN: if the count cannot be read it returns false (ceiling not reached). A global
 * ceiling must never turn a slow or unreadable count into a 500 for every anonymous reader —
 * the per-address budget still bounds each caller during the blip. (Earlier this threw like the
 * per-address read; that 500'd the whole /text and /quote surface when the count was unavailable.)
 */
export async function anonFulltextCeilingReached(identity: ApiIdentity): Promise<boolean> {
  if (identity.kind !== 'anon') return false;
  try {
    return (await getAnonPagesServedToday()) >= anonFulltextCeiling();
  } catch {
    return false;
  }
}

/** What an anonymous caller is told once the day's shared allowance is spent. No exclamation marks. */
export const ANON_CEILING_MESSAGE =
  "Today's shared allowance of full text for readers without an account is used up, so this shows the free sample only. "
  + 'Signing in (free) at https://sourcelibrary.org/auth/signin continues, and the allowance starts again at 00:00 UTC.';

/** Non-mutating check — returns the budget state for this identity right now. */
export async function checkPageBudget(input: {
  identity: ApiIdentity;
  request: NextRequest;
}): Promise<BudgetCheck> {
  const { limit, tier } = pickLimit(input.identity);
  if (!Number.isFinite(limit)) {
    return { allowed: true, used: 0, limit: -1, remaining: -1, tier };
  }
  const used = await getPagesServedLast24h(input);
  const remaining = Math.max(0, limit - used);
  const perHolder = freeKeyHolder(input.identity) !== null;
  return { allowed: used < limit, used, limit, remaining, tier, ...(perHolder ? { perHolder } : {}) };
}

/**
 * Whether /text reserves its pages (#855). It does whenever the budget is
 * enforced; the MCP route reads this to know that an in-process get_book_text
 * has already written its own usage row.
 */
export function textDoorReserves(): boolean {
  return process.env.API_AUTH_ENFORCE === '1';
}

export interface PageReservation {
  /** Pages this call may serve. 0 means refuse. Equal to `want` on an uncapped identity. */
  granted: number;
  /** The budget state as this call saw it, its own reservation left out (for headers and 429 bodies). */
  check: BudgetCheck;
  /** Record what the call actually served. Call it once; a second call does nothing. */
  settle(actual: number): Promise<void>;
}

/** Retries for a call that came away with nothing because others held pages at the same moment. */
const RESERVE_RETRIES = 4;
const RESERVE_BACKOFF_MS = 100;

/**
 * Take pages from the caller's daily allowance BEFORE reading them (#855).
 *
 * checkPageBudget reads the total and the pages are logged after the response,
 * so N calls sent at the same moment each saw the full remainder and each took
 * it: a 500-page allowance, asked 20 times at once, served 10,000 pages (red
 * team #1470, rounds 1 and 4). Here the call writes its usage row first,
 * holding `want` pages, and only then sums the pool. Each call's sum comes
 * after its own write, so of any two calls the one that sums later sees the
 * other's row, and the pages granted can never add up past the limit. Under
 * contention near the limit a call can be granted less than a fair share; no
 * person reading sends calls in parallel, so only a script feels that.
 *
 * `route` is the row's route, so the reservation lands in the same pool the
 * caller's served rows do ('image' and 'pages_api' are pools of their own; any
 * other name is the text pool). The row stays as the call's record: callers
 * that reserve must NOT also log pagesServed for the same call (markPagesRecorded).
 */
export async function reservePageBudget(input: {
  identity: ApiIdentity;
  request: NextRequest;
  route: string;
  want: number;
  /** The book the call names, when the path does not (the MCP connector): kept on every row of the reservation. */
  bookRef?: string | null;
}): Promise<PageReservation> {
  const want = Math.max(0, Math.floor(input.want));
  const { limit, tier } = pickLimit(input.identity);
  if (want === 0) {
    // Nothing to hold: no row, and a grant of 0 that is not a refusal.
    return { granted: 0, check: await checkPageBudget(input), settle: async () => {} };
  }
  if (!Number.isFinite(limit)) {
    return { granted: want, check: { allowed: true, used: 0, limit: -1, remaining: -1, tier }, settle: async () => {} };
  }
  const pool = SEPARATE_BUDGET_ROUTES.includes(input.route) ? input.route : undefined;
  // Insert-only: the web boxes' database role may insert into api_usage, never
  // update it (tests/web-box-guard-writes.test.ts). A hold is a sum of rows that
  // share one timestamp: +pages to take, a negative row to give back. They leave
  // the budget sum together after RESERVATION_TTL_MS, so a call that dies stops counting.
  const holdTs = new Date();
  const row = { request: input.request, identity: input.identity, route: input.route, status: 0, ms: 0, wouldBlock: false, blocked: false, reason: 'reservation', bookRef: input.bookRef ?? null };
  let held = 0;
  const holdTo = async (pages: number) => {
    if (pages === held) return;
    await writeReservationRow({ ...row, pagesServed: pages - held }, holdTs);
    held = pages;
  };
  let used = 0;
  let granted = 0;
  for (let attempt = 0; ; attempt++) {
    // Hold the full ask (again, on a retry): the write must come before the sum.
    await holdTo(want);
    const total = await getPagesServedLast24h({ identity: input.identity, request: input.request, route: pool });
    used = Math.max(0, total - want);
    granted = Math.max(0, Math.min(want, limit - used));
    await holdTo(granted);
    // Calls that arrive together each count the others' holds, so all of them can
    // come away with nothing. Each gives its hold back and tries again after a
    // random pause, and they stop arriving together. A call already at its limit
    // pays the pauses only on its way to a refusal.
    if (granted > 0 || attempt >= RESERVE_RETRIES) break;
    await new Promise((r) => setTimeout(r, RESERVE_BACKOFF_MS * (attempt + 1) * (0.5 + Math.random())));
  }
  const perHolder = freeKeyHolder(input.identity) !== null;
  // Nothing granted: is the day spent, or are this caller's other calls holding it?
  // Own hold is 0 by now, so any pending pages are another call's.
  const pending = granted === 0
    ? await getPagesServedLast24h({ identity: input.identity, request: input.request, route: pool, pendingOnly: true })
    : 0;
  // Busy: the pages served and settled are under the limit; holds make up the rest.
  const busy = pending > 0 && used - pending < limit;
  let settled = false;
  return {
    granted,
    check: { allowed: granted > 0, used, limit, remaining: Math.max(0, limit - used), tier, ...(perHolder ? { perHolder } : {}), ...(busy ? { busy } : {}) },
    settle: async (actual: number) => {
      if (settled) return;
      settled = true;
      // The record first, then the hold given back: in between the pages count
      // twice (over, never under).
      const served = Math.max(0, Math.floor(actual));
      if (served > 0) await writeApiUsage({ ...row, status: 200, reason: undefined, pagesServed: served });
      await holdTo(0);
    },
  };
}

/**
 * Friendly 429 body explaining what to do next.
 *
 * `readOnSite` is the reader page for what the caller asked for. An assistant
 * reading for someone cannot sign in or get a key, so without it the refusal is
 * a dead end, while the reader page still opens: HTML is not metered by this
 * budget (its limits are at the edge, see crawler-access-gate.md). That also
 * keeps this from being a bulk path: one page, with the crawl brake in front.
 * The exception is /book/<id>/read, which is many pages at once: src/lib/read-budget.ts.
 */
export function bulkBudgetExceededBody(check: BudgetCheck, readOnSite?: string) {
  const next = check.tier === 'apikey' && check.perHolder
    ? `A free key has ${check.limit} pages a day, counted across the text and dataset endpoints and across all the keys of one account, so a new key does not start the day again. If you need more, write to team@sourcelibrary.org or see https://sourcelibrary.org/licensing.`
    : check.tier === 'apikey'
    ? `This key is capped at ${check.limit} pages a day, counted across the text and dataset endpoints. If you need more, write to team@sourcelibrary.org or see https://sourcelibrary.org/licensing.`
    : check.tier === 'session'
    ? `Generate a free API key at https://sourcelibrary.org/developers (${DATASET_TIERS.explorer.pagesPerDay.toLocaleString('en-US')} pages/day on /text).`
    : 'Sign in (free) at https://sourcelibrary.org/auth/signin for a higher limit, or grab an API key at https://sourcelibrary.org/developers.';
  if (check.busy) {
    return {
      error: `Your other requests are being served right now and hold the rest of today's pages (${check.used}/${check.limit} used in the last 24h). Retry this one in a few seconds, or send requests one at a time.`,
      used: check.used,
      limit: check.limit,
      tier: check.tier,
      busy: true,
      next_steps: { ...(readOnSite ? { read_on_site: readOnSite } : {}) },
      retry_after_seconds: 5,
    };
  }
  return {
    error: `Daily page budget reached (${check.used}/${check.limit} pages in the last 24h). ${readOnSite ? `You can still read this on the site, and that does not count: ${readOnSite} . ` : ''}${next}`,
    used: check.used,
    limit: check.limit,
    tier: check.tier,
    next_steps: {
      ...(readOnSite ? { read_on_site: readOnSite } : {}),
      get_api_key: 'https://sourcelibrary.org/developers',
      upgrade: 'https://sourcelibrary.org/licensing',
      sign_in: 'https://sourcelibrary.org/auth/signin',
      bulk_export: 'https://sourcelibrary.org/api/dataset/v1/pages',
    },
    retry_after_seconds: 3600, // suggest hourly retry; budget is rolling
  };
}
