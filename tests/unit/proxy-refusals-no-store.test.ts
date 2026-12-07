import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { NextRequest } from 'next/server';
import { proxy } from '@/proxy';

// #1112: next.config.ts sets `CDN-Cache-Control: public, max-age=86400` by path,
// for every status, and Cloudflare reads it before `Cache-Control`. A refusal the
// proxy wrote for one client (a blocked network, a forged browser) was stored at
// the edge and served to the next readers of that address: 178 cached 403s over
// 80 addresses in three days. Every 403 and 429 the proxy writes must carry
// Cloudflare-CDN-Cache-Control (Cloudflare reads it first) and CDN-Cache-Control,
// both `no-store`. Each case below drives the real proxy() into one refusal.

const CHROME =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/149.0.0.0 Safari/537.36';
const PREVIEW = 'https://sourcelibrary-v2-git-worktree-reader-1df8dc-dereklomas-projects.vercel.app';

// `host` must be set explicitly: undici drops it from a Request built from a URL.
function req(url: string, headers: Record<string, string> = {}, method = 'GET') {
  return new NextRequest(
    new Request(url, {
      method,
      headers: { host: new URL(url).host, ...headers },
      body: method === 'POST' ? '{}' : undefined,
    }),
  );
}

function expectNoStore(res: Response | undefined, status: number) {
  expect(res?.status).toBe(status);
  expect(res!.headers.get('cloudflare-cdn-cache-control')).toBe('no-store');
  expect(res!.headers.get('cdn-cache-control')).toBe('no-store');
  expect(res!.headers.get('cache-control')).toBe('no-store');
}

describe('every refusal the proxy writes tells the edge not to store it', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('{}')));
  });

  it('blocked network (403) on a book page', async () => {
    const res = await proxy(req('https://sourcelibrary.org/book/some-slug', { 'x-forwarded-for': '43.173.181.5' }));
    expectNoStore(res, 403);
    expect(await res!.text()).toContain('licensing');
  });

  it('forged desktop Chrome with no client hints (403) on a book page', async () => {
    const res = await proxy(req('https://sourcelibrary.org/book/some-slug', { 'user-agent': CHROME }));
    expectNoStore(res, 403);
    expect(res!.headers.get('content-type')).toContain('text/html');
  });

  it('Embassy surface refusal of a plain HTTP library (403)', async () => {
    const res = await proxy(req('https://bph.sourcelibrary.org/collections', { 'user-agent': 'curl/8.4.0' }));
    expectNoStore(res, 403);
  });

  it('preview gate for an anonymous caller (403)', async () => {
    const res = await proxy(req(`${PREVIEW}/book/some-slug`, {
      'user-agent': 'Mozilla/5.0 (X11; Linux x86_64; rv:128.0) Gecko/20100101 Firefox/128.0',
    }));
    expectNoStore(res, 403);
  });

  it('crawler blocked by robots.txt (403)', async () => {
    const res = await proxy(req('https://sourcelibrary.org/collections/hermetica', { 'user-agent': 'CCBot/2.0' }));
    expectNoStore(res, 403);
  });

  it('API crawler limit (429)', async () => {
    let res: Response | undefined;
    for (let i = 0; i < 11; i++) {
      res = await proxy(req('https://sourcelibrary.org/api/search', { 'user-agent': 'curl/8.4.0', 'x-forwarded-for': '203.0.113.40' }));
    }
    expectNoStore(res, 429);
    expect(res!.headers.get('retry-after')).toBe('60');
  });

  it('MCP limit (429), still JSON-RPC', async () => {
    let res: Response | undefined;
    for (let i = 0; i < 125 && res?.status !== 429; i++) {
      res = await proxy(req('https://sourcelibrary.org/api/mcp', {
        'user-agent': 'claude-code/2.1.318 (sdk-cli)', 'content-type': 'application/json', 'x-forwarded-for': '203.0.113.41',
      }, 'POST'));
    }
    expectNoStore(res, 429);
    expect(res!.headers.get('content-type')).toContain('application/json');
    expect(JSON.parse(await res!.text()).error.message).toMatch(/try again/i);
  });

  it('control: an ordinary reader passes and gets none of the refusal headers', async () => {
    const res = await proxy(req('https://sourcelibrary.org/collections/hermetica', {
      'user-agent': 'Mozilla/5.0 (X11; Linux x86_64; rv:128.0) Gecko/20100101 Firefox/128.0',
      'accept-language': 'en', 'sec-fetch-mode': 'navigate',
    }));
    expect(res?.status ?? 200).toBe(200);
    expect(res?.headers.get('cloudflare-cdn-cache-control') ?? null).toBeNull();
  });
});

// An absence check, where deletion IS the failure: a 403 or 429 built by hand in
// the proxy, outside refusal(), would skip the headers above. Comments are
// stripped first so an explanatory comment cannot satisfy or trip it.
describe('no refusal is built outside refusal()', () => {
  it('src/proxy.ts has no hand-written 403 or 429 status', () => {
    const src = readFileSync(join(process.cwd(), 'src/proxy.ts'), 'utf8')
      .split('\n')
      .map((line, i) => ({ line: line.trim(), n: i + 1 }))
      // Comment lines only (// and JSDoc). A block-comment regex would eat code
      // from a '/*' inside a string such as a path glob.
      .filter(({ line }) => !/^(?:\/\/|\/\*|\*)/.test(line));
    const handWritten = src
      .filter(({ line }) => /status:\s*(?:403|429)\s*[,}]/.test(line))
      .map(({ n, line }) => `${n}: ${line}`);
    expect(handWritten).toEqual([]);
  });
});
