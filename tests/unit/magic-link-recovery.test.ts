import { describe, expect, it } from 'vitest';
import { isGoogleMailAddress, readMagicLinkCallback } from '@/lib/magic-link-recovery';

describe('isGoogleMailAddress', () => {
  it('accepts gmail.com and googlemail.com, any case, with stray spaces', () => {
    expect(isGoogleMailAddress('reader@gmail.com')).toBe(true);
    expect(isGoogleMailAddress(' Reader@GMAIL.com ')).toBe(true);
    expect(isGoogleMailAddress('reader@googlemail.com')).toBe(true);
  });

  it('rejects lookalikes and other providers', () => {
    expect(isGoogleMailAddress('reader@gmail.co')).toBe(false);
    expect(isGoogleMailAddress('reader@notgmail.com')).toBe(false);
    expect(isGoogleMailAddress('reader@gmail.com.evil.org')).toBe(false);
    expect(isGoogleMailAddress('reader@hotmail.es')).toBe(false);
    expect(isGoogleMailAddress('gmail.com')).toBe(false);
    expect(isGoogleMailAddress('')).toBe(false);
    expect(isGoogleMailAddress(null)).toBe(false);
  });
});

describe('readMagicLinkCallback', () => {
  const link =
    'https://sourcelibrary.org/api/auth/callback/nodemailer?callbackUrl=https%3A%2F%2Fsourcelibrary.org%2Fbook%2Fabc&token=SECRET&email=reader%40gmail.com';

  it('reads the address and return path, never the token', () => {
    const out = readMagicLinkCallback(link);
    expect(out).toEqual({ email: 'reader@gmail.com', callbackUrl: 'https://sourcelibrary.org/book/abc' });
    expect(JSON.stringify(out)).not.toContain('SECRET');
  });

  it('returns nulls for a missing or unparseable link', () => {
    expect(readMagicLinkCallback(undefined)).toEqual({ email: null, callbackUrl: null });
    expect(readMagicLinkCallback('not a url')).toEqual({ email: null, callbackUrl: null });
  });

  it('drops an email param that is not shaped like an address', () => {
    expect(readMagicLinkCallback('https://sourcelibrary.org/api/auth/callback/nodemailer?email=hello').email).toBeNull();
  });
});
