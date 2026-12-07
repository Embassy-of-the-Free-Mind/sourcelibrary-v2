import { describe, it, expect } from 'vitest';
import { parseGrantFields } from '@/lib/dataset/key-grant';

/**
 * The admin route's cap and expiry (#828). The failure these pin: `Number(null)`,
 * `Number('')` and `Number(false)` are all 0, and 0 means "remove the limit", so
 * a blank form field or a null in a script silently lifted a key's cap or expiry.
 */
const now = new Date('2026-11-24T00:00:00Z');
const day = 24 * 3600 * 1000;

describe('parseGrantFields', () => {
  it('leaves what was not sent alone', () => {
    expect(parseGrantFields({}, { now })).toEqual({});
  });

  it('a new key expires in the default number of days when nothing is said', () => {
    expect(parseGrantFields({}, { defaultExpiryDays: 90, now })).toEqual({ expiresAt: new Date(now.getTime() + 90 * day) });
  });

  it('reads a cap from a number or a string of digits', () => {
    expect(parseGrantFields({ pages_per_day: 10000 }, { now })).toEqual({ pagesPerDay: 10000 });
    expect(parseGrantFields({ pages_per_day: ' 500 ' }, { now })).toEqual({ pagesPerDay: 500 });
  });

  it('removes a limit only when 0 or null is written out', () => {
    expect(parseGrantFields({ pages_per_day: 0 }, { now })).toEqual({ pagesPerDay: 0 });
    expect(parseGrantFields({ expires_in_days: 0 }, { now })).toEqual({ expiresAt: null });
    expect(parseGrantFields({ expires_at: null }, { now })).toEqual({ expiresAt: null });
  });

  it('refuses a cap it cannot read instead of reading it as 0', () => {
    for (const bad of [null, '', '  ', false, true, 'ten', -1, 1.5, '1e3', [], {}]) {
      expect(parseGrantFields({ pages_per_day: bad }, { now }), JSON.stringify(bad)).toHaveProperty('error');
    }
  });

  it('refuses an expiry it cannot read instead of removing it', () => {
    for (const bad of [null, '', false, 'soon', -1, 0.5, 1e9, 3651]) {
      expect(parseGrantFields({ expires_in_days: bad }, { now }), JSON.stringify(bad)).toHaveProperty('error');
    }
    for (const bad of ['', 'not a date', 0, false, 20270101]) {
      expect(parseGrantFields({ expires_at: bad }, { now }), JSON.stringify(bad)).toHaveProperty('error');
    }
  });

  it('expires_at wins over expires_in_days and over the default', () => {
    const out = parseGrantFields({ expires_at: '2027-02-22T00:00:00Z', expires_in_days: 5 }, { defaultExpiryDays: 90, now });
    expect(out).toEqual({ expiresAt: new Date('2027-02-22T00:00:00Z') });
  });
});
