/**
 * Tenant context reaches routes only as headers the proxy stamps (ops #17).
 *
 * A route reads `x-tenant-id` to decide tenant scope and tenant membership
 * roles (withAuth), and `x-site-mode` to pick the site. Before this change the
 * proxy copied the incoming headers and only ADDED its own, so a value the
 * client sent survived on every request where the proxy resolved no tenant.
 *
 * Calls proxy() directly and reads what it forwards: Next passes forwarded
 * request headers as `x-middleware-request-<name>` plus the list in
 * `x-middleware-override-headers`. Negative control run when written: replacing
 * forwardableRequestHeaders(request) with new Headers(request.headers) in the
 * main block turns the apex cases red.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { NextRequest } from 'next/server';

const BHUTAN_ID = 'bhutan-uuid';

function fakeCollection(name: string) {
  return new Proxy({}, {
    get: (_t, prop) => {
      if (prop === 'findOne') {
        return async (q: { slug?: string }) =>
          name === 'tenants' && q.slug === 'bhutan' ? { id: BHUTAN_ID, slug: 'bhutan' } : null;
      }
      return () => ({ catch: () => undefined, then: (r: (v: unknown) => void) => r(undefined) });
    },
  });
}

vi.mock('@/lib/mongodb', () => ({
  getDb: async () => ({ collection: (n: string) => fakeCollection(n) }),
  getReadDb: async () => ({ collection: (n: string) => fakeCollection(n) }),
}));

import { proxy, forwardableRequestHeaders, PROXY_STAMPED_HEADERS } from '@/proxy';

const UA = 'Mozilla/5.0 (Macintosh) AppleWebKit/537.36 Chrome/120 Safari/537.36';
const CLIENT_TENANT_HEADERS = {
  'x-tenant-id': 'client-chosen-id',
  'x-tenant-slug': 'client-chosen-slug',
  'x-tenant-source': 'subdomain',
  'x-tenant-embedded': '1',
  'x-site-mode': 'society',
};

function request(url: string, extra: Record<string, string> = {}) {
  const host = new URL(url).host;
  return new NextRequest(url, { headers: { host, 'user-agent': UA, ...CLIENT_TENANT_HEADERS, ...extra } });
}

/** The value the proxy forwards for a header, or null if it forwards none. */
function forwarded(res: Response, name: string): string | null {
  const list = (res.headers.get('x-middleware-override-headers') || '').split(',');
  if (!list.includes(name)) return null;
  return res.headers.get(`x-middleware-request-${name}`);
}

describe('client-sent tenant headers', () => {
  afterEach(() => {
    delete process.env.EMBED_ALLOWED_ORIGINS;
  });

  it('are not forwarded on an apex page', async () => {
    const res = await proxy(request('https://sourcelibrary.org/about'));
    expect(res.headers.get('x-middleware-override-headers')).toBeTruthy();
    expect(forwarded(res, 'x-tenant-id')).toBeNull();
    expect(forwarded(res, 'x-tenant-slug')).toBeNull();
    expect(forwarded(res, 'x-tenant-source')).toBeNull();
    expect(forwarded(res, 'x-tenant-embedded')).toBeNull();
    // The proxy stamps its own site mode over the client's.
    expect(forwarded(res, 'x-site-mode')).toBe('library');
    // Ordinary headers still pass through.
    expect(forwarded(res, 'user-agent')).toBe(UA);
  });

  it('give way to the tenant the proxy resolves from the host', async () => {
    const res = await proxy(request('https://bhutan.sourcelibrary.org/'));
    expect(res.headers.get('x-middleware-rewrite')).toContain('/embed/bhutan');
    expect(forwarded(res, 'x-tenant-id')).toBe(BHUTAN_ID);
    expect(forwarded(res, 'x-tenant-slug')).toBe('bhutan');
  });

  it('are not forwarded on an internal redirect rewrite', async () => {
    const res = await proxy(request('https://sourcelibrary.org/book/0123456789abcdef01234567/page/5'));
    expect(res.headers.get('x-middleware-rewrite')).toContain('/api/redirect/book-page');
    expect(forwarded(res, 'x-redirect-book')).toBe('0123456789abcdef01234567');
    expect(forwarded(res, 'x-tenant-id')).toBeNull();
    expect(forwarded(res, 'x-tenant-embedded')).toBeNull();
  });

  it('are not forwarded on the partner-embed CORS pass-through', async () => {
    process.env.EMBED_ALLOWED_ORIGINS = 'partner.example.org';
    const res = await proxy(request('https://sourcelibrary.org/api/books/library', { origin: 'https://partner.example.org' }));
    expect(res.headers.get('access-control-allow-origin')).toBe('https://partner.example.org');
    // A bare NextResponse.next() forwards the client's headers untouched and
    // sets no override list, so the list must be present for "null" to mean removed.
    expect(res.headers.get('x-middleware-override-headers')).toBeTruthy();
    expect(forwarded(res, 'x-tenant-id')).toBeNull();
    expect(forwarded(res, 'x-tenant-source')).toBeNull();
  });

  it('keep only x-tenant-slug on /api/*, which the embed-room client sends', async () => {
    const res = await proxy(request('https://sourcelibrary.org/api/search?q=sol'));
    expect(forwarded(res, 'x-tenant-id')).toBeNull();
    expect(forwarded(res, 'x-tenant-embedded')).toBeNull();
    expect(forwarded(res, 'x-tenant-source')).toBeNull();
    expect(forwarded(res, 'x-tenant-slug')).toBe('client-chosen-slug');
  });
});

describe('forwardableRequestHeaders', () => {
  it('drops every proxy-stamped header off /api/*', () => {
    const h = forwardableRequestHeaders(request('https://sourcelibrary.org/collections'));
    for (const name of PROXY_STAMPED_HEADERS) expect(h.get(name), name).toBeNull();
    expect(h.get('user-agent')).toBe(UA);
  });

  it('keeps the slug, and nothing else proxy-stamped, on /api/*', () => {
    const h = forwardableRequestHeaders(request('https://sourcelibrary.org/api/gallery'));
    for (const name of PROXY_STAMPED_HEADERS) {
      expect(h.get(name), name).toBe(name === 'x-tenant-slug' ? 'client-chosen-slug' : null);
    }
  });
});
