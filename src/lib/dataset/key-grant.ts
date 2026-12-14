/**
 * The cap and the expiry an admin sets on an API key (#828), read from a
 * request body.
 *
 * PRIOR ART: none. Searched src/lib/dataset and src/app/api/admin/api-keys for
 *   `expires_in_days`, `pages_per_day` and a body parser; the route parsed these
 *   inline. It lives here, not in the route file, so it can be unit-tested (a
 *   route file may export only its handlers).
 */

import { DATASET_TIERS, type DatasetTier } from './types';

/** A hand-made key expires after this many days unless the admin says otherwise. */
export const DEFAULT_EXPIRY_DAYS = 90;

/**
 * The tier a key gets when nobody names one (#2223). It was 'full' in three
 * places (the request route, the approval, the admin route), so approving a
 * request that named no tier minted a key with no daily cap: 17 such keys were
 * live on 2026-12-11, none with a subscription. A paid tier is now always
 * somebody's explicit choice.
 */
export const DEFAULT_GRANT_TIER: DatasetTier = 'explorer';

/** True for a tier whose keys have no daily page cap of their own (every paid tier). */
export function isUncappedTier(tier: string): boolean {
  return Object.hasOwn(DATASET_TIERS, tier) && DATASET_TIERS[tier as DatasetTier].pagesPerDay === 0;
}

/** The tier a requester asked for, if it is one of ours; otherwise the free tier. What is asked is shown to the reviewer, never minted on its own. */
export function requestedTierOf(value: unknown): DatasetTier {
  return typeof value === 'string' && Object.hasOwn(DATASET_TIERS, value) ? (value as DatasetTier) : DEFAULT_GRANT_TIER;
}

/**
 * Why a key with no daily cap cannot be made as asked, or null when it can.
 * A key that can take the whole library has to say what it is for and who to
 * write to: without both, a copy traced back to it names an account and nothing else.
 */
export function uncappedGrantRefusal(grant: { tier: string; pagesPerDay?: number; purpose?: string; contact?: string }): string | null {
  if (!isUncappedTier(grant.tier) || (grant.pagesPerDay ?? 0) > 0) return null;
  const missing = [grant.purpose?.trim() ? null : 'purpose', grant.contact?.trim() ? null : 'contact'].filter(Boolean);
  if (!missing.length) return null;
  return `A ${grant.tier} key has no daily page cap, so it needs ${missing.join(' and ')}: what it is for and who to write to. Or give it pages_per_day.`;
}

/** Ten years. A larger number is a typo, and far past it the date is invalid. */
const MAX_EXPIRY_DAYS = 3650;

/**
 * A whole number, 0 or more, from a JSON number or a string of digits. Anything
 * else is null, never 0: `Number(null)`, `Number('')` and `Number(false)` are
 * all 0, and 0 here means "remove the cap" or "no expiry".
 */
function wholeNumber(value: unknown): number | null {
  if (typeof value === 'number') return Number.isInteger(value) && value >= 0 ? value : null;
  if (typeof value === 'string' && /^\d+$/.test(value.trim())) return Number(value.trim());
  return null;
}

export type GrantFields = { pagesPerDay?: number; expiresAt?: Date | null };

/**
 * `undefined` in the result means "not sent, leave it"; for the expiry, `null`
 * means "none". A value that cannot be read is refused, not dropped: a typo
 * that silently minted an uncapped key, or lifted a cap, is the failure the
 * admin route exists to stop. Only `pages_per_day: 0`, `expires_in_days: 0`
 * and `expires_at: null` remove a limit, and each has to be written out.
 */
export function parseGrantFields(
  body: Record<string, unknown>,
  opts: { defaultExpiryDays?: number; now?: Date } = {},
): GrantFields | { error: string } {
  const out: GrantFields = {};
  const now = opts.now ?? new Date();

  if (body.pages_per_day !== undefined) {
    const n = wholeNumber(body.pages_per_day);
    if (n === null) return { error: "pages_per_day must be a whole number, 0 or more (0 removes the key's own cap)" };
    out.pagesPerDay = n;
  }

  if (body.expires_at !== undefined) {
    if (body.expires_at === null) out.expiresAt = null;
    else {
      const d = typeof body.expires_at === 'string' ? new Date(body.expires_at) : new Date(NaN);
      if (Number.isNaN(d.getTime())) return { error: 'expires_at must be a date or null' };
      out.expiresAt = d;
    }
  } else if (body.expires_in_days !== undefined || opts.defaultExpiryDays !== undefined) {
    const days = body.expires_in_days !== undefined ? wholeNumber(body.expires_in_days) : opts.defaultExpiryDays!;
    if (days === null || days > MAX_EXPIRY_DAYS) {
      return { error: `expires_in_days must be a whole number from 0 to ${MAX_EXPIRY_DAYS} (0 = no expiry)` };
    }
    out.expiresAt = days === 0 ? null : new Date(now.getTime() + days * 24 * 3600 * 1000);
  }

  return out;
}

/** The date a key stops working, as the holder reads it: "22 February 2027" (UTC). */
export function formatKeyExpiry(expiresAt: Date): string {
  return expiresAt.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
}
