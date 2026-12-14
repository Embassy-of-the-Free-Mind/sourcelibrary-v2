import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * A suspended API key (#2037). Eight free keys on eight accounts, one person,
 * took 215,000 pages in three weeks. Stopping a key did nothing while its
 * account could make a new one, or turn the suspended key into a revoked one
 * and then make a new one. Both doors are pinned here.
 */

type Row = { _id: string; user_id: string; status: string };
let rows: Row[] = [];

// The smallest collection that honours the three fields revokeApiKey filters on.
// A fake that ignored `status` would pass with the old code, which is the bug.
vi.mock('@/lib/mongodb', () => ({
  getDb: async () => ({
    collection: () => ({
      updateOne: async (filter: Record<string, unknown>, update: { $set: Partial<Row> }) => {
        const hit = rows.find((r) =>
          String(filter._id) === r._id
          && filter.user_id === r.user_id
          && (filter.status === undefined || filter.status === r.status));
        if (hit) Object.assign(hit, update.$set);
        return { modifiedCount: hit ? 1 : 0 };
      },
    }),
  }),
}));

import { freeKeyRefusal, revokeApiKey } from '@/lib/dataset/api-keys';

// A made-up document id (24 hex characters, the shape keyIdFilter expects).
const DOC_ID = 'a'.repeat(24);

describe('freeKeyRefusal', () => {
  it('lets an account with no key make one', () => {
    expect(freeKeyRefusal([])).toBeNull();
  });

  it('lets an account whose only key is revoked or expired make one', () => {
    expect(freeKeyRefusal([{ tier: 'explorer', status: 'revoked' }, { tier: 'explorer', status: 'expired' }])).toBeNull();
  });

  it('refuses a second free key with 409 and says how to ask for more', () => {
    const r = freeKeyRefusal([{ tier: 'explorer', status: 'active' }]);
    expect(r?.status).toBe(409);
    expect(r?.error).toContain('team@sourcelibrary.org');
  });

  it('refuses any new key while the account holds a suspended one, with 403', () => {
    const r = freeKeyRefusal([{ tier: 'explorer', status: 'suspended' }]);
    expect(r?.status).toBe(403);
    expect(r?.suspended).toBe(true);
    expect(r?.error).toContain('team@sourcelibrary.org');
  });

  it('a suspension outranks the one-key rule and an old revoked key', () => {
    const r = freeKeyRefusal([
      { tier: 'explorer', status: 'revoked' },
      { tier: 'explorer', status: 'suspended' },
      { tier: 'explorer', status: 'active' },
    ]);
    expect(r?.status).toBe(403);
  });
});

describe('revokeApiKey', () => {
  beforeEach(() => { rows = []; });

  it('revokes the holder’s own active key', async () => {
    rows = [{ _id: DOC_ID, user_id: 'u1', status: 'active' }];
    expect(await revokeApiKey(DOC_ID, 'u1')).toBe(true);
    expect(rows[0].status).toBe('revoked');
  });

  it('leaves a suspended key suspended, so the account still cannot make a new one', async () => {
    rows = [{ _id: DOC_ID, user_id: 'u1', status: 'suspended' }];
    expect(await revokeApiKey(DOC_ID, 'u1')).toBe(false);
    expect(rows[0].status).toBe('suspended');
    expect(freeKeyRefusal(rows.map((r) => ({ tier: 'explorer' as const, status: r.status as 'suspended' })))?.status).toBe(403);
  });

  it('does not touch another account’s key', async () => {
    rows = [{ _id: DOC_ID, user_id: 'u1', status: 'active' }];
    expect(await revokeApiKey(DOC_ID, 'u2')).toBe(false);
    expect(rows[0].status).toBe('active');
  });
});
