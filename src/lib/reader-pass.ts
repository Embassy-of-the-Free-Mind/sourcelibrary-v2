/**
 * The reader pass (v3 #1935 C3): a signed, expiring cookie that tells Cloudflare's
 * door check "this browser has been reading", so a returning reader is not shown the
 * "Performing security verification" page again.
 *
 * PRIOR ART: src/lib/reader-terms.ts (the terms cookie: an unsigned marker the edge
 * can only test for presence, so it cannot carry trust) and the 2026-12-08 door-check
 * clause that skips any request carrying a cookie NAMED authjs.session-token (also
 * presence-only, forgeable with any value). Neither can be verified at the edge.
 *
 * The cookie value is a Cloudflare "MessageMAC" that the WAF function
 * is_timed_hmac_valid_v0() verifies at the edge with the same key:
 *
 *   <asn>x<id>.<timestamp>-<mac>
 *   message   <asn>x<id>: the reader's network (ASN digits), the letter x, and 16 random
 *             hex characters (no personal data)
 *   .         the separator (length 1)
 *   timestamp 10-digit UNIX seconds when the pass was issued
 *   mac       base64url, no padding, of HMAC-SHA256(key, message + timestamp)
 *
 * The edge clause (ops security/tools/cloudflare/book-door-check.mjs) is
 *   not is_timed_hmac_valid_v0(<key>, http.request.cookies["sl_reader"][0],
 *                              7776000, http.request.timestamp.sec, 1, "s")
 * "s" = URL-safe base64 without padding. Format reference:
 * https://developers.cloudflare.com/ruleset-engine/rules-language/functions/#hmac-validation
 *
 * Bound to the network, so it cannot be shared (Derek, 2026-12-09). The ASN is signed, so it
 * cannot be edited; the web-origin Worker, which runs on every book page after the edge,
 * clears a pass whose ASN is not the request's (readerPassVerdict there). Cloudflare will not
 * take ip.src.asnum inside the HMAC function, or this would be done at the edge alone.
 * The server learns the ASN from the `x-sl-reader-asn` header, which the same Worker sets on
 * /api/reader-pass (overwriting anything the client sent). No header, no pass: the route
 * answers { enabled: false }.
 *
 * A pass is earned by two minutes of reading, enforced here, not in the browser. The clock
 * starts only on a book page the browser actually got: the web-origin Worker, which runs
 * after the door check, sets a signed start token (cookie sl_reader_start, `<asn>.<ts>.<mac>`)
 * on a desktop book page, and /api/reader-pass exchanges it for a pass once it is two
 * minutes old, on the same network. A script that never passed the door check never holds
 * one. Start tokens are signed with readerStartKey(key), a key DERIVED from the pass key: the
 * Worker holds only that one, and nothing it signs can pass as a pass (the edge checks
 * passes with the pass key itself). One start token yields one pass id (passIdFor), so
 * claiming it again does not mint a crowd of passes the audit would count apart.
 * Signed-in readers get a pass without the wait.
 *
 * The key is READER_PASS_SECRET. Without it the feature is off: no pass is issued and
 * the edge clause, if present, simply never matches, so readers are checked as before.
 */
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

export const READER_PASS_COOKIE = 'sl_reader';
/** Set by the web-origin Worker on /api/reader-pass: the request's ASN (workers/web-origin/src/index.ts). */
export const READER_PASS_ASN_HEADER = 'x-sl-reader-asn';
/** 90 days. Must equal the ttl in the edge clause. */
export const READER_PASS_TTL_SECONDS = 90 * 24 * 60 * 60;
/** Visible reading time before a pass is issued. */
export const READER_PASS_MIN_READ_SECONDS = 120;
/** A start token older than this is refused (a tab left open overnight starts again). */
export const READER_PASS_START_MAX_AGE_SECONDS = 6 * 60 * 60;
/** A pass older than this is renewed on the next visit, so a regular reader never runs out. */
export const READER_PASS_RENEW_AFTER_SECONDS = 7 * 24 * 60 * 60;

const PASS_RE = /^([1-9]\d{0,9})x([0-9a-f]{16})\.(\d{10})-([A-Za-z0-9_-]{43})$/;
const START_RE = /^([1-9]\d{0,9})\.(\d{10})\.([A-Za-z0-9_-]{43})$/;
export const READER_START_COOKIE = 'sl_reader_start';

function mac(key: string, message: string): string {
  return createHmac('sha256', key).update(message).digest('base64url');
}

function sameMac(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

export function readerPassKey(): string | null {
  const key = process.env.READER_PASS_SECRET;
  return key && key.length >= 32 ? key : null;
}

const ASN_RE = /^[1-9]\d{0,9}$/;

/** The reader's network as the edge reported it, or null if the header is missing or malformed. */
export function readerNetwork(header: string | null | undefined): string | null {
  const value = header?.trim();
  return value && ASN_RE.test(value) ? value : null;
}

/** A new pass for a reader on network `asn`, issued at `now` (UNIX seconds). `id` is 16 hex; random by default. */
export function makeReaderPass(key: string, now: number, asn: string, id: string = randomBytes(8).toString('hex')): string {
  if (!/^[0-9a-f]{16}$/.test(id)) throw new Error('reader pass id must be 16 hex characters');
  const message = `${asn}x${id}`;
  const ts = String(Math.floor(now));
  return `${message}.${ts}-${mac(key, message + ts)}`;
}

/** The pass's issue time if it is genuine, for network `asn`, and unexpired at `now`, else null. */
export function verifyReaderPass(key: string, value: string | undefined | null, now: number, asn: string): number | null {
  const m = value ? PASS_RE.exec(value) : null;
  if (!m) return null;
  const [, passAsn, id, ts, given] = m;
  if (passAsn !== asn) return null;
  if (!sameMac(given, mac(key, `${passAsn}x${id}${ts}`))) return null;
  const issued = Number(ts);
  if (issued > now + 60 || now - issued >= READER_PASS_TTL_SECONDS) return null;
  return issued;
}

/** The id of a well-formed pass (16 hex), else null. The signature is not checked here. */
export function readerPassId(value: string | undefined | null): string | null {
  const m = value ? PASS_RE.exec(value) : null;
  return m ? m[2] : null;
}

/**
 * The key start tokens are signed with: derived from the pass key, so the Worker that sets
 * start tokens never holds a key that can make a pass. Its value goes to the Worker as the
 * secret READER_START_KEY (scripts/maintenance/reader-start-key.mjs sets it without printing it).
 */
export function readerStartKey(key: string): string {
  return mac(key, 'sl-reader-start');
}

/** A start token for a reader on network `asn` at `now`, as the Worker makes it. */
export function makeStartToken(startKey: string, now: number, asn: string): string {
  const ts = String(Math.floor(now));
  return `${asn}.${ts}.${mac(startKey, `${asn}.${ts}`)}`;
}

/** True if the token is genuine, for network `asn`, and between the reading time and its max age. */
export function startTokenReady(startKey: string, token: string | undefined | null, now: number, asn: string): boolean {
  const issued = startTokenIssued(startKey, token, now, asn);
  // A few seconds of slack for clock and network jitter between two requests.
  return issued !== null && now - issued >= READER_PASS_MIN_READ_SECONDS - 5;
}

/**
 * When a start token was issued, if it is genuine, from this network and not stale; else
 * null. The route uses it at "start" to tell whether the reader can earn a pass here at all
 * (a reader who arrived by in-app navigation, or changed networks, holds no usable token).
 */
export function startTokenIssued(startKey: string, token: string | undefined | null, now: number, asn: string): number | null {
  const m = token ? START_RE.exec(token) : null;
  if (!m) return null;
  const [, tokenAsn, ts, given] = m;
  if (tokenAsn !== asn) return null;
  if (!sameMac(given, mac(startKey, `${tokenAsn}.${ts}`))) return null;
  const issued = Number(ts);
  if (issued > now + 60 || now - issued > READER_PASS_START_MAX_AGE_SECONDS) return null;
  return issued;
}

/** The pass id a start token earns: always the same one, so a token claimed twice is one pass. */
export function passIdFor(startKey: string, token: string): string {
  return createHmac('sha256', startKey).update(`id:${token}`).digest('hex').slice(0, 16);
}
