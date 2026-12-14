import { createHmac } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import {
  READER_PASS_MIN_READ_SECONDS,
  READER_PASS_TTL_SECONDS,
  makeReaderPass,
  makeStartToken,
  passIdFor,
  readerNetwork,
  readerPassId,
  readerPassKey,
  readerStartKey,
  startTokenIssued,
  startTokenReady,
  verifyReaderPass,
} from '@/lib/reader-pass';

const KEY = 'k'.repeat(64);
const NOW = 1_796_000_000;
const HOME = '1136'; // the reader's network (ASN)
const ELSEWHERE = '16509';

/**
 * Cloudflare's is_timed_hmac_valid_v0(key, value, ttl, now, 1, "s"), written from its
 * documentation and NOT from src/lib/reader-pass.ts, so a format drift between the two
 * fails here instead of silently at the edge: MessageMAC matches (.+)(.*)(\d{10})-(.{43,});
 * the MAC is over message + timestamp (the separator excluded), base64url without padding.
 */
function cloudflareAccepts(key: string, value: string, ttl: number, now: number, separatorLength: number): boolean {
  const m = /^(.+)(\d{10})-(.{43,})$/.exec(value);
  if (!m) return false;
  const [, prefix, ts, given] = m;
  const message = prefix.slice(0, prefix.length - separatorLength);
  if (!message) return false;
  const expected = createHmac('sha256', key).update(message + ts).digest('base64url');
  return expected === given && now < Number(ts) + ttl;
}

/**
 * What a reader on `requestAsn` meets: the door-check clause in ops book-door-check.mjs
 *   is_timed_hmac_valid_v0(key, http.request.cookies["sl_reader"][0], ttl, now, 1, "s")
 * and then the web-origin Worker, which refuses a pass whose network is not the request's
 * (its own test: tests/unit/web-origin-reader-pass.test.ts). Written from the format, not the lib.
 */
function edgeSkipsDoor(key: string, cookie: string | undefined, requestAsn: string, now: number): boolean {
  if (!cookie || !cloudflareAccepts(key, cookie, READER_PASS_TTL_SECONDS, now, 1)) return false;
  return cookie.startsWith(`${requestAsn}x`);
}

describe('reader pass', () => {
  afterEach(() => {
    delete process.env.READER_PASS_SECRET;
  });

  it('issues a pass the edge accepts from the same network, and our own check agrees', () => {
    const pass = makeReaderPass(KEY, NOW, HOME);
    expect(edgeSkipsDoor(KEY, pass, HOME, NOW + 10)).toBe(true);
    expect(verifyReaderPass(KEY, pass, NOW + 10, HOME)).toBe(NOW);
  });

  it('a copied pass is refused on another network, and its network cannot be edited', () => {
    const pass = makeReaderPass(KEY, NOW, HOME);
    expect(edgeSkipsDoor(KEY, pass, ELSEWHERE, NOW + 10)).toBe(false);
    expect(verifyReaderPass(KEY, pass, NOW + 10, ELSEWHERE)).toBeNull();
    const relabelled = pass.replace(`${HOME}x`, `${ELSEWHERE}x`);
    expect(cloudflareAccepts(KEY, relabelled, READER_PASS_TTL_SECONDS, NOW + 10, 1)).toBe(false);
    expect(verifyReaderPass(KEY, relabelled, NOW + 10, ELSEWHERE)).toBeNull();
  });

  it('refuses a pass signed with another key, or edited', () => {
    const pass = makeReaderPass(KEY, NOW, HOME);
    expect(edgeSkipsDoor('x'.repeat(64), pass, HOME, NOW)).toBe(false);
    expect(verifyReaderPass('x'.repeat(64), pass, NOW, HOME)).toBeNull();
    const edited = pass.replace(/^./, (c) => (c === 'a' ? 'b' : 'a'));
    expect(verifyReaderPass(KEY, edited, NOW, HOME)).toBeNull();
    expect(edgeSkipsDoor(KEY, edited, HOME, NOW)).toBe(false);
  });

  it('expires after 90 days on both sides', () => {
    const pass = makeReaderPass(KEY, NOW, HOME);
    const later = NOW + READER_PASS_TTL_SECONDS;
    expect(edgeSkipsDoor(KEY, pass, HOME, later)).toBe(false);
    expect(verifyReaderPass(KEY, pass, later, HOME)).toBeNull();
    expect(verifyReaderPass(KEY, pass, later - 1, HOME)).toBe(NOW);
  });

  it('refuses garbage and a missing cookie', () => {
    expect(verifyReaderPass(KEY, undefined, NOW, HOME)).toBeNull();
    expect(verifyReaderPass(KEY, 'present', NOW, HOME)).toBeNull();
    expect(edgeSkipsDoor(KEY, undefined, HOME, NOW)).toBe(false);
    expect(edgeSkipsDoor(KEY, 'present', HOME, NOW)).toBe(false);
  });

  it('reads the network header strictly', () => {
    expect(readerNetwork(' 1136 ')).toBe('1136');
    expect(readerNetwork(null)).toBeNull();
    expect(readerNetwork('')).toBeNull();
    expect(readerNetwork('0')).toBeNull();
    expect(readerNetwork('1136:abc')).toBeNull();
    expect(readerNetwork('12345678901')).toBeNull();
  });

  it('exchanges a start token only after the reading time, before it goes stale, on its network', () => {
    const sk = readerStartKey(KEY);
    const start = makeStartToken(sk, NOW, HOME);
    expect(startTokenReady(sk, start, NOW + 30, HOME)).toBe(false);
    expect(startTokenReady(sk, start, NOW + READER_PASS_MIN_READ_SECONDS, HOME)).toBe(true);
    expect(startTokenReady(sk, start, NOW + READER_PASS_MIN_READ_SECONDS, ELSEWHERE)).toBe(false);
    expect(startTokenReady(sk, start, NOW + 7 * 3600, HOME)).toBe(false);
    expect(startTokenReady(readerStartKey('x'.repeat(64)), start, NOW + READER_PASS_MIN_READ_SECONDS, HOME)).toBe(false);
    // usable at once (the route's "start" check), unusable elsewhere or when stale
    expect(startTokenIssued(sk, start, NOW, HOME)).toBe(NOW);
    expect(startTokenIssued(sk, start, NOW, ELSEWHERE)).toBeNull();
    expect(startTokenIssued(sk, start, NOW + 7 * 3600, HOME)).toBeNull();
    // signed with the pass key itself instead of the derived one: refused
    expect(startTokenReady(sk, makeStartToken(KEY, NOW, HOME), NOW + 200, HOME)).toBe(false);
  });

  it('a start token is not a pass, however it is rearranged (independent read, 2026-12-09)', () => {
    const start = makeStartToken(readerStartKey(KEY), NOW, HOME);
    const [asn, ts, sig] = start.split('.');
    for (const candidate of [start, `${asn}.${ts}-${sig}`, `start.${ts}-${sig}`, `${asn}x${'0'.repeat(16)}.${ts}-${sig}`]) {
      expect(cloudflareAccepts(KEY, candidate, READER_PASS_TTL_SECONDS, NOW + 200, 1)).toBe(false);
      expect(verifyReaderPass(KEY, candidate, NOW + 200, HOME)).toBeNull();
    }
  });

  it('one start token earns one pass id, a different token another', () => {
    const sk = readerStartKey(KEY);
    const a = makeStartToken(sk, NOW, HOME);
    const b = makeStartToken(sk, NOW + 1, HOME);
    expect(passIdFor(sk, a)).toBe(passIdFor(sk, a));
    expect(passIdFor(sk, a)).not.toBe(passIdFor(sk, b));
    expect(readerPassId(makeReaderPass(KEY, NOW, HOME, passIdFor(sk, a)))).toBe(passIdFor(sk, a));
  });

  it('is off without a long enough key', () => {
    process.env.READER_PASS_SECRET = 'short';
    expect(readerPassKey()).toBeNull();
    process.env.READER_PASS_SECRET = KEY;
    expect(readerPassKey()).toBe(KEY);
  });
});
