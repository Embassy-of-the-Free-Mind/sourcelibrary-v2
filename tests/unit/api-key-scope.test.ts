import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { apiKeyIdentity, keyOutOfScope, keyScopeRefusalBody } from '@/lib/api-limits';
import type { ApiKeyDoc } from '@/lib/dataset/types';

/**
 * A key limited to some collections (#828). The grant is "the books in these
 * collections", so a scoped key must be refused on every other book at every
 * door that charges text pages, and must fail closed when the book's
 * collections are unknown.
 */
const doc = (collections?: string[]): ApiKeyDoc => ({
  _id: 'abc', key_hash: 'h', key_prefix: 'p', user_id: 'u', name: 'n', tier: 'domain',
  permissions: { languages: '*', clusters: '*', ...(collections ? { collections } : {}) },
  rate_limit: { requests_per_minute: 120, pages_per_day: 10000 },
  status: 'active', created_at: new Date(), last_used_at: null, expires_at: null,
});

describe('keyOutOfScope', () => {
  const scoped = apiKeyIdentity(doc(['theravada', 'zen-chan']));

  it('lets a scoped key read a book in one of its collections', () => {
    expect(keyOutOfScope(scoped, { collections: ['buddhism', 'zen-chan'] })).toBe(false);
  });

  it('refuses a scoped key on a book in none of them', () => {
    expect(keyOutOfScope(scoped, { collections: ['western-alchemy'] })).toBe(true);
  });

  it('fails closed when the book carries no collections (missing field, wrong type, no book)', () => {
    expect(keyOutOfScope(scoped, {})).toBe(true);
    expect(keyOutOfScope(scoped, { collections: 'zen-chan' })).toBe(true);
    expect(keyOutOfScope(scoped, null)).toBe(true);
  });

  it('an empty scope covers nothing', () => {
    expect(keyOutOfScope(apiKeyIdentity(doc([])), { collections: ['zen-chan'] })).toBe(true);
  });

  it('a key with no scope covers every book', () => {
    const open = apiKeyIdentity(doc());
    expect(open.apiKeyCollections).toBeUndefined();
    expect(keyOutOfScope(open, { collections: ['western-alchemy'] })).toBe(false);
    expect(keyOutOfScope(open, {})).toBe(false);
  });

  it('never applies to a caller who is not a key', () => {
    expect(keyOutOfScope({ kind: 'anon' }, {})).toBe(false);
    expect(keyOutOfScope({ kind: 'session', apiKeyCollections: ['x'] }, {})).toBe(false);
  });

  it('the refusal names the collections and where to read the book', () => {
    const body = keyScopeRefusalBody(scoped, 'https://sourcelibrary.org/book/some-book');
    expect(body.error).toBe('out_of_scope');
    expect(body.message).toContain('theravada, zen-chan');
    expect(body.read_on_site).toBe('https://sourcelibrary.org/book/some-book');
  });
});

/**
 * Coverage invariant: scope is checked wherever text pages are charged. A new
 * door that charges the page budget and forgets the scope would serve a scoped
 * key every book. Leaving the check out is the failure, so this reads source.
 */
describe('every door that charges text pages checks the key scope', () => {
  // Doors that enforce scope somewhere other than a keyOutOfScope call in the same file.
  const ELSEWHERE: Record<string, string> = {
    'src/lib/api-budget.ts': 'defines checkPageBudget',
    'src/lib/read-budget.ts': 'the scope is checked by its one caller, src/app/book/[id]/read/page.tsx',
    'src/app/api/dataset/v1/pages/route.ts': 'filters its book list by keyCollections(apiKey)',
  };

  const files: string[] = [];
  const walk = (dir: string) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, e.name);
      if (e.isDirectory()) walk(full);
      else if (/\.(ts|tsx)$/.test(e.name)) files.push(full);
    }
  };
  walk(join(process.cwd(), 'src'));
  const rel = (f: string) => relative(process.cwd(), f).split('\\').join('/');

  it('each file that calls checkPageBudget also calls keyOutOfScope, or is listed with its reason', () => {
    const charging = files.filter((f) => /checkPageBudget\(/.test(readFileSync(f, 'utf8'))).map(rel);
    expect(charging.length).toBeGreaterThan(2); // positive control: the search finds the doors
    const unchecked = charging.filter((f) => !(f in ELSEWHERE) && !/keyOutOfScope\(/.test(readFileSync(join(process.cwd(), f), 'utf8')));
    expect(unchecked).toEqual([]);
  });

  it('the doors listed as checking elsewhere really do', () => {
    expect(readFileSync(join(process.cwd(), 'src/app/book/[id]/read/page.tsx'), 'utf8')).toMatch(/keyOutOfScope\(meter\.identity/);
    for (const f of ['src/app/api/dataset/v1/pages/route.ts', 'src/app/api/dataset/v1/books/route.ts']) {
      const src = readFileSync(join(process.cwd(), f), 'utf8');
      expect(src).toMatch(/const scope = keyCollections\(apiKey\);\s*if \(scope\) \w+\.collections = \{ \$in: scope \};/);
      // The scope is read through keyCollections, which fails closed; never off the doc.
      expect(src).not.toMatch(/permissions\.collections/);
    }
  });
});

describe('keyCollections: reading the scope off a key doc', () => {
  it('no scope when the field is absent or null', async () => {
    const { keyCollections } = await import('@/lib/api-limits');
    expect(keyCollections({ permissions: {} })).toBeUndefined();
    expect(keyCollections({ permissions: { collections: null } })).toBeUndefined();
    expect(keyCollections({})).toBeUndefined();
  });

  it('a scope that is not a list covers nothing, never everything', async () => {
    const { keyCollections, keyOutOfScope, apiKeyIdentity } = await import('@/lib/api-limits');
    for (const typed of ['stoicism', 7, true, { stoicism: 1 }]) {
      expect(keyCollections({ permissions: { collections: typed } }), JSON.stringify(typed)).toEqual([]);
    }
    const identity = apiKeyIdentity({
      _id: 'abc', key_hash: 'h', key_prefix: 'p', user_id: 'u', name: 'n', tier: 'domain',
      permissions: { languages: '*', clusters: '*', collections: 'stoicism' as unknown as string[] },
      rate_limit: { requests_per_minute: 120, pages_per_day: 0 },
      status: 'active', created_at: new Date(), last_used_at: null, expires_at: null,
    });
    expect(keyOutOfScope(identity, { collections: ['stoicism'] })).toBe(true);
  });
});
