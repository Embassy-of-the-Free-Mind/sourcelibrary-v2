/**
 * Limits on making NEW accounts (#1470, door 5).
 *
 * Every per-account fence (20 downloads a day, reader and image budgets) only
 * fences bulk if accounts cost something. Two cheap ways around them:
 *   1. Address variants of one inbox: name+1@gmail.com, n.a.m.e@gmail.com all
 *      deliver to name@gmail.com, so one inbox could hold unlimited accounts.
 *      A new account is refused when an account already exists for the same
 *      inbox under another spelling.
 *   2. Many accounts from one network: a per-address cap on new accounts a day,
 *      for Google and magic-link sign-ups alike (the magic-link SEND is already
 *      limited separately, 5 an hour per address).
 * Existing accounts sign in exactly as before; only account creation is checked.
 * Everything fails open: a database or limiter error never blocks sign-in.
 *
 * PRIOR ART: src/lib/disposable-email.ts (throwaway domains, magic-link only);
 * src/lib/rate-limit.ts checkRateLimitShared (reused here); no email normalizer
 * exists in src/ (searched normalizeEmail, plus-address).
 */

import type { Db } from 'mongodb';
import { checkRateLimitShared } from '@/lib/rate-limit';

/** New accounts allowed per client address per day. High enough for a seminar room behind one NAT. */
export const NEW_ACCOUNTS_PER_IP_PER_DAY = 10;

const DOTLESS_DOMAINS = new Set(['gmail.com', 'googlemail.com']);

/**
 * The inbox an address delivers to: lowercase, "+tag" dropped, and for Gmail
 * the dots dropped and googlemail.com folded into gmail.com.
 */
export function inboxKey(email: string): string {
  const e = email.trim().toLowerCase();
  const at = e.lastIndexOf('@');
  if (at < 1) return e;
  let local = e.slice(0, at);
  let domain = e.slice(at + 1);
  const plus = local.indexOf('+');
  if (plus > 0) local = local.slice(0, plus);
  if (DOTLESS_DOMAINS.has(domain)) {
    local = local.replace(/\./g, '');
    domain = 'gmail.com';
  }
  return `${local}@${domain}`;
}

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * A regex matching every spelling of this inbox that the users collection could
 * hold: optional "+tag", and for Gmail optional dots between letters and either
 * Google domain.
 */
export function inboxVariantsPattern(email: string): RegExp {
  const key = inboxKey(email);
  const at = key.lastIndexOf('@');
  const local = key.slice(0, at);
  const domain = key.slice(at + 1);
  const gmail = domain === 'gmail.com';
  const localPattern = gmail ? [...local].map(escapeRegex).join('\\.?') : escapeRegex(local);
  const domainPattern = gmail ? '(gmail|googlemail)\\.com' : escapeRegex(domain);
  return new RegExp(`^${localPattern}(\\+[^@]*)?@${domainPattern}$`, 'i');
}

/**
 * What the users collection holds for this inbox: 'own' when an account has this
 * very address (compared without case, so a stored "Jane.Doe@uni.edu" is found
 * by "jane.doe@uni.edu" and is never mistaken for someone else's), 'other' when
 * only a different spelling of the inbox has one, 'none' otherwise. Fails open
 * ('none') on any error.
 */
export async function inboxAccountState(db: Db, email: string): Promise<'own' | 'other' | 'none'> {
  try {
    const exact = email.trim().toLowerCase();
    const rows = await db.collection('users')
      .find({ email: { $regex: inboxVariantsPattern(exact) } }, { projection: { _id: 0, email: 1 }, maxTimeMS: 3000 })
      .limit(50)
      .toArray();
    if (rows.some((r) => typeof r.email === 'string' && r.email.toLowerCase() === exact)) return 'own';
    return rows.length ? 'other' : 'none';
  } catch {
    return 'none';
  }
}

/** Counts one new account against the client address; false when over the daily cap. Fails open. */
export async function newAccountAllowedForIp(ip: string): Promise<boolean> {
  if (!ip || ip === 'unknown') return true;
  try {
    const rl = await checkRateLimitShared({ name: 'new-account', limit: NEW_ACCOUNTS_PER_IP_PER_DAY, windowSeconds: 86400 }, ip);
    return rl.allowed;
  } catch {
    return true;
  }
}
