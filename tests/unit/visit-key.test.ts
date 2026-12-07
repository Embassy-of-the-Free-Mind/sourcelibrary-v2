import { describe, it, expect, vi, beforeEach } from 'vitest';

// The visit key is the one thing that lets a visit be followed without a cookie (#850).
// What must hold, and what each test below would catch:
//   - one reader, one key, whichever server instance answers (the salt is shared);
//   - a different day, address or browser gives a different key;
//   - no address or no salt gives null, never a key that can be recomputed or shared;
//   - the salt is random and expires at the next UTC midnight.

type SaltDoc = { _id: string; salt: string; created_at: Date; expires_at: Date };
const store = new Map<string, SaltDoc>();
const indexes: Array<{ key: Record<string, number>; options: Record<string, unknown> }> = [];
let failDb = false;

vi.mock('@/lib/mongodb', () => ({
  getDb: vi.fn(async () => {
    if (failDb) throw new Error('database unreachable');
    return {
      collection: () => ({
        createIndex: async (key: Record<string, number>, options: Record<string, unknown>) => {
          indexes.push({ key, options });
        },
        findOneAndUpdate: async (filter: { _id: string }, update: { $setOnInsert: Omit<SaltDoc, '_id'> }) => {
          if (!store.has(filter._id)) store.set(filter._id, { _id: filter._id, ...update.$setOnInsert });
          return store.get(filter._id);
        },
        findOne: async (filter: { _id: string }) => store.get(filter._id) ?? null,
      }),
    };
  }),
}));

import {
  computeVisitKey, dailySalt, nextUtcMidnight, resetVisitKeyCacheForTests, utcDay, visitKey,
} from '@/lib/visit-key';

const UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) Safari/604.1';
const headers = (ip: string | null, ua = UA) =>
  new Headers({ 'user-agent': ua, ...(ip ? { 'x-forwarded-for': ip } : {}) });

beforeEach(() => {
  store.clear();
  indexes.length = 0;
  failDb = false;
  resetVisitKeyCacheForTests();
});

describe('computeVisitKey', () => {
  const salt = Buffer.from('a'.repeat(32));

  it('is 16 url-safe characters and stable for the same inputs', () => {
    const key = computeVisitKey(salt, '203.0.113.44', UA);
    expect(key).toMatch(/^[A-Za-z0-9_-]{16}$/);
    expect(computeVisitKey(salt, '203.0.113.44', UA)).toBe(key);
  });

  it('changes with the salt, the address and the user agent', () => {
    const key = computeVisitKey(salt, '203.0.113.44', UA);
    expect(computeVisitKey(Buffer.from('b'.repeat(32)), '203.0.113.44', UA)).not.toBe(key);
    expect(computeVisitKey(salt, '203.0.113.45', UA)).not.toBe(key);
    expect(computeVisitKey(salt, '203.0.113.44', UA + ' x')).not.toBe(key);
  });

  it('separates two addresses on one /24, which the stored truncated address cannot', () => {
    expect(computeVisitKey(salt, '203.0.113.1', UA)).not.toBe(computeVisitKey(salt, '203.0.113.2', UA));
  });
});

describe('visitKey', () => {
  it('gives one reader one key across calls, and never contains the address', async () => {
    const a = await visitKey(headers('203.0.113.44'));
    const b = await visitKey(headers('203.0.113.44'));
    expect(a).toBeTruthy();
    expect(b).toBe(a);
    expect(a).not.toContain('203');
  });

  it('gives a second server instance the same key, because the salt is shared', async () => {
    const a = await visitKey(headers('203.0.113.44'));
    resetVisitKeyCacheForTests(); // a cold instance: nothing in memory, the store still holds the salt
    expect(await visitKey(headers('203.0.113.44'))).toBe(a);
  });

  it('gives a new key the next day', async () => {
    const today = new Date('2026-11-24T23:59:00Z');
    const tomorrow = new Date('2026-11-25T00:01:00Z');
    const a = await visitKey(headers('203.0.113.44'), today);
    const b = await visitKey(headers('203.0.113.44'), tomorrow);
    expect(a).toBeTruthy();
    expect(b).toBeTruthy();
    expect(b).not.toBe(a);
    expect(store.size).toBe(2);
  });

  it('is null when the address is unknown, so strangers are not merged into one visitor', async () => {
    expect(await visitKey(headers(null))).toBeNull();
  });

  it('is null when the salt cannot be read, and never falls back to something derivable', async () => {
    failDb = true;
    expect(await visitKey(headers('203.0.113.44'))).toBeNull();
  });

  it('reads the reader, not the Cloudflare edge node, when the request came through Cloudflare', async () => {
    const viaEdgeA = new Headers({ 'user-agent': UA, 'x-forwarded-for': '172.70.248.13', 'cf-connecting-ip': '203.0.113.44' });
    const viaEdgeB = new Headers({ 'user-agent': UA, 'x-forwarded-for': '172.70.248.99', 'cf-connecting-ip': '203.0.113.44' });
    const other = new Headers({ 'user-agent': UA, 'x-forwarded-for': '172.70.248.13', 'cf-connecting-ip': '198.51.100.7' });
    const a = await visitKey(viaEdgeA);
    expect(await visitKey(viaEdgeB)).toBe(a);
    expect(await visitKey(other)).not.toBe(a);
  });
});

describe('the daily salt', () => {
  it('is 32 random bytes, stored once per UTC day, expiring at the next UTC midnight', async () => {
    const now = new Date('2026-11-24T10:30:00Z');
    const salt = await dailySalt(now);
    expect(salt).toHaveLength(32);
    const doc = store.get('2026-11-24')!;
    expect(doc.expires_at.toISOString()).toBe('2026-11-25T00:00:00.000Z');
    // The TTL index is what deletes it: expireAfterSeconds 0 on expires_at.
    expect(indexes).toEqual([{ key: { expires_at: 1 }, options: { expireAfterSeconds: 0 } }]);
  });

  it('differs from day to day', async () => {
    const a = await dailySalt(new Date('2026-11-24T10:00:00Z'));
    const b = await dailySalt(new Date('2026-11-25T10:00:00Z'));
    expect(a!.equals(b!)).toBe(false);
  });

  it('names days and midnights in UTC', () => {
    expect(utcDay(new Date('2026-11-24T23:59:59Z'))).toBe('2026-11-24');
    expect(nextUtcMidnight(new Date('2026-12-31T23:59:59Z')).toISOString()).toBe('2027-01-01T00:00:00.000Z');
  });
});
