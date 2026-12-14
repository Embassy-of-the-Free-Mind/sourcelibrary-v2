/**
 * Passkeys for returning readers (#1763): the store and the two ceremonies.
 *
 * A passkey is ADDED to an existing account (never creates one) and signs that
 * account in with a fingerprint, face or device PIN. The routes under
 * src/app/api/passkeys/ call this module; the sign-in itself is finished by the
 * `passkey` Credentials provider in src/lib/auth.ts, whose authorize() accepts
 * nothing but a ticket from redeemSignInTicket() below.
 *
 * Everything takes a `Db` so tests run it on mongodb-memory-server.
 *
 * COLLECTIONS (both new; one writer each, here):
 *   passkeys            one row per credential. Built only by passkeyRow():
 *     { user_id, credential_id (unique), public_key, counter, transports,
 *       device_label, backed_up, rp_id, created_at, last_used_at }
 *     The public key is not a secret, but the row names a person: every read
 *     and delete for a reader filters by their own user_id.
 *   passkey_challenges  short-lived, single-use server state, TTL on expires_at:
 *     { _id: sha256(nonce), kind: 'register'|'authenticate'|'ticket',
 *       challenge?, user_id?, browser?, rp_id, created_at, expires_at }
 *     The nonce lives only in an httpOnly cookie (challenges) or in the page for
 *     a few hundred milliseconds (tickets); the row stores its hash.
 *
 * NEVER LOGGED: a credential id in full (redactId()), a challenge, a ticket, an
 * assertion. Names and counts only.
 *
 * PRIOR ART: src/lib/signup-guard.ts — refuses new accounts, no credential
 *   store; src/lib/rate-limit.ts — reused by the routes, not a store; Auth.js's
 *   own WebAuthn provider (@auth/core/providers/webauthn) — needs an
 *   experimental flag and five adapter methods on @simplewebauthn 9; the reasons
 *   for not using it are on #1763.
 */
import { createHash, randomBytes } from 'crypto';
import { Binary, ObjectId, type Db } from 'mongodb';
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticationResponseJSON,
  type PublicKeyCredentialCreationOptionsJSON,
  type PublicKeyCredentialRequestOptionsJSON,
  type RegistrationResponseJSON,
} from '@simplewebauthn/server';
import { decodeAttestationObject, isoBase64URL } from '@simplewebauthn/server/helpers';
import { toUserId } from './user-id';
import { aliasPolicyForHost } from './alias-host-scope';

export const PASSKEYS_COLLECTION = 'passkeys';
export const PASSKEY_CHALLENGES_COLLECTION = 'passkey_challenges';
/** A challenge lives five minutes (#1763 requirement 2). */
export const CHALLENGE_TTL_MS = 5 * 60 * 1000;
/** A sign-in ticket is spent by the same page a moment later. */
export const TICKET_TTL_MS = 60 * 1000;
/** Adding a passkey needs a sign-in this recent (#1763 requirement 3). */
export const FRESH_SIGNIN_MS = 10 * 60 * 1000;
/** Passkeys per account (#1763 requirement 3). */
export const MAX_PASSKEYS_PER_ACCOUNT = 10;
/** The cookie that binds a challenge to the browser that asked for it. */
export const CHALLENGE_COOKIE = 'sl_passkey_challenge';
export const RP_NAME = 'Source Library';
const PROD_HOST = 'sourcelibrary.org';
/** The one answer for every refused sign-in (#1763 requirement 5). */
export const PASSKEY_SIGNIN_FAILED = 'That passkey did not work here. Sign in with email or Google below.';
const LABEL_MAX = 60;

// ── Relying party ──────────────────────────────────────────────────────────

export interface RelyingParty {
  rpID: string;
  origin: string;
}

/**
 * Which relying party a request belongs to, or null when passkeys are not
 * offered on that host (the route then answers 404). Decided by the host the
 * request came to, not by a platform variable, so it reads the same on Vercel
 * and on a web box (#1559).
 *
 * - Production: `sourcelibrary.org` only, origin `https://sourcelibrary.org`.
 *   Partner subdomains (bph.…) and www are refused in this round (#1763 open
 *   question 2): the session cookie is already shared across
 *   `.sourcelibrary.org`, so a reader who signs in on the main site is signed
 *   in there too.
 * - Preview: one of OUR preview hosts (aliasPolicyForHost() says 'preview'),
 *   as its own RP. `vercel.app` is a public suffix, so a passkey made on one
 *   preview works only on that preview. The bare production alias
 *   (`sourcelibrary-v2.vercel.app`) and any other host are refused.
 * - Local: `localhost` over http (a secure context), any port. An IP address
 *   cannot be an RP ID.
 */
export function relyingPartyFor(requestUrl: string): RelyingParty | null {
  let url: URL;
  try {
    url = new URL(requestUrl);
  } catch {
    return null;
  }
  const hostname = url.hostname.toLowerCase();
  if (url.protocol === 'https:') {
    if (hostname === PROD_HOST) return { rpID: PROD_HOST, origin: `https://${PROD_HOST}` };
    if (!url.port && aliasPolicyForHost(hostname) === 'preview') return { rpID: hostname, origin: `https://${hostname}` };
    return null;
  }
  if (url.protocol === 'http:' && hostname === 'localhost') return { rpID: 'localhost', origin: `http://${url.host}` };
  return null;
}

// ── Small helpers ──────────────────────────────────────────────────────────

export function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function newNonce(): string {
  return randomBytes(32).toString('base64url');
}

/** For logs: never a credential id in full. */
export function redactId(id: string | null | undefined): string {
  if (!id) return '-';
  return `${id.slice(0, 6)}…(${id.length})`;
}

/** Was the session's sign-in recent enough to add a passkey? */
export function isFreshSignIn(authTime: unknown, now = Date.now()): boolean {
  return typeof authTime === 'number' && authTime <= now + 60_000 && now - authTime <= FRESH_SIGNIN_MS;
}

/** A short device label from the User-Agent, e.g. "Chrome on Android". Never the full string. */
export function deviceLabelFromUserAgent(ua: string | null | undefined): string {
  const s = ua || '';
  const os = /iPhone/.test(s) ? 'iPhone'
    : /iPad/.test(s) ? 'iPad'
      : /Android/.test(s) ? 'Android'
        : /Mac OS X|Macintosh/.test(s) ? 'Mac'
          : /Windows/.test(s) ? 'Windows'
            : /CrOS/.test(s) ? 'ChromeOS'
              : /Linux/.test(s) ? 'Linux' : null;
  const browser = /Edg\//.test(s) ? 'Edge'
    : /Firefox\//.test(s) ? 'Firefox'
      : /SamsungBrowser\//.test(s) ? 'Samsung Internet'
        : /Chrome\/|CriOS\//.test(s) ? 'Chrome'
          : /Safari\//.test(s) ? 'Safari' : null;
  if (browser && os) return `${browser} on ${os}`;
  return browser || os || 'Passkey';
}

function cleanLabel(label: unknown, fallback: string): string {
  if (typeof label !== 'string') return fallback;
  const s = label.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, LABEL_MAX);
  return s || fallback;
}

// ── Indexes ────────────────────────────────────────────────────────────────

let indexesReady: Promise<void> | null = null;
/** Idempotent; cached per process. Tests pass `force` for a fresh database. */
export function ensurePasskeyIndexes(db: Db, force = false): Promise<void> {
  if (!indexesReady || force) {
    indexesReady = (async () => {
      await db.collection(PASSKEYS_COLLECTION).createIndex({ credential_id: 1 }, { unique: true });
      await db.collection(PASSKEYS_COLLECTION).createIndex({ user_id: 1 });
      await db.collection(PASSKEY_CHALLENGES_COLLECTION).createIndex({ expires_at: 1 }, { expireAfterSeconds: 0 });
    })().catch((e) => {
      indexesReady = null;
      throw e;
    });
  }
  return indexesReady;
}

// ── Challenges and tickets ─────────────────────────────────────────────────

type ChallengeKind = 'register' | 'authenticate' | 'ticket';

interface ChallengeRow {
  _id: string;
  kind: ChallengeKind;
  challenge?: string;
  user_id?: string;
  browser?: string;
  rp_id: string;
  created_at: Date;
  expires_at: Date;
}

/** Store a challenge; returns the nonce for the httpOnly cookie. */
async function storeChallenge(db: Db, row: Omit<ChallengeRow, '_id' | 'created_at' | 'expires_at'>, ttlMs: number, now: Date): Promise<string> {
  const nonce = newNonce();
  await db.collection<ChallengeRow>(PASSKEY_CHALLENGES_COLLECTION).insertOne({
    _id: sha256(nonce),
    ...row,
    created_at: now,
    expires_at: new Date(now.getTime() + ttlMs),
  });
  return nonce;
}

/**
 * Take a challenge: atomically DELETED whatever happens next, so it can be
 * answered once. A wrong kind, another RP, or an expired row gives null (the
 * TTL monitor runs about once a minute, so expiry is checked here too).
 */
async function takeChallenge(db: Db, nonce: string | null | undefined, kind: ChallengeKind, rpID: string, now: Date): Promise<ChallengeRow | null> {
  if (!nonce || typeof nonce !== 'string' || nonce.length > 200) return null;
  const row = await db.collection<ChallengeRow>(PASSKEY_CHALLENGES_COLLECTION).findOneAndDelete({ _id: sha256(nonce) });
  if (!row) return null;
  if (row.kind !== kind || row.rp_id !== rpID || row.expires_at.getTime() <= now.getTime()) return null;
  return row;
}

// ── The store ──────────────────────────────────────────────────────────────

export interface PasskeyRow {
  _id?: ObjectId;
  user_id: string;
  credential_id: string;
  public_key: Binary;
  counter: number;
  transports: string[];
  device_label: string;
  backed_up: boolean;
  rp_id: string;
  created_at: Date;
  last_used_at: Date | null;
}

/** The one constructor for a `passkeys` row (field-sprawl.md layer 3). */
export function passkeyRow(input: {
  userId: string;
  credentialId: string;
  publicKey: Uint8Array;
  counter: number;
  transports?: string[];
  deviceLabel: string;
  backedUp: boolean;
  rpID: string;
  now: Date;
}): PasskeyRow {
  return {
    user_id: input.userId,
    credential_id: input.credentialId,
    public_key: new Binary(Buffer.from(input.publicKey)),
    counter: input.counter,
    transports: (input.transports || []).filter((t) => typeof t === 'string').slice(0, 8),
    device_label: input.deviceLabel,
    backed_up: input.backedUp,
    rp_id: input.rpID,
    created_at: input.now,
    last_used_at: null,
  };
}

/** What a reader is shown about their own passkeys. No key, no full credential id. */
export interface PasskeySummary {
  id: string;
  label: string;
  createdAt: string;
  lastUsedAt: string | null;
  synced: boolean;
}

export async function listPasskeys(db: Db, userId: string): Promise<PasskeySummary[]> {
  const rows = await db
    .collection<PasskeyRow>(PASSKEYS_COLLECTION)
    .find({ user_id: userId }, { projection: { device_label: 1, created_at: 1, last_used_at: 1, backed_up: 1 } })
    .sort({ created_at: 1 })
    .limit(MAX_PASSKEYS_PER_ACCOUNT * 2)
    .toArray();
  return rows.map((r) => ({
    id: String(r._id),
    label: r.device_label,
    createdAt: r.created_at.toISOString(),
    lastUsedAt: r.last_used_at ? r.last_used_at.toISOString() : null,
    synced: r.backed_up === true,
  }));
}

/** Remove one of the reader's OWN passkeys. Another user's id matches nothing. */
export async function removePasskey(db: Db, userId: string, passkeyId: string): Promise<{ removed: false } | { removed: true; label: string }> {
  if (!/^[0-9a-f]{24}$/i.test(passkeyId)) return { removed: false };
  const row = await db.collection<PasskeyRow>(PASSKEYS_COLLECTION).findOneAndDelete({ _id: new ObjectId(passkeyId), user_id: userId });
  return row ? { removed: true, label: row.device_label } : { removed: false };
}

// ── The account being acted for ────────────────────────────────────────────

export interface PasskeyUser {
  id: string;
  email: string;
  name: string | null;
  image: string | null;
}

export async function loadUser(db: Db, userId: string): Promise<PasskeyUser | null> {
  if (!userId) return null;
  const doc = await db.collection('users').findOne(
    { _id: toUserId(userId) as never },
    { projection: { email: 1, name: 1, image: 1 } },
  );
  if (!doc || typeof doc.email !== 'string' || !doc.email) return null;
  return {
    id: String(doc._id),
    email: doc.email,
    name: typeof doc.name === 'string' ? doc.name : null,
    image: typeof doc.image === 'string' ? doc.image : null,
  };
}

// ── Registration (adding a passkey to a signed-in account) ─────────────────

export type RegistrationRefusal = 'not_fresh' | 'limit' | 'no_challenge' | 'not_verified' | 'attestation' | 'duplicate';

export async function beginRegistration(
  db: Db,
  user: PasskeyUser,
  rp: RelyingParty,
  now = new Date(),
): Promise<{ ok: true; options: PublicKeyCredentialCreationOptionsJSON; nonce: string } | { ok: false; reason: 'limit' }> {
  await ensurePasskeyIndexes(db);
  const existing = await db
    .collection<PasskeyRow>(PASSKEYS_COLLECTION)
    .find({ user_id: user.id }, { projection: { credential_id: 1, transports: 1, rp_id: 1 } })
    .limit(MAX_PASSKEYS_PER_ACCOUNT * 2)
    .toArray();
  if (existing.length >= MAX_PASSKEYS_PER_ACCOUNT) return { ok: false, reason: 'limit' };
  const options = await generateRegistrationOptions({
    rpName: RP_NAME,
    rpID: rp.rpID,
    userName: user.email,
    userDisplayName: user.name || user.email,
    // A stable, opaque handle per account: the users._id, not the address.
    userID: new TextEncoder().encode(user.id),
    attestationType: 'none',
    excludeCredentials: existing
      .filter((r) => r.rp_id === rp.rpID)
      .map((r) => ({ id: r.credential_id, transports: r.transports })),
    authenticatorSelection: { residentKey: 'required', requireResidentKey: true, userVerification: 'required' },
    timeout: 120_000,
  });
  const nonce = await storeChallenge(db, { kind: 'register', challenge: options.challenge, user_id: user.id, rp_id: rp.rpID }, CHALLENGE_TTL_MS, now);
  return { ok: true, options, nonce };
}

export async function finishRegistration(
  db: Db,
  user: PasskeyUser,
  rp: RelyingParty,
  nonce: string | null | undefined,
  response: unknown,
  deviceLabel: string,
  now = new Date(),
): Promise<{ ok: true; passkey: PasskeySummary } | { ok: false; reason: RegistrationRefusal }> {
  await ensurePasskeyIndexes(db);
  const row = await takeChallenge(db, nonce, 'register', rp.rpID, now);
  if (!row || !row.challenge || row.user_id !== user.id) return { ok: false, reason: 'no_challenge' };
  const reg = response as RegistrationResponseJSON;
  if (!reg || typeof reg !== 'object' || typeof reg.id !== 'string' || !reg.response || typeof reg.response.attestationObject !== 'string') {
    return { ok: false, reason: 'not_verified' };
  }
  // We ask for attestation 'none' and browsers send 'none'. Refusing anything
  // else keeps the library off its certificate-chain path, the only path that
  // can make a network call (CRL fetch).
  try {
    const fmt = decodeAttestationObject(isoBase64URL.toBuffer(reg.response.attestationObject)).get('fmt');
    if (fmt !== 'none') {
      console.warn(`[passkeys] register refused: attestation fmt ${String(fmt).slice(0, 20)}`);
      return { ok: false, reason: 'attestation' };
    }
  } catch {
    return { ok: false, reason: 'not_verified' };
  }
  let verification;
  try {
    verification = await verifyRegistrationResponse({
      response: reg,
      expectedChallenge: row.challenge,
      expectedOrigin: rp.origin,
      expectedRPID: rp.rpID,
      requireUserVerification: true,
    });
  } catch (e) {
    console.warn(`[passkeys] register refused: ${e instanceof Error ? e.name : 'error'}`);
    return { ok: false, reason: 'not_verified' };
  }
  if (!verification.verified || !verification.registrationInfo) return { ok: false, reason: 'not_verified' };
  const info = verification.registrationInfo;
  const count = await db.collection(PASSKEYS_COLLECTION).countDocuments({ user_id: user.id });
  if (count >= MAX_PASSKEYS_PER_ACCOUNT) return { ok: false, reason: 'limit' };
  const doc = passkeyRow({
    userId: user.id,
    credentialId: info.credential.id,
    publicKey: info.credential.publicKey,
    counter: info.credential.counter,
    transports: info.credential.transports ?? reg.response.transports,
    deviceLabel: cleanLabel(deviceLabel, 'Passkey'),
    backedUp: info.credentialBackedUp,
    rpID: rp.rpID,
    now,
  });
  try {
    const res = await db.collection<PasskeyRow>(PASSKEYS_COLLECTION).insertOne(doc);
    doc._id = res.insertedId;
  } catch (e) {
    if ((e as { code?: number }).code === 11000) return { ok: false, reason: 'duplicate' };
    throw e;
  }
  return {
    ok: true,
    passkey: { id: String(doc._id), label: doc.device_label, createdAt: now.toISOString(), lastUsedAt: null, synced: doc.backed_up },
  };
}

// ── Authentication (signing in) ────────────────────────────────────────────

/** Why a sign-in was refused. For logs and tests only: the reader always gets one answer. */
export type AuthenticationRefusal =
  | 'no_challenge'
  | 'bad_request'
  | 'unknown_credential'
  | 'wrong_rp'
  | 'not_verified'
  | 'counter'
  | 'no_user'
  | 'not_allowed';

export async function beginAuthentication(
  db: Db,
  rp: RelyingParty,
  now = new Date(),
): Promise<{ options: PublicKeyCredentialRequestOptionsJSON; nonce: string }> {
  await ensurePasskeyIndexes(db);
  // Discoverable credentials: no allowCredentials, so the reader types nothing
  // and the route says nothing about which accounts exist.
  const options = await generateAuthenticationOptions({ rpID: rp.rpID, userVerification: 'required', timeout: 120_000 });
  const nonce = await storeChallenge(db, { kind: 'authenticate', challenge: options.challenge, rp_id: rp.rpID }, CHALLENGE_TTL_MS, now);
  return { options, nonce };
}

/**
 * Check an assertion. On success: the counter and last_used_at are updated and
 * a single-use ticket is issued for the `passkey` provider's authorize().
 * `allowed(email)` is the flag's per-address rule (allowlist mode).
 */
export async function finishAuthentication(
  db: Db,
  rp: RelyingParty,
  nonce: string | null | undefined,
  response: unknown,
  allowed: (email: string) => boolean,
  now = new Date(),
): Promise<{ ok: true; ticket: string; userId: string } | { ok: false; reason: AuthenticationRefusal; credential?: string }> {
  await ensurePasskeyIndexes(db);
  // The challenge is spent first, whatever the answer turns out to be.
  const row = await takeChallenge(db, nonce, 'authenticate', rp.rpID, now);
  if (!row || !row.challenge) return { ok: false, reason: 'no_challenge' };
  const auth = response as AuthenticationResponseJSON;
  if (!auth || typeof auth !== 'object' || typeof auth.id !== 'string' || auth.id.length > 1400 || !auth.response) {
    return { ok: false, reason: 'bad_request' };
  }
  const passkey = await db.collection<PasskeyRow>(PASSKEYS_COLLECTION).findOne({ credential_id: auth.id });
  if (!passkey) return { ok: false, reason: 'unknown_credential', credential: redactId(auth.id) };
  if (passkey.rp_id !== rp.rpID) return { ok: false, reason: 'wrong_rp', credential: redactId(auth.id) };
  let verification;
  try {
    verification = await verifyAuthenticationResponse({
      response: auth,
      expectedChallenge: row.challenge,
      expectedOrigin: rp.origin,
      expectedRPID: rp.rpID,
      credential: {
        id: passkey.credential_id,
        publicKey: new Uint8Array(passkey.public_key.buffer),
        counter: passkey.counter,
        transports: passkey.transports,
      },
      requireUserVerification: true,
    });
  } catch (e) {
    // A counter that did not move forward (a cloned authenticator, or a replay
    // the challenge check missed). Refuse and log; the passkey is NOT deleted:
    // the reader keeps email and Google, and a human can look. Synced passkeys
    // report 0 every time, which the library accepts (0 and 0 is not a step back).
    const msg = e instanceof Error ? e.message : '';
    if (/counter/i.test(msg)) return { ok: false, reason: 'counter', credential: redactId(auth.id) };
    return { ok: false, reason: 'not_verified', credential: redactId(auth.id) };
  }
  if (!verification.verified) return { ok: false, reason: 'not_verified', credential: redactId(auth.id) };
  const user = await loadUser(db, passkey.user_id);
  if (!user) return { ok: false, reason: 'no_user', credential: redactId(auth.id) };
  if (!allowed(user.email)) return { ok: false, reason: 'not_allowed', credential: redactId(auth.id) };
  // Conditional on the counter we read, so two racing answers cannot both move it.
  await db.collection<PasskeyRow>(PASSKEYS_COLLECTION).updateOne(
    { _id: passkey._id, counter: passkey.counter },
    { $set: { counter: verification.authenticationInfo.newCounter, last_used_at: now, backed_up: verification.authenticationInfo.credentialBackedUp } },
  );
  const ticket = await storeChallenge(db, { kind: 'ticket', user_id: user.id, browser: sha256(nonce as string), rp_id: rp.rpID }, TICKET_TTL_MS, now);
  return { ok: true, ticket, userId: user.id };
}

/**
 * The `passkey` provider's authorize(): spend a ticket, return the account.
 * The ticket must come back from the browser that answered the challenge
 * (`browserNonce`, the challenge cookie). Single use: the row is deleted on
 * the first look, right or wrong.
 */
export async function redeemSignInTicket(
  db: Db,
  ticket: unknown,
  browserNonce: string | null | undefined,
  rpID: string,
  allowed: (email: string) => boolean,
  now = new Date(),
): Promise<PasskeyUser | null> {
  if (typeof ticket !== 'string' || !browserNonce) return null;
  const row = await takeChallenge(db, ticket, 'ticket', rpID, now);
  if (!row || !row.user_id || row.browser !== sha256(browserNonce)) return null;
  const user = await loadUser(db, row.user_id);
  if (!user || !allowed(user.email)) return null;
  return user;
}
