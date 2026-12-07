import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';
import { proxy } from '@/proxy';

// #1603: www.sourcelibrary.org 301s to the apex. Under a plain `next start` (a
// reader box) the request URL carries the bind port, and setting only `host`
// kept it: the box answered https://sourcelibrary.org:3101/. The Location must
// be the public origin whatever the request URL was.

function req(url: string, host: string) {
  // `host` must be set explicitly: undici drops it from a Request built from a URL.
  return new NextRequest(new Request(url, { headers: { host, 'user-agent': 'Mozilla/5.0 (sl-test)' } }));
}

describe('www redirect', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('{}')));
  });

  it('on Vercel: https, no port, path and query kept', async () => {
    const res = await proxy(req('https://www.sourcelibrary.org/book/x?y=1', 'www.sourcelibrary.org'));
    expect(res?.status).toBe(301);
    expect(res!.headers.get('location')).toBe('https://sourcelibrary.org/book/x?y=1');
  });

  it('on a box (next start on a bind port, plain http behind Caddy): the same Location', async () => {
    const res = await proxy(req('http://localhost:3101/book/x?y=1', 'www.sourcelibrary.org'));
    expect(res?.status).toBe(301);
    expect(res!.headers.get('location')).toBe('https://sourcelibrary.org/book/x?y=1');
  });
});
