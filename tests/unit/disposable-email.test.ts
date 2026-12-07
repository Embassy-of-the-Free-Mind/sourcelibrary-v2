import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import path from 'path';
import { isDisposableEmail } from '@/lib/disposable-email';

describe('isDisposableEmail (#1470)', () => {
  it('flags listed throwaway domains, any case, and their subdomains', () => {
    expect(isDisposableEmail('bot1@mailinator.com')).toBe(true);
    expect(isDisposableEmail('Bot1@YOPMAIL.COM')).toBe(true);
    expect(isDisposableEmail('x@inbox.guerrillamail.com')).toBe(true);
    expect(isDisposableEmail('x@sharklasers.com.')).toBe(true);
  });

  it('passes ordinary and look-alike addresses', () => {
    expect(isDisposableEmail('reader@gmail.com')).toBe(false);
    expect(isDisposableEmail('scholar@uni-heidelberg.de')).toBe(false);
    expect(isDisposableEmail('x@notmailinator.com')).toBe(false);
    expect(isDisposableEmail('mailinator.com@gmail.com')).toBe(false);
    expect(isDisposableEmail('')).toBe(false);
    expect(isDisposableEmail(null)).toBe(false);
    expect(isDisposableEmail('no-at-sign')).toBe(false);
  });

  it('leaves permanent forwarding aliases alone', () => {
    expect(isDisposableEmail('reader@anonaddy.me')).toBe(false);
    expect(isDisposableEmail('x@reader.anonaddy.me')).toBe(false);
    expect(isDisposableEmail('reader@spamgourmet.com')).toBe(false);
  });
});
