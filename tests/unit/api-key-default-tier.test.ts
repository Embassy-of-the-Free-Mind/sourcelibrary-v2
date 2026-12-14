import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync } from 'fs';
import { join, relative } from 'path';
import { DATASET_TIERS } from '@/lib/dataset/types';
import { DEFAULT_GRANT_TIER, isUncappedTier, requestedTierOf, uncappedGrantRefusal } from '@/lib/dataset/key-grant';

/**
 * #2223: the top tier was the fallback wherever a key's tier was chosen, so a
 * request that named no tier, approved with one tap, became a key with no daily
 * cap (17 live on 2026-12-11, none paid for). These pin that the fallback is the
 * free tier and that an uncapped key has to say what it is for and who holds it.
 */
describe('the tier a key gets when nobody names one', () => {
  it('is the free tier, and the free tier has a daily cap', () => {
    expect(DEFAULT_GRANT_TIER).toBe('explorer');
    expect(DATASET_TIERS[DEFAULT_GRANT_TIER].pagesPerDay).toBeGreaterThan(0);
    expect(isUncappedTier(DEFAULT_GRANT_TIER)).toBe(false);
  });

  it('reads a request with no tier, or a made-up one, as asking for the free tier', () => {
    for (const v of [undefined, null, '', 'gold', 'toString', 42, {}]) expect(requestedTierOf(v)).toBe('explorer');
    expect(requestedTierOf('domain')).toBe('domain');
  });

  it('knows every paid tier is uncapped', () => {
    for (const t of ['language', 'domain', 'full', 'enterprise']) expect(isUncappedTier(t)).toBe(true);
    expect(isUncappedTier('gold')).toBe(false);
  });

  it('no file that makes or reviews a key falls back to a paid tier', () => {
    const files = [
      'src/app/api/dataset/v1/request-key/route.ts',
      'src/app/api/dataset/v1/keys/route.ts',
      'src/app/api/admin/api-keys/route.ts',
      'src/app/api/admin/api-key-requests/route.ts',
      'src/app/api/admin/decisions/route.ts',
      'src/lib/dataset/api-key-review.ts',
      'src/lib/dataset/api-keys.ts',
      'src/lib/decision-queue-sources.ts',
    ];
    // Every file under src/app/api and src/lib that mints or reviews a key must be on the list,
    // so a new one cannot arrive unread.
    const callers: string[] = [];
    const walk = (dir: string) => {
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        const p = join(dir, e.name);
        if (e.isDirectory()) walk(p);
        else if (/\.tsx?$/.test(e.name) && /\b(generateApiKey|reviewKeyRequest)\(/.test(readFileSync(p, 'utf8'))) callers.push(relative(process.cwd(), p));
      }
    };
    walk(join(process.cwd(), 'src/app/api'));
    walk(join(process.cwd(), 'src/lib'));
    expect(callers.filter((c) => !files.includes(c))).toEqual([]);

    for (const f of files) {
      const code = readFileSync(join(process.cwd(), f), 'utf8')
        .split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');
      // No paid tier written out at all (a fallback, a default, a ternary arm, a literal argument),
      // in either quote style. Only a comparison (`tier === 'domain'`) may name one.
      const literals = code.match(/(?<![=!]==\s*)['"](full|enterprise|domain|language)['"]/g) ?? [];
      expect(literals, f).toEqual([]);
    }
  });
});

describe('a key with no daily cap', () => {
  it('needs a purpose and a contact', () => {
    expect(uncappedGrantRefusal({ tier: 'full' })).toMatch(/purpose and contact/);
    expect(uncappedGrantRefusal({ tier: 'full', purpose: 'A licensed corpus study' })).toMatch(/needs contact/);
    expect(uncappedGrantRefusal({ tier: 'enterprise', purpose: '  ', contact: 'a@example.org' })).toMatch(/needs purpose/);
    expect(uncappedGrantRefusal({ tier: 'full', purpose: 'A licensed corpus study', contact: 'a@example.org' })).toBeNull();
  });

  it('does not ask a capped key for either: the free tier, or a paid tier given its own cap', () => {
    expect(uncappedGrantRefusal({ tier: 'explorer' })).toBeNull();
    expect(uncappedGrantRefusal({ tier: 'domain', pagesPerDay: 10000 })).toBeNull();
    // pages_per_day 0 removes the cap, so it is uncapped again.
    expect(uncappedGrantRefusal({ tier: 'domain', pagesPerDay: 0 })).toMatch(/purpose and contact/);
  });
});
