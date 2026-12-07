/**
 * A six-digit sign-in code in the same email as the sign-in button (#1757).
 *
 * Why: one reader in four who asks for an emailed sign-in link never signs in
 * (220 of 877 in the 14 days to 2026-12-03; 41% of requests from in-app
 * browsers). The link signs in whichever browser opens it, which for a reader
 * inside Instagram, or one reading mail on a phone and the library on a laptop,
 * is not the browser that asked. A code typed where they asked signs in THAT
 * browser.
 *
 * How it rides on Auth.js without replacing anything: `sendVerificationRequest`
 * already holds the one-time callback URL (/api/auth/callback/nodemailer?…token=…).
 * We keep it, encrypted, next to a keyed hash of the code. A right code hands that
 * URL back and the page opens it, so Auth.js itself finishes the sign-in exactly
 * as a pressed button would: sessions, the sign-up guards (#1497), `auth_events`
 * and the return address are all unchanged.
 *
 * THE FLAG. `signinCodeMode()` below is the only reader of SIGNIN_CODE_MODE.
 * Unset, or any value but `allowlist` / `on`, is `off`: no code is made, no row is
 * written, the email is byte-for-byte today's, and both /api/auth/code routes
 * answer 404.
 *
 * A six-digit code is a weaker secret than the link, so it is guarded by its life
 * (10 minutes), its tries (5, counted atomically, then the row is deleted), the
 * per-network and per-address limits on the checking route, and by never being
 * issued to an account that holds more than a reader's rights.
 *
 * PRIOR ART: src/lib/magic-link-recovery.ts — client helpers for the link (resend,
 *   prefill), no secret or store; src/lib/signup-guard.ts — refuses NEW accounts,
 *   holds no per-address secret; src/lib/rate-limit.ts — reused here for the limits,
 *   not a store for a code. None makes or checks a code.
 */
import { createCipheriv, createDecipheriv, createHash, createHmac, hkdfSync, randomBytes, randomInt, timingSafeEqual } from 'crypto';
import type { Db } from 'mongodb';

export const SIGNIN_CODES_COLLECTION = 'signin_codes';
/** How long a code works. Decided with Derek 2026-12-03 (#1757). */
export const CODE_TTL_MS = 10 * 60 * 1000;
/** Wrong tries before the code is dead. Decided with Derek 2026-12-03 (#1757). */
export const MAX_ATTEMPTS = 5;
/**
 * Checks per hour on POST /api/auth/code, shared across instances and taken
 * BEFORE any lookup. The per-address cap is what bounds a guesser who can
 * trigger many emails: each new email resets the five tries, the cap does not.
 */
export const CODE_CHECKS_PER_NETWORK = 20;
export const CODE_CHECKS_PER_ADDRESS = 10;
/** Asks per hour on POST /api/auth/code/status, per network. */
export const CODE_STATUS_PER_NETWORK = 60;

export type SigninCodeMode = 'off' | 'allowlist' | 'on';

/**
 * The one place the flag is read. Read at request time, never at module load, so
 * a changed env var needs no code change (it does need a redeploy on Vercel).
 */
export function signinCodeMode(): SigninCodeMode {
  const v = (process.env.SIGNIN_CODE_MODE || '').trim().toLowerCase();
  return v === 'on' || v === 'allowlist' ? v : 'off';
}

function allowlist(): Set<string> {
  return new Set(
    (process.env.SIGNIN_CODE_ALLOWLIST || '')
      .split(',')
      .map((e) => e.trim().toLowerCase())
      .filter(Boolean),
  );
}

/** Does the flag give this address a code? (The role rule is separate: isElevatedAccount.) */
export function codeAllowedForAddress(email: string): boolean {
  const mode = signinCodeMode();
  if (mode === 'on') return true;
  if (mode === 'allowlist') return allowlist().has(normalizeEmail(email));
  return false;
}

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

// ───────────────────────────────────────────── the secret parts

function deriveKey(info: string): Buffer {
  const secret = process.env.AUTH_SECRET;
  if (!secret) throw new Error('AUTH_SECRET is not set');
  // Each use gets its own key: the hash key can never decrypt, and the
  // encryption key never touches the code.
  return Buffer.from(hkdfSync('sha256', secret, '', info, 32));
}

const HASH_INFO = 'sourcelibrary signin-code hash v1';
const SEAL_INFO = 'sourcelibrary signin-code callback v1';

/** A fresh code: six digits, leading zeros kept. */
export function makeCode(): string {
  return String(randomInt(0, 1_000_000)).padStart(6, '0');
}

/** "482913" → "482 913", the way the email prints it. */
export function formatCode(code: string): string {
  return `${code.slice(0, 3)} ${code.slice(3)}`;
}

/**
 * What the reader typed, as six digits, or null. Spaces, dashes and dots are
 * dropped, so "482 913", "482-913" and "482913" are the same code.
 */
export function normalizeCodeInput(input: unknown): string | null {
  if (typeof input !== 'string') return null;
  const digits = input.replace(/[\s\-.]/g, '');
  return /^\d{6}$/.test(digits) ? digits : null;
}

/**
 * HMAC-SHA256 over `email:code`, keyed from AUTH_SECRET. A bare SHA-256 of six
 * digits falls to a million guesses; without the key it cannot be tried offline.
 */
export function hashCode(email: string, code: string): string {
  return createHmac('sha256', deriveKey(HASH_INFO)).update(`${normalizeEmail(email)}:${code}`).digest('base64url');
}

/**
 * AES-256-GCM, bound to the address (additional data), so a row's ciphertext
 * cannot be moved to another address's row. The adapter keeps only a hash of
 * the link token; a plaintext copy here would undo that.
 */
export function sealCallback(email: string, url: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', deriveKey(SEAL_INFO), iv);
  cipher.setAAD(Buffer.from(normalizeEmail(email)));
  const ct = Buffer.concat([cipher.update(url, 'utf8'), cipher.final()]);
  return [iv, cipher.getAuthTag(), ct].map((b) => b.toString('base64url')).join('.');
}

export function openCallback(email: string, sealed: string): string {
  const [iv, tag, ct] = sealed.split('.').map((s) => Buffer.from(s, 'base64url'));
  const decipher = createDecipheriv('aes-256-gcm', deriveKey(SEAL_INFO), iv);
  decipher.setAAD(Buffer.from(normalizeEmail(email)));
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ct), decipher.final()]).toString('utf8');
}

/** A short, one-way key for an address in the rate limiter, so `rate_limits` holds no addresses. */
export function addressKey(email: string): string {
  return createHash('sha256').update(normalizeEmail(email)).digest('base64url').slice(0, 22);
}

// ───────────────────────────────────────────── the store

export interface SigninCodeDoc {
  email: string;
  code_hash: string;
  callback: string;
  attempts: number;
  created_at: Date;
  expires_at: Date;
}

let indexesReady: Promise<void> | null = null;
/** Once per process. The TTL index reaps dead rows; it lags up to a minute, so every read also checks expires_at. */
export function ensureSigninCodeIndexes(db: Db): Promise<void> {
  if (!indexesReady) {
    const col = db.collection(SIGNIN_CODES_COLLECTION);
    indexesReady = Promise.all([
      col.createIndex({ email: 1 }, { unique: true, name: 'email_unique' }),
      col.createIndex({ expires_at: 1 }, { expireAfterSeconds: 0, name: 'expires_at_ttl' }),
    ]).then(() => undefined).catch((e) => {
      indexesReady = null;
      throw e;
    });
  }
  return indexesReady;
}

/** Test hook: forget that the indexes were made (each test file gets a fresh database). */
export function _resetSigninCodeIndexCache(): void {
  indexesReady = null;
}

/**
 * Make a code for this address and store it, replacing any earlier one (a new
 * email means the newest code is the only one that works). Returns the code.
 * Throws on any failure: the caller sends the email without a code.
 */
export async function issueSigninCode(db: Db, email: string, callbackUrl: string, now = new Date()): Promise<string> {
  await ensureSigninCodeIndexes(db);
  const address = normalizeEmail(email);
  const code = makeCode();
  const doc: SigninCodeDoc = {
    email: address,
    code_hash: hashCode(address, code),
    callback: sealCallback(address, callbackUrl),
    attempts: 0,
    created_at: now,
    expires_at: new Date(now.getTime() + CODE_TTL_MS),
  };
  const col = db.collection<SigninCodeDoc>(SIGNIN_CODES_COLLECTION);
  try {
    await col.replaceOne({ email: address }, doc, { upsert: true });
  } catch (e) {
    // Two sends for one address at the same instant can both try to insert; the
    // loser hits the unique index. Once more finds the row and replaces it.
    if ((e as { code?: number }).code !== 11000) throw e;
    await col.replaceOne({ email: address }, doc, { upsert: true });
  }
  return code;
}

/** Is there a code this address can still use? (The card asks before it shows the field.) */
export async function hasLiveSigninCode(db: Db, email: string, now = new Date()): Promise<boolean> {
  const row = await db.collection<SigninCodeDoc>(SIGNIN_CODES_COLLECTION).findOne(
    { email: normalizeEmail(email), expires_at: { $gt: now }, attempts: { $lt: MAX_ATTEMPTS } },
    { projection: { _id: 1 } },
  );
  return Boolean(row);
}

export async function deleteSigninCode(db: Db, email: string): Promise<void> {
  await db.collection(SIGNIN_CODES_COLLECTION).deleteOne({ email: normalizeEmail(email) });
}

export type CodeCheck = { ok: true; callbackUrl: string } | { ok: false };

/**
 * Check a typed code. The try is counted BEFORE the compare, in one atomic
 * findOneAndUpdate that only matches a live row with tries left: five guesses
 * sent at once each take one of the five tries, and a sixth matches nothing.
 * A right code deletes the row (only one of two simultaneous right answers gets
 * the delete, so a code signs in once). The fifth wrong try deletes it too.
 *
 * Wrong code, no row, expired row and spent tries all return the same `{ ok: false }`.
 */
export async function checkSigninCode(db: Db, email: string, code: string, now = new Date()): Promise<CodeCheck> {
  const address = normalizeEmail(email);
  const col = db.collection<SigninCodeDoc>(SIGNIN_CODES_COLLECTION);
  const row = await col.findOneAndUpdate(
    { email: address, expires_at: { $gt: now }, attempts: { $lt: MAX_ATTEMPTS } },
    { $inc: { attempts: 1 } },
    { returnDocument: 'after' },
  );
  if (!row) return { ok: false };

  const expected = Buffer.from(row.code_hash);
  const given = Buffer.from(hashCode(address, code));
  const match = expected.length === given.length && timingSafeEqual(expected, given);

  if (match) {
    const del = await col.deleteOne({ _id: row._id, code_hash: row.code_hash });
    if (del.deletedCount !== 1) return { ok: false };
    return { ok: true, callbackUrl: openCallback(address, row.callback) };
  }
  if (row.attempts >= MAX_ATTEMPTS) {
    await col.deleteOne({ _id: row._id, code_hash: row.code_hash });
  }
  return { ok: false };
}

// ───────────────────────────────────────────── who never gets a code

/**
 * True when the address holds more than a reader's rights: a platform admin by
 * PLATFORM_ADMIN_EMAILS, or any `memberships` row (any tenant, or none) whose role
 * is above reader and that is active or pending. The same two sources the jwt
 * callback in src/lib/auth.ts and isPlatformSuperadmin() in auth-helpers.ts read;
 * legacy role names (inner_circle, curator) count as elevated.
 *
 * Errors propagate: the caller treats a failed check as "no code" (fail closed).
 */
export async function isElevatedAccount(db: Db, email: string): Promise<boolean> {
  const address = normalizeEmail(email);
  const admins = (process.env.PLATFORM_ADMIN_EMAILS || '')
    .split(',').map((e) => e.trim().toLowerCase()).filter(Boolean);
  if (admins.includes(address)) return true;
  const row = await db.collection('memberships').findOne(
    { email: address, role: { $nin: ['reader', 'user'] }, status: { $in: ['active', 'pending'] } },
    { projection: { _id: 1 }, maxTimeMS: 3000 },
  );
  return Boolean(row);
}

/**
 * For sendVerificationRequest: the code to put in the email, or null. Never
 * throws: any failure here sends the email with its button and no code.
 * With the flag off it returns before touching the database.
 */
export async function codeForEmail(getDb: () => Promise<Db>, email: string, callbackUrl: string): Promise<string | null> {
  if (!codeAllowedForAddress(email)) return null;
  try {
    const db = await getDb();
    if (await isElevatedAccount(db, email)) {
      // An earlier code from before the role was granted must not outlive it.
      await deleteSigninCode(db, email);
      return null;
    }
    return await issueSigninCode(db, email, callbackUrl);
  } catch (e) {
    // Names only: never the code, the token or the URL.
    console.error('[signin-code] no code made:', e instanceof Error ? e.name : 'unknown');
    return null;
  }
}

/**
 * The URL a right code hands back must be our own Auth.js email callback, on the
 * host the reader is on (or one of our *.sourcelibrary.org hosts over https).
 * It came from our own row, so a failure here means something is badly wrong;
 * the route refuses rather than send a reader anywhere else.
 */
export function isOwnCallbackUrl(url: string, requestOrigin: string): boolean {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  if (u.pathname !== '/api/auth/callback/nodemailer') return false;
  if (u.username || u.password) return false;
  if (u.origin === requestOrigin) return true;
  const host = u.hostname.toLowerCase();
  return u.protocol === 'https:' && (host === 'sourcelibrary.org' || host.endsWith('.sourcelibrary.org'));
}

/**
 * The code routes take requests from our own pages only: a browser's fetch POST
 * always carries Origin, and it must be the origin the request came in on (the
 * check /api/terms/accept makes). No Origin, or another one, is refused.
 */
export function fromOwnPage(request: Request, origin: string): boolean {
  return request.headers.get('origin') === origin;
}
