import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import {
  wantsDigest,
  buildEmailPrefsUpdate,
  mintUnsubscribeToken,
  verifyUnsubscribeToken,
  unsubscribeUrl,
  DIGEST_ON_FILTER,
} from '@/lib/email-prefs';

/**
 * users.email_prefs (#77 item 4). What these pin:
 * - absent is ON and only an explicit false is OFF (the list has always been
 *   opt-out; a `digest: true` filter would select almost nobody);
 * - a save without a real boolean writes nothing (absent is not empty);
 * - an unsubscribe token works for one account only, and with no secret
 *   nothing mints or verifies;
 * - the unsubscribe route has no GET, so a mail scanner opening the link
 *   cannot opt a reader out.
 */
describe('email preferences', () => {
  const priorAuth = process.env.AUTH_SECRET;
  const priorNextAuth = process.env.NEXTAUTH_SECRET;
  beforeEach(() => {
    process.env.AUTH_SECRET = 'test-secret-for-email-prefs';
    delete process.env.NEXTAUTH_SECRET;
  });
  afterEach(() => {
    if (priorAuth === undefined) delete process.env.AUTH_SECRET;
    else process.env.AUTH_SECRET = priorAuth;
    if (priorNextAuth === undefined) delete process.env.NEXTAUTH_SECRET;
    else process.env.NEXTAUTH_SECRET = priorNextAuth;
  });

  it('reads an absent or malformed preference as on, and only false as off', () => {
    expect(wantsDigest(null)).toBe(true);
    expect(wantsDigest({})).toBe(true);
    expect(wantsDigest({ email_prefs: null })).toBe(true);
    expect(wantsDigest({ email_prefs: {} })).toBe(true);
    expect(wantsDigest({ email_prefs: { digest: 'false' } })).toBe(true);
    expect(wantsDigest({ email_prefs: { digest: true } })).toBe(true);
    expect(wantsDigest({ email_prefs: { digest: false } })).toBe(false);
  });

  it('filters with $ne:false, so documents without the field are included', () => {
    expect(DIGEST_ON_FILTER).toEqual({ 'email_prefs.digest': { $ne: false } });
  });

  it('writes nothing unless digest is a boolean', () => {
    const now = new Date('2026-11-12T00:00:00Z');
    expect(buildEmailPrefsUpdate(null, 'account', now)).toBeNull();
    expect(buildEmailPrefsUpdate({}, 'account', now)).toBeNull();
    expect(buildEmailPrefsUpdate({ digest: '' }, 'account', now)).toBeNull();
    expect(buildEmailPrefsUpdate({ digest: 'false' }, 'account', now)).toBeNull();
    expect(buildEmailPrefsUpdate({ digest: 0 }, 'account', now)).toBeNull();
    expect(buildEmailPrefsUpdate({ digest: false }, 'account', now)).toEqual({
      email_prefs: { digest: false, updated_at: now, source: 'account' },
    });
    expect(buildEmailPrefsUpdate({ digest: true }, 'unsubscribe-link', now)?.email_prefs.digest).toBe(true);
  });

  it('mints a token that verifies for its own account only', () => {
    const a = '64b7f0c2a1b2c3d4e5f60718';
    const b = '64b7f0c2a1b2c3d4e5f60719';
    const token = mintUnsubscribeToken(a);
    expect(token).toMatch(/^[0-9a-f]{32}$/);
    expect(mintUnsubscribeToken(a)).toBe(token);
    expect(verifyUnsubscribeToken(a, token)).toBe(true);
    expect(verifyUnsubscribeToken(b, token)).toBe(false);
    expect(verifyUnsubscribeToken(a, token!.slice(0, 31) + (token!.endsWith('0') ? '1' : '0'))).toBe(false);
    expect(verifyUnsubscribeToken(a, '')).toBe(false);
    expect(verifyUnsubscribeToken(a, null)).toBe(false);
    expect(verifyUnsubscribeToken('', token)).toBe(false);
  });

  it('puts the account and token in the unsubscribe URL', () => {
    const a = '64b7f0c2a1b2c3d4e5f60718';
    expect(unsubscribeUrl(a)).toBe(`https://sourcelibrary.org/email/unsubscribe?u=${a}&t=${mintUnsubscribeToken(a)}`);
  });

  it('mints and verifies nothing without a secret', () => {
    const token = mintUnsubscribeToken('64b7f0c2a1b2c3d4e5f60718');
    delete process.env.AUTH_SECRET;
    expect(mintUnsubscribeToken('64b7f0c2a1b2c3d4e5f60718')).toBeNull();
    expect(unsubscribeUrl('64b7f0c2a1b2c3d4e5f60718')).toBeNull();
    expect(verifyUnsubscribeToken('64b7f0c2a1b2c3d4e5f60718', token)).toBe(false);
  });

  it('the unsubscribe route answers POST only and can only write digest:false', () => {
    const src = readFileSync('src/app/api/email/unsubscribe/route.ts', 'utf8');
    expect(src).toMatch(/export async function POST/);
    expect(src).not.toMatch(/export (async function|const) GET/);
    expect(src).toContain("buildEmailPrefsUpdate({ digest: false }, 'unsubscribe-link'");
    expect(src).toContain('verifyUnsubscribeToken(u, t)');
  });

  it('the audience refresh job never re-subscribes anyone', () => {
    const src = readFileSync('scripts/workers/refresh-newsletter-audience.mjs', 'utf8');
    // The only `unsubscribed: false` in the file is on the POST that ADDS a new contact.
    const hits = src.split('\n').filter((l) => /unsubscribed:\s*false/.test(l) && !l.trim().startsWith('*'));
    expect(hits).toHaveLength(1);
    expect(hits[0]).toContain('first_name');
    expect(src).not.toMatch(/digest:\s*true/);
  });
});
