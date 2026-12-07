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
import { freeKeyHolder, getPagesServedLast24h } from '@/lib/api-usage';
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
