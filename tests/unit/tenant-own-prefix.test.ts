/**
 * A partner's own path prefix on the partner's own host (#102).
 *
 * `/bph/collections/magic` is the path-based form of the BPH room and is served
 * on the main site. On bph.sourcelibrary.org nothing stripped the prefix, so
 * the same path 404'd, and the collection pages wrote such links themselves:
 * 84 rows in 90 days of not_found_reports, the last from inside the BPH room.
 *
 * Exercised through `proxy()` itself: the point is the response a reader gets.
 * What must hold beside the rescue: the redirect never leaves the host
 * (tenant-lockdown.md, invariant 1), and nothing changes on the main site.
 */
import { describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

// Paths the rule leaves alone go on to tenant resolution, which reads Mongo.
// Every collection answers "no such document"; other methods (the proxy's
// fire-and-forget counters) are no-ops.
function fakeCollection() {
  return new Proxy({}, {
    get: (_t, prop) => prop === 'findOne'
      ? async () => null
      : () => ({ catch: () => undefined, then: (r: (v: unknown) => void) => r(undefined) }),
  });
}
vi.mock('@/lib/mongodb', () => ({
  getDb: async () => ({ collection: () => fakeCollection() }),
  getReadDb: async () => ({ collection: () => fakeCollection() }),
}));

import { proxy } from '@/proxy';
import { tenantPathPrefix } from '@/lib/tenant-context';

// A browser-shaped request: `host` set explicitly (the proxy routes on it), and
// a user agent, or the bot gate answers before the rule under test.
const req = (url: string) =>
  new NextRequest(url, {
    headers: {
      host: new URL(url).host,
      'user-agent': 'Mozilla/5.0 (Macintosh) AppleWebKit/537.36 Chrome/120 Safari/537.36',
      'accept-language': 'en',
      'sec-fetch-mode': 'navigate',
    },
  });

describe('proxy() strips a host\'s own tenant prefix', () => {
  it.each([
    ['https://bph.sourcelibrary.org/bph/collections/ritual-ceremonial-magic', 'https://bph.sourcelibrary.org/collections/ritual-ceremonial-magic'],
    ['https://bph.sourcelibrary.org/bph/gallery/collections/collection-music-of-the-spheres', 'https://bph.sourcelibrary.org/gallery/collections/collection-music-of-the-spheres'],
    ['https://bph.sourcelibrary.org/bph/search?collection=magic', 'https://bph.sourcelibrary.org/search?collection=magic'],
    ['https://bph.sourcelibrary.org/bph/book/atalanta-fleeing-maier', 'https://bph.sourcelibrary.org/book/atalanta-fleeing-maier'],
    ['https://bph.sourcelibrary.org/bph', 'https://bph.sourcelibrary.org/'],
    ['https://bhutan.sourcelibrary.org/bhutan/gallery?collection=x', 'https://bhutan.sourcelibrary.org/gallery?collection=x'],
  ])('%s -> %s', async (from, to) => {
    const res = await proxy(req(from));
    expect(res?.status).toBe(308);
    expect(res?.headers.get('location')).toBe(to);
  });

  it('never redirects off the partner host', async () => {
    const res = await proxy(req('https://bph.sourcelibrary.org/bph/collections/magic'));
    expect(new URL(res!.headers.get('location')!).host).toBe('bph.sourcelibrary.org');
  });

  it('leaves another partner\'s prefix and look-alike segments alone', async () => {
    for (const url of [
      'https://bph.sourcelibrary.org/bhutan/collections/x',
      'https://bph.sourcelibrary.org/bphx/collections/x',
      'https://bph.sourcelibrary.org/bph-rare-books',
    ]) {
      const res = await proxy(req(url));
      expect(res?.status, url).not.toBe(308);
    }
  });

  it('does not touch the path-based room on the main site', async () => {
    const res = await proxy(req('https://sourcelibrary.org/bph/collections/magic'));
    expect(res?.status).not.toBe(308);
  });
});

describe('tenantPathPrefix', () => {
  it('is empty on the partner\'s own host, where the host is the room', () => {
    expect(tenantPathPrefix('bph', 'subdomain')).toBe('');
  });

  it('keeps the prefix where the room is served by path', () => {
    expect(tenantPathPrefix('bph', 'path')).toBe('/bph');
    expect(tenantPathPrefix('bph', 'embed-path')).toBe('/bph');
  });

  it('is empty with no tenant', () => {
    expect(tenantPathPrefix(null, null)).toBe('');
    expect(tenantPathPrefix(undefined, 'subdomain')).toBe('');
  });
});
