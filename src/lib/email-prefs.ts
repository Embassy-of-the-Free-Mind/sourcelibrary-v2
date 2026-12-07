/**
 * Email preferences: `users.email_prefs` (#77 item 4).
 *
 * PRIOR ART: src/lib/citation-token.ts — the keyed-HMAC-of-AUTH_SECRET shape the
 * unsubscribe token copies (a per-user capability, no database, no expiry).
 * src/lib/welcome-profile-update.ts — the "absent key means leave it alone"
 * rule for a saved preference. Neither holds a mail preference: until this
 * file the only record that a reader had opted out was the `unsubscribed` flag
 * on a Resend contact, and eight audiences holding those flags were deleted on
 * 2026-08-10 to free contact quota.
 *
 * The field, on a `users` document:
 *
 *   email_prefs: {
 *     digest: boolean,        // newsletters and reading reminders
 *     updated_at: Date,
 *     source: 'account' | 'unsubscribe-link' | 'resend',
 *   }
 *
 * - ABSENT means "never asked". It is read as ON, because that is what the
 *   list has always been: every account joins it at sign-up and every letter
 *   carries an unsubscribe link. Asking at sign-up is a separate decision.
 * - `digest: false` stops newsletters and the "pick up where you left off"
 *   reminder. It never stops mail the reader asked for: sign-in links, receipts,
 *   a reply to their feedback.
 * - `source` says who wrote it. 'resend' is the daily job
 *   (scripts/workers/refresh-newsletter-audience.mjs) copying down an
 *   unsubscribe made through the link in a broadcast.
 *
 * Server-only (node crypto + a server secret).
 */
import { createHmac, timingSafeEqual } from 'crypto';

export type EmailPrefsSource = 'account' | 'unsubscribe-link' | 'resend';

export interface EmailPrefs {
  digest: boolean;
  updated_at: Date;
  source: EmailPrefsSource;
}

/** True unless the reader has said no. Absent, null and malformed all read as on. */
export function wantsDigest(user: Record<string, unknown> | null | undefined): boolean {
  const prefs = user?.email_prefs as { digest?: unknown } | null | undefined;
  return prefs?.digest !== false;
}

/**
 * Mongo filter fragment for "may be sent newsletters and reminders". `$ne: false`
 * and not `true`: almost no document carries the field, and `digest: true`
 * would silently select the handful that do.
 */
export const DIGEST_ON_FILTER = { 'email_prefs.digest': { $ne: false } } as const;

/**
 * The `$set` for a preference change. Returns null unless `digest` is a real
 * boolean: a body without the key, or with a string in it, changes nothing
 * (the absent-is-not-empty rule, session-flags-and-forms.md).
 */
export function buildEmailPrefsUpdate(
  body: { digest?: unknown } | null | undefined,
  source: EmailPrefsSource,
  now: Date,
): { email_prefs: EmailPrefs } | null {
  if (!body || typeof body.digest !== 'boolean') return null;
  return { email_prefs: { digest: body.digest, updated_at: now, source } };
}

function secret(): string | null {
  // No fallback value: with no secret we mint nothing and verify nothing.
  return process.env.AUTH_SECRET || process.env.NEXTAUTH_SECRET || null;
}

/**
 * A per-user unsubscribe capability for mail we send one at a time (a Resend
 * broadcast has its own link; a single send does not). Holding it lets you
 * turn that one account's digest OFF and nothing else, so it does not expire:
 * an unsubscribe link in a year-old email must still work.
 */
export function mintUnsubscribeToken(userId: string): string | null {
  const key = secret();
  if (!key || !userId) return null;
  return createHmac('sha256', key).update(`email-unsub:v1:${userId}`).digest('hex').slice(0, 32);
}

export function verifyUnsubscribeToken(userId: string, token: string | null | undefined): boolean {
  if (!userId || !token || !/^[0-9a-f]{32}$/.test(token)) return false;
  const expected = mintUnsubscribeToken(userId);
  if (!expected) return false;
  try {
    return timingSafeEqual(Buffer.from(token), Buffer.from(expected));
  } catch {
    return false;
  }
}

/** The page a reader lands on from an unsubscribe link. Null when no secret is set. */
export function unsubscribeUrl(userId: string, base = 'https://sourcelibrary.org'): string | null {
  const t = mintUnsubscribeToken(userId);
  if (!t) return null;
  return `${base}/email/unsubscribe?u=${encodeURIComponent(userId)}&t=${t}`;
}

/** The POST target for RFC 8058 one-click unsubscribe (the List-Unsubscribe header). */
export function oneClickUnsubscribeUrl(userId: string, base = 'https://sourcelibrary.org'): string | null {
  const t = mintUnsubscribeToken(userId);
  if (!t) return null;
  return `${base}/api/email/unsubscribe?u=${encodeURIComponent(userId)}&t=${t}`;
}

// ── Resend side ────────────────────────────────────────────────────────────
// A broadcast goes to a Resend audience and Resend skips contacts flagged
// `unsubscribed`. So a preference only reaches a broadcast once it is on the
// contact, in every audience that holds the address.

const RESEND = 'https://api.resend.com';

async function resendFetch(path: string, init?: RequestInit): Promise<Response> {
  return fetch(`${RESEND}${path}`, {
    ...init,
    headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
  });
}

/**
 * Set a contact's `unsubscribed` flag in every Resend audience that holds the
 * address. Returns how many audiences were updated and how many calls failed
 * (a 404 is "not in this audience", neither).
 *
 * Sequential with a pause: the API allows two requests a second.
 */
export async function setResendUnsubscribed(
  email: string,
  unsubscribed: boolean,
): Promise<{ ok: boolean; updated: number; failed: number }> {
  if (!process.env.RESEND_API_KEY) return { ok: false, updated: 0, failed: 0 };
  let updated = 0;
  let failed = 0;
  try {
    const list = await resendFetch('/audiences');
    if (!list.ok) return { ok: false, updated, failed: 1 };
    const audiences: Array<{ id: string }> = (await list.json()).data || [];
    for (const a of audiences) {
      await new Promise((r) => setTimeout(r, 550));
      const r = await resendFetch(`/audiences/${a.id}/contacts/${encodeURIComponent(email)}`, {
        method: 'PATCH',
        body: JSON.stringify({ unsubscribed }),
      });
      if (r.ok) updated++;
      else if (r.status !== 404) failed++;
    }
  } catch {
    failed++;
  }
  return { ok: failed === 0, updated, failed };
}

/**
 * Every address flagged `unsubscribed` in ANY Resend audience, lower-cased.
 * A reader who unsubscribed from a broadcast has said no to the list, and the
 * daily job copies that onto the account only once a day; a one-at-a-time
 * sender reads this first so the gap cannot reach them.
 *
 * Throws when Resend cannot be read: "could not check" must never be read as
 * "nobody has unsubscribed".
 */
export async function listResendUnsubscribed(): Promise<Set<string>> {
  if (!process.env.RESEND_API_KEY) throw new Error('RESEND_API_KEY not set');
  const list = await resendFetch('/audiences');
  if (!list.ok) throw new Error(`Resend /audiences ${list.status}`);
  const audiences: Array<{ id: string }> = (await list.json()).data || [];
  const out = new Set<string>();
  for (const a of audiences) {
    await new Promise((r) => setTimeout(r, 550));
    const r = await resendFetch(`/audiences/${a.id}/contacts`);
    if (!r.ok) throw new Error(`Resend /audiences/${a.id}/contacts ${r.status}`);
    const contacts: Array<{ email?: string; unsubscribed?: boolean }> = (await r.json()).data || [];
    for (const c of contacts) {
      const e = (c.email || '').trim().toLowerCase();
      if (c.unsubscribed && e) out.add(e);
    }
  }
  return out;
}
