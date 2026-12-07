import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { freeKeyHolder, holderPoolKeyIds } from '@/lib/api-usage';

/**
 * A free key's daily pages are counted against its holder (#828). Counted per
 * key, revoking a key and making a new one started the day again: three keys
 * named astro, astro-2 and astro-3 each drew a full allowance within two days.
 */
describe('freeKeyHolder', () => {
  it('a free key counts against its holder', () => {
    expect(freeKeyHolder({ kind: 'apikey', apiKeyId: 'k1', apiKeyTier: 'explorer', userId: 'u1' })).toBe('u1');
  });

  it('an unknown or absent tier is the free tier, as in pickLimit', () => {
    expect(freeKeyHolder({ kind: 'apikey', apiKeyId: 'k1', userId: 'u1' })).toBe('u1');
    expect(freeKeyHolder({ kind: 'apikey', apiKeyId: 'k1', apiKeyTier: 'bogus', userId: 'u1' })).toBe('u1');
  });

  it('a partner key stays per key: its cap was set on that key by hand', () => {
    for (const tier of ['language', 'domain', 'full', 'enterprise']) {
      expect(freeKeyHolder({ kind: 'apikey', apiKeyId: 'k1', apiKeyTier: tier, userId: 'u1' })).toBeNull();
    }
  });

  it('a key with no holder on record is counted per key, never pooled under an empty name', () => {
    expect(freeKeyHolder({ kind: 'apikey', apiKeyId: 'k1', apiKeyTier: 'explorer' })).toBeNull();
    expect(freeKeyHolder({ kind: 'apikey', apiKeyId: 'k1', apiKeyTier: 'explorer', userId: '' })).toBeNull();
  });

  it('never applies to a signed-in or anonymous caller', () => {
    expect(freeKeyHolder({ kind: 'session', userId: 'u1' })).toBeNull();
    expect(freeKeyHolder({ kind: 'anon' })).toBeNull();
  });
});

describe('holderPoolKeyIds: which keys count together', () => {
  const keys = [
    { _id: 'free-old', tier: 'explorer' },
    { _id: 'free-revoked', tier: 'explorer' },
    { _id: 'no-tier' },
    { _id: 'unknown-tier', tier: 'bogus' },
    { _id: 'partner', tier: 'full' },
    { _id: 'partner-2', tier: 'domain' },
  ];

  it('a free key counts with every other free key of its holder', () => {
    expect(holderPoolKeyIds('free-new', keys).sort()).toEqual(['free-new', 'free-old', 'free-revoked', 'no-tier', 'unknown-tier']);
  });

  it("a partner key under the same account is left out: its pages are not the free allowance's", () => {
    const pool = holderPoolKeyIds('free-new', keys);
    expect(pool).not.toContain('partner');
    expect(pool).not.toContain('partner-2');
  });

  it('always holds the asking key, once, even when the lookup found nothing', () => {
    expect(holderPoolKeyIds('k1', [])).toEqual(['k1']);
    expect(holderPoolKeyIds('k1', [{ _id: 'k1', tier: 'explorer' }])).toEqual(['k1']);
  });
});

/**
 * The count itself needs a database, so this reads the source: the pool has to
 * reach BOTH sums (the text log and the bulk door's log), and the key lookup
 * must not filter out revoked keys. Dropping any of the three brings back the
 * reset-by-reminting this change exists to stop.
 */
describe('getPagesServedLast24h uses the holder pool on both doors', () => {
  const src = readFileSync(join(process.cwd(), 'src/lib/api-usage.ts'), 'utf8');

  it('the text log is summed over the pool', () => {
    expect(src).toMatch(/if \(pool\) filter\.api_key_id = \{ \$in: pool \};/);
  });

  it("the bulk door's log is summed over the pool", () => {
    expect(src).toMatch(/getBulkPagesLast24h\(pool \?\? \[input\.identity\.apiKeyId\]\)/);
  });

  it('the lookup takes every key of the holder, revoked ones included', () => {
    const lookup = src.match(/collection\('api_keys'\)\.find\((\{[^)]*\})\)/);
    expect(lookup).not.toBeNull();
    expect(lookup![1]).toContain('user_id: holder');
    expect(lookup![1]).not.toMatch(/status|revoked/);
  });
});
