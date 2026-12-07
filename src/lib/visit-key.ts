/**
 * The cookieless visit key (#850). Design and its limits: .claude/docs/first-party-logging.md, section 2.
 *
 * PRIOR ART: src/lib/search-log.ts `hashIp()` is an unsalted SHA-256 of the address: it is the
 * same for good, and the 2^32 IPv4 addresses can simply all be tried. src/lib/anonymize-ip.ts
 * truncates to a /24, which merges every reader on one network. Neither gives a key that follows
 * one browser through one day and cannot be recomputed afterwards.
 *
 * The key follows Plausible's published design (https://plausible.io/data-policy):
 *
 *   hash(daily_salt + website_domain + ip_address + user_agent)
 *
 * with the salt "rotated and deleted every 24 hours". Ours:
 *
 *   visit_key = first 16 base64url chars of
 *               HMAC-SHA256(today's salt, "v1|sourcelibrary.org|" + full address + "|" + user agent)
 *
 * - The salt is 32 random bytes in the Mongo collection `analytics_salts`, one document per UTC
 *   day, shared by every server instance and removed by a TTL index at the next UTC midnight.
 *   It is never derived from a secret, so after that nobody can recompute a key from an address.
 * - The full address is hashed and never stored. No address, or no salt, gives `null`: a row
 *   without a key is better than a key that can be recomputed or one shared by every stranger.
 * - It is one browser on one network for one UTC day: a "visitor" for that day in Plausible's
 *   sense. A reader who returns tomorrow has a new key, by design.
 *
 * Nothing here reads or writes the browser: no cookie, no storage.
 */
import { createHmac, randomBytes } from 'crypto';
import { getDb } from '@/lib/mongodb';
import { trustedClientIp } from '@/lib/client-ip';

export const SALT_COLLECTION = 'analytics_salts';
const SITE = 'sourcelibrary.org';
const VERSION = 'v1';
const KEY_CHARS = 16;
// The salt read happens once per instance per day. Bound it so a slow database costs a
// row its key, never a request its slot.
const SALT_TIMEOUT_MS = 1500;
// After a failed read, do not ask again on every request.
const RETRY_AFTER_MS = 30_000;

/** UTC day of a moment, `YYYY-MM-DD`. */
export function utcDay(now: Date = new Date()): string {
  return now.toISOString().slice(0, 10);
}

/** The first moment of the next UTC day: when a day's salt stops existing. */
export function nextUtcMidnight(now: Date = new Date()): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1));
}

/** The key for one address and user agent under one salt. Pure. */
export function computeVisitKey(salt: Buffer, ip: string, userAgent: string): string {
  return createHmac('sha256', salt)
    .update(`${VERSION}|${SITE}|${ip}|${userAgent}`)
    .digest('base64url')
    .slice(0, KEY_CHARS);
}

let cached: { day: string; salt: Buffer } | null = null;
let inFlight: { day: string; promise: Promise<Buffer | null> } | null = null;
let retryAt = 0;
let indexEnsured = false;

async function readOrCreateSalt(day: string, now: Date): Promise<Buffer | null> {
  const db = await getDb();
  const col = db.collection<{ _id: string; salt: string; created_at: Date; expires_at: Date }>(SALT_COLLECTION);
  if (!indexEnsured) {
    indexEnsured = true;
    // expireAfterSeconds: 0 removes each document at its own `expires_at`.
    col.createIndex({ expires_at: 1 }, { expireAfterSeconds: 0 }).catch(() => { indexEnsured = false; });
  }
  const fresh = {
    salt: randomBytes(32).toString('base64'),
    created_at: now,
    expires_at: nextUtcMidnight(now),
  };
  let doc;
  try {
    // One atomic upsert: whichever instance is first makes the salt, the rest read it.
    doc = await col.findOneAndUpdate(
      { _id: day },
      { $setOnInsert: fresh },
      { upsert: true, returnDocument: 'after' },
    );
  } catch (e) {
    // Two instances racing the insert: the loser gets a duplicate-key error and reads.
    if ((e as { code?: number } | null)?.code !== 11000) throw e;
    doc = await col.findOne({ _id: day });
  }
  return doc?.salt ? Buffer.from(doc.salt, 'base64') : null;
}

/** Today's salt, or null when it cannot be read in time. Cached per instance for the day. */
export async function dailySalt(now: Date = new Date()): Promise<Buffer | null> {
  const day = utcDay(now);
  if (cached?.day === day) return cached.salt;
  if (now.getTime() < retryAt) return null;
  if (inFlight?.day !== day) {
    const promise = readOrCreateSalt(day, now)
      .then((salt) => {
        if (salt) cached = { day, salt };
        else retryAt = Date.now() + RETRY_AFTER_MS;
        return salt;
      })
      .catch(() => {
        retryAt = Date.now() + RETRY_AFTER_MS;
        return null;
      })
      .finally(() => { inFlight = null; });
    inFlight = { day, promise };
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), SALT_TIMEOUT_MS); });
  return Promise.race([inFlight.promise, timeout]).finally(() => clearTimeout(timer));
}

/**
 * The visit key for a request, from its headers. Null when the address is unknown or the
 * salt cannot be read. Never throws.
 */
export async function visitKey(headers: Headers, now: Date = new Date()): Promise<string | null> {
  try {
    const ip = trustedClientIp(headers);
    if (!ip || ip === 'unknown') return null;
    const salt = await dailySalt(now);
    if (!salt) return null;
    return computeVisitKey(salt, ip, headers.get('user-agent') || '');
  } catch {
    return null;
  }
}

/** Test hook: forget the cached salt. */
export function resetVisitKeyCacheForTests(): void {
  cached = null;
  inFlight = null;
  retryAt = 0;
  indexEnsured = false;
}
