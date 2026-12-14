/**
 * The editor loads the stored page text from the SAME address it saves to (#1470).
 *
 * The server hands the stored form (`?full=true`) only to a caller the save would accept, and it decides that
 * from the tenant the request URL resolves to. The load used to be a bare fetch of `/api/pages/<id>`, while the
 * save went through `pagesApi.update` to `/api/<room>/pages/<id>`: in `/embed/<room>/...` the two resolved to
 * different tenants, so a room editor whose save would succeed was refused the text to edit.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { apiClient } from '@/lib/api-client/client';
import { pages as pagesApi } from '@/lib/api-client/pages';

type Seen = { method?: string; url?: string; params?: Record<string, unknown> };

function capture(): Seen[] {
  const seen: Seen[] = [];
  apiClient.defaults.adapter = async (config) => {
    seen.push({ method: config.method, url: config.url, params: config.params });
    return { data: {}, status: 200, statusText: 'OK', headers: {}, config };
  };
  return seen;
}

function at(pathname: string) {
  vi.stubGlobal('window', { location: { pathname } });
  vi.stubGlobal('localStorage', { getItem: () => null });
}

afterEach(() => vi.unstubAllGlobals());

describe('pagesApi.getStored goes where pagesApi.update goes', () => {
  it.each([
    ['/book/some-book/page/p2', '/api/pages/p2'],
    ['/bph/book/some-book/page/p2', '/api/bph/pages/p2'],
    ['/embed/bph/book/some-book/page/p2', '/api/bph/pages/p2'],
    ['/es/bph/book/some-book/page/p2', '/api/bph/pages/p2'],
  ])('on %s both use %s', async (pathname, expected) => {
    at(pathname);
    const seen = capture();
    await pagesApi.getStored('p2');
    await pagesApi.update('p2', { translation: { data: 'x', language: 'English' } } as Parameters<typeof pagesApi.update>[1]);
    const [load, save] = seen;
    expect(load.method).toBe('get');
    expect(save.method).toBe('patch');
    expect(load.url).toBe(expected);
    expect(save.url).toBe(expected);
    expect(load.params).toMatchObject({ full: 'true' });
  });
});
