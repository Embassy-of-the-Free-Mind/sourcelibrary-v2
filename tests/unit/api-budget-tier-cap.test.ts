import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pickLimit } from '@/lib/api-budget';
import { DATASET_TIERS } from '@/lib/dataset/types';
import type { ApiIdentity } from '@/lib/api-auth';

/**
 * Business-model invariant (the "/text hole", closed 2026-07-05): the free
 * Explorer API tier must be page-capped on /api/books/[id]/text, while paid
 * tiers stay uncapped. Before the fix, pickLimit handed EVERY apikey identity
 * Infinity — so a free Explorer key could pull the whole corpus (one key had
 * extracted ~1.9M pages). These tests pin the mapping so it can't regress.
 */

const key = (tier?: string): ApiIdentity => ({
  kind: 'apikey',
  apiKeyId: 'k1',
  userId: 'u1',
  apiKeyTier: tier,
});

describe('pickLimit — API key tier caps on /text', () => {
  it('caps the free Explorer tier at its published daily budget (finite, above session)', () => {
    const { limit, tier } = pickLimit(key('explorer'));
    expect(limit).toBe(DATASET_TIERS.explorer.pagesPerDay);
    // Raised 100 → 2000 in #4366: a free key must OUT-RANK anonymous (500)
    // and session (1000) access — identity is an upgrade, never a downgrade.
    expect(limit).toBe(2000);
    expect(Number.isFinite(limit)).toBe(true);
    expect(tier).toBe('apikey');
  });

  it('leaves paid tiers uncapped (pagesPerDay: 0 → Infinity)', () => {
    for (const t of ['language', 'domain', 'full', 'enterprise'] as const) {
      expect(pickLimit(key(t)).limit).toBe(Number.POSITIVE_INFINITY);
    }
  });

  it('treats an unknown or absent tier as Explorer (safe floor, never unlimited)', () => {
    expect(pickLimit(key('bogus')).limit).toBe(DATASET_TIERS.explorer.pagesPerDay);
    expect(pickLimit(key(undefined)).limit).toBe(DATASET_TIERS.explorer.pagesPerDay);
  });

  it('keeps verified bots (SEO crawlers) uncapped', () => {
    expect(pickLimit({ kind: 'bot', bot: 'googlebot' }).limit).toBe(Number.POSITIVE_INFINITY);
  });

  it('applies the session and anon page budgets unchanged', () => {
    expect(pickLimit({ kind: 'session', userId: 'u1' }).tier).toBe('session');
    expect(pickLimit({ kind: 'anon' }).tier).toBe('anon');
  });
});

/**
 * A key's own cap (#828). Until then the stored per-key number held on the bulk
 * door only, so a partner could not be given a daily limit without being
 * dropped to the free tier: every hand-made key was unlimited.
 */
describe("pickLimit: a key's own daily page cap", () => {
  const capped = (tier: string, own: number): ApiIdentity => ({ ...key(tier), apiKeyPagesPerDay: own });

  it('caps a paid-tier key at its own number', () => {
    for (const t of ['language', 'domain', 'full', 'enterprise']) {
      expect(pickLimit(capped(t, 10000)).limit).toBe(10000);
    }
  });

  it('leaves a paid-tier key uncapped when its own number is 0 or absent', () => {
    expect(pickLimit(capped('full', 0)).limit).toBe(Number.POSITIVE_INFINITY);
    expect(pickLimit(key('domain')).limit).toBe(Number.POSITIVE_INFINITY);
  });

  it('never lowers a free key below the published cap (keys minted at 100 still store 100)', () => {
    expect(pickLimit(capped('explorer', 100)).limit).toBe(DATASET_TIERS.explorer.pagesPerDay);
  });

  it('lets a free key be raised by hand', () => {
    expect(pickLimit(capped('explorer', 5000)).limit).toBe(5000);
  });

  it('carries the stored cap from the key doc into the identity', async () => {
    const { apiKeyIdentity } = await import('@/lib/api-limits');
    const identity = apiKeyIdentity({
      _id: 'abc', key_hash: 'h', key_prefix: 'p', user_id: 'u', name: 'n', tier: 'domain',
      permissions: { languages: '*', clusters: '*' },
      rate_limit: { requests_per_minute: 120, pages_per_day: 10000 },
      status: 'active', created_at: new Date(), last_used_at: null, expires_at: null,
    });
    expect(identity).toMatchObject({ kind: 'apikey', apiKeyId: 'abc', apiKeyTier: 'domain', apiKeyPagesPerDay: 10000 });
    expect(pickLimit(identity).limit).toBe(10000);
  });

  it('reads a cap stored as a string as that number, never as no cap', async () => {
    const { apiKeyIdentity } = await import('@/lib/api-limits');
    const doc = (pagesPerDay: unknown) => ({
      _id: 'abc', key_hash: 'h', key_prefix: 'p', user_id: 'u', name: 'n', tier: 'domain' as const,
      permissions: { languages: '*' as const, clusters: '*' as const },
      rate_limit: { requests_per_minute: 120, pages_per_day: pagesPerDay as number },
      status: 'active' as const, created_at: new Date(), last_used_at: null, expires_at: null,
    });
    // A string limit is not finite to Number.isFinite, and "not finite" is how
    // checkPageBudget spells "uncapped": the key would have had no cap at all.
    expect(pickLimit(apiKeyIdentity(doc('500'))).limit).toBe(500);
    for (const junk of ['abc', null, undefined, NaN, -5]) {
      expect(pickLimit(apiKeyIdentity(doc(junk))).limit).toBe(Number.POSITIVE_INFINITY);
    }
  });
});

/**
 * Absence invariant: a door that spells a key identity out by hand drops the
 * key's own cap and serves it at the tier default. Deleting the helper call is
 * the failure, so a source check is the right shape here.
 */
describe('key identities are built in one place', () => {
  it("no file outside api-limits.ts writes kind: 'apikey' as an object literal", () => {
    const offenders: string[] = [];
    const walk = (dir: string) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (/\.(ts|tsx)$/.test(entry.name) && !full.endsWith(join('lib', 'api-limits.ts'))
          && /kind:\s*'apikey'/.test(readFileSync(full, 'utf8'))) offenders.push(full);
      }
    };
    walk(join(process.cwd(), 'src'));
    expect(offenders).toEqual([]);
  });
});
