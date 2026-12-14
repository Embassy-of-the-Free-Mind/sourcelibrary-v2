import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Db } from 'mongodb';

/**
 * #828: approving a key request used to mint a key with no end date, while a
 * key made by hand in the admin form expired in 90 days. Both are hand-made
 * grants. These pin that the approved key carries the expiry and that the
 * holder is told the date in the same email that carries the key.
 */
const minted = vi.fn();
const emailed = vi.fn();
vi.mock('@/lib/dataset/api-keys', () => ({
  generateApiKey: (...args: unknown[]) => { minted(...args); return Promise.resolve({ key: 'sl_data_test', doc: { key_prefix: 'sl_data_test...' } }); },
}));
vi.mock('@/lib/membership-email', () => ({
  sendApiKeyEmail: (...args: unknown[]) => { emailed(...args); return Promise.resolve(); },
}));

const REQUEST_ID = '0123456789abcdef01234567';
const fakeDb = (request: Record<string, unknown>) => ({
  collection: () => ({
    findOne: async () => ({ status: 'pending', ...request }),
    updateOne: async () => ({ modifiedCount: 1 }),
  }),
}) as unknown as Db;

beforeEach(() => {
  minted.mockClear();
  emailed.mockClear();
  process.env.RESEND_API_KEY = 'test';
});

describe('approving a key request', () => {
  it('mints a key that expires in 90 days and records what it was asked for', async () => {
    const { reviewKeyRequest } = await import('@/lib/dataset/api-key-review');
    const before = Date.now();
    const res = await reviewKeyRequest(fakeDb({ name: 'A Reader', email: 'reader@example.org', organization: null, use_case: '  A study of Ficino.  ', requested_tier: 'full', terms_version: '2026-11-08' }), REQUEST_ID, 'approve', 'admin');
    expect(res).toMatchObject({ ok: true, status: 'approved' });

    const options = minted.mock.calls[0][3] as { expiresAt: Date; purpose?: string; termsVersion?: string };
    const days = (options.expiresAt.getTime() - before) / (24 * 3600 * 1000);
    expect(days).toBeGreaterThan(89.99);
    expect(days).toBeLessThan(90.01);
    expect(options.purpose).toBe('A study of Ficino.');
    expect(options.termsVersion).toBe('2026-11-08');
  });

  it('mints a free key whatever tier the request named, and the paid tier only when the reviewer names it (#2223)', async () => {
    const { reviewKeyRequest } = await import('@/lib/dataset/api-key-review');
    const asked = { name: 'A Reader', email: 'reader@example.org', organization: null, use_case: 'fun' };
    // The request named the top tier, or (as the public form does) none at all: stored as 'full' before the fix.
    for (const requested_tier of ['full', 'enterprise', undefined]) {
      minted.mockClear();
      const res = await reviewKeyRequest(fakeDb({ ...asked, requested_tier }), REQUEST_ID, 'approve', 'admin');
      expect(res).toMatchObject({ ok: true, status: 'approved', tier: 'explorer' });
      expect(minted.mock.calls[0][1]).toBe('explorer');
    }
    minted.mockClear();
    const res = await reviewKeyRequest(fakeDb({ ...asked, requested_tier: 'explorer' }), REQUEST_ID, 'approve', 'admin', { tier: 'full' });
    expect(res).toMatchObject({ ok: true, status: 'approved', tier: 'full' });
    expect(minted.mock.calls[0][1]).toBe('full');
    // The address that asked is who to write to about the key.
    expect((minted.mock.calls[0][3] as { contact?: string }).contact).toBe('reader@example.org');
  });

  it('refuses a reviewer-named paid tier when the request says nothing about what it is for', async () => {
    const { reviewKeyRequest } = await import('@/lib/dataset/api-key-review');
    const res = await reviewKeyRequest(fakeDb({ name: 'A Reader', email: 'reader@example.org', organization: null, use_case: '   ', requested_tier: 'full' }), REQUEST_ID, 'approve', 'admin', { tier: 'full' });
    expect(res).toMatchObject({ ok: false, code: 400 });
    expect(minted).not.toHaveBeenCalled();
  });

  it('tells the holder the same date in the email that carries the key', async () => {
    const { reviewKeyRequest } = await import('@/lib/dataset/api-key-review');
    await reviewKeyRequest(fakeDb({ name: 'A Reader', email: 'reader@example.org', organization: null, use_case: 'x', requested_tier: 'explorer' }), REQUEST_ID, 'approve', 'admin');
    const keyExpiry = (minted.mock.calls[0][3] as { expiresAt: Date }).expiresAt;
    expect(emailed.mock.calls[0][4]).toBe(keyExpiry);
  });
});

describe('formatKeyExpiry', () => {
  it('writes the date out, in UTC, so it reads the same wherever the server is', async () => {
    const { formatKeyExpiry } = await import('@/lib/dataset/key-grant');
    expect(formatKeyExpiry(new Date('2027-02-22T23:30:00Z'))).toBe('22 February 2027');
    expect(formatKeyExpiry(new Date('2027-02-22T00:10:00Z'))).toBe('22 February 2027');
  });
});
