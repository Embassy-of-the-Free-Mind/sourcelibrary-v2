import { describe, it, expect, vi, afterEach } from 'vitest';
import fs from 'node:fs';
import http from 'node:http';
import { execFileSync } from 'node:child_process';
import { masterFenceHeaders, masterFenceRedirect, withMasterFence, MASTER_KEY_HEADER } from '@/lib/master-fence';

/**
 * #1637 / #1464 PR 4: once the image host's master prefixes are fenced, Vercel functions read a master only by
 * sending the key. The key must reach our image host and nowhere else.
 */
const env = { MASTER_FENCE_KEY: 'k-secret' };

describe('masterFenceHeaders', () => {
  it('sends the key to images.sourcelibrary.org over https', () => {
    expect(masterFenceHeaders('https://images.sourcelibrary.org/archived/b1/4.jpg', env)).toEqual({ [MASTER_KEY_HEADER]: 'k-secret' });
  });

  it('never sends it anywhere else, nor over http, nor to a lookalike host', () => {
    for (const url of [
      'https://archive.org/download/x/page.jpg',
      'http://images.sourcelibrary.org/archived/b1/4.jpg',
      'https://images.sourcelibrary.org.evil.example/archived/b1/4.jpg',
      'https://sourcelibrary.org/api/image?url=https://images.sourcelibrary.org/archived/b1/4.jpg',
      'not a url',
    ]) expect(masterFenceHeaders(url, env)).toEqual({});
  });

  it('without MASTER_FENCE_KEY sends nothing (the fence defaults off; nothing changes)', () => {
    expect(masterFenceHeaders('https://images.sourcelibrary.org/archived/b1/4.jpg', {})).toEqual({});
  });

  it('uses the header name the Worker reads, whenever the Worker has a fence', () => {
    const worker = fs.readFileSync('workers/archived-fallback/src/index.ts', 'utf8');
    const m = worker.match(/MASTER_KEY_HEADER = '([^']+)'/);
    if (m) expect(m[1]).toBe(MASTER_KEY_HEADER);
    else expect(worker).not.toMatch(/FENCE_KEY/); // no fence in the Worker yet: nothing to agree with
  });
});

describe('redirects never carry the key (#1664 finding 11)', () => {
  const master = 'https://images.sourcelibrary.org/archived/b1/4.jpg';

  it('premise: Node\'s fetch carries a custom header across a cross-origin redirect, and "manual" stops it', async () => {
    // The defect is real only if undici keeps x-sl-master-key on a redirect to another origin. Measure it.
    const seen: (string | undefined)[] = [];
    const target = http.createServer((req, res) => { seen.push(req.headers[MASTER_KEY_HEADER] as string | undefined); res.end('x'); });
    await new Promise<void>((r) => target.listen(0, '127.0.0.1', r));
    const tport = (target.address() as { port: number }).port;
    const source = http.createServer((_, res) => { res.writeHead(302, { location: `http://localhost:${tport}/elsewhere` }); res.end(); });
    await new Promise<void>((r) => source.listen(0, '127.0.0.1', r));
    const sport = (source.address() as { port: number }).port;
    try {
      await fetch(`http://127.0.0.1:${sport}/m`, { headers: { [MASTER_KEY_HEADER]: 'k-secret' } });
      expect(seen).toEqual(['k-secret']); // 127.0.0.1 → localhost is cross-origin, and the key went along
      const manual = await fetch(`http://127.0.0.1:${sport}/m`, { headers: { [MASTER_KEY_HEADER]: 'k-secret' }, redirect: 'manual' });
      expect(manual.status).toBe(302);
      expect(seen).toHaveLength(1); // not followed
    } finally {
      source.close();
      target.close();
    }
  });

  it('with the key attached a redirect is not followed; "error" stays "error"', () => {
    expect(masterFenceRedirect(master, 'follow', env)).toBe('manual');
    expect(masterFenceRedirect(master, undefined, env)).toBe('manual');
    expect(masterFenceRedirect(master, 'error', env)).toBe('error');
  });

  it('without the key, or for any other host, the caller\'s choice stands (nothing changes while the fence is off)', () => {
    expect(masterFenceRedirect(master, 'follow', {})).toBe('follow');
    expect(masterFenceRedirect('https://archive.org/download/x/1.jpg', 'follow', env)).toBe('follow');
    expect(masterFenceRedirect('http://images.sourcelibrary.org/archived/b1/4.jpg', 'follow', env)).toBe('follow');
  });

  it('withMasterFence adds the key and manual redirects to our host only, and keeps the caller\'s init', () => {
    const signal = AbortSignal.timeout(1000);
    const init = withMasterFence(master, { method: 'HEAD', signal, headers: { accept: 'image/*' } }, env);
    const h = new Headers(init.headers);
    expect(h.get(MASTER_KEY_HEADER)).toBe('k-secret');
    expect(h.get('accept')).toBe('image/*');
    expect(init.method).toBe('HEAD');
    expect(init.signal).toBe(signal);
    expect(init.redirect).toBe('manual');
    const other = { method: 'GET' };
    expect(withMasterFence('https://archive.org/x.jpg', other, env)).toBe(other);
    expect(withMasterFence(master, other, {})).toBe(other);
  });
});

describe('the Vercel fetchers of master URLs send the key, and do not follow redirects with it (#1664 findings 10, 11)', () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.resetModules(); });

  /** Stub global fetch, call `run`, and return what each fetch was given. */
  async function capture(run: () => Promise<unknown>) {
    const calls: { url: string; init: RequestInit }[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit = {}) => {
      calls.push({ url: String(url), init });
      return new Response(new Uint8Array([0xff, 0xd8, 0xff]), { status: 200, headers: { 'content-type': 'image/jpeg' } });
    }));
    await run().catch(() => {});
    return calls;
  }

  it('every image helper in api-client/images.ts sends the key to our host and refuses redirects there, and not elsewhere', async () => {
    vi.stubEnv('MASTER_FENCE_KEY', 'k-secret');
    const { images } = await import('@/lib/api-client/images');
    const master = 'https://images.sourcelibrary.org/archived/b1/4.jpg';
    const helpers: [string, (u: string) => Promise<unknown>][] = [
      ['fetchBuffer', (u) => images.fetchBuffer(u)],
      ['fetchBase64', (u) => images.fetchBase64(u)],
      ['fetchBufferWithMimeType', (u) => images.fetchBufferWithMimeType(u)],
      ['testAccessibility', (u) => images.testAccessibility(u)],
    ];
    for (const [name, call] of helpers) {
      const [ours] = await capture(() => call(master));
      expect(ours, name).toBeDefined();
      expect(new Headers(ours.init.headers).get(MASTER_KEY_HEADER), name).toBe('k-secret');
      expect(ours.init.redirect, name).toBe('manual');
      const [theirs] = await capture(() => call('https://archive.org/download/x/1.jpg'));
      expect(new Headers(theirs.init.headers).get(MASTER_KEY_HEADER), name).toBeNull();
      expect(theirs.init.redirect ?? 'follow', name).toBe('follow');
    }
  });

  it('fetchOwnImage (OG images) sends the key and keeps refusing redirects', async () => {
    vi.stubEnv('MASTER_FENCE_KEY', 'k-secret');
    const { fetchOwnImage } = await import('@/lib/og-own-image');
    const [call] = await capture(() => fetchOwnImage('https://images.sourcelibrary.org/archived/b1/4.jpg', 1000));
    expect(new Headers(call.init.headers).get(MASTER_KEY_HEADER)).toBe('k-secret');
    expect(call.init.redirect).toBe('error');
  });

  // Finding 10: the guard used to read three files, and three fetchers of masters were outside them. Sweep instead:
  // every server-side fetch() whose URL is a variable must pass the fence (withMasterFence / masterFenceHeaders), or
  // be named here with the reason its URL can never be a master on images.sourcelibrary.org.
  const NOT_A_MASTER: Record<string, string> = {
    'src/lib/verify-first-translation.ts::url': 'outside catalogues (first-translation search)',
    'src/lib/ustc-matcher.ts::urlStr': 'USTC and outside catalogues',
    'src/lib/ustc-matcher.ts::edUrl': 'USTC',
    'src/lib/ustc-matcher.ts::enrichUrl': 'USTC',
    'src/lib/ustc-matcher.ts::url': 'USTC',
    'src/lib/turnstile.ts::SITEVERIFY_URL': 'Cloudflare Turnstile',
    'src/lib/ntfy.ts::url': 'the ntfy alarm or quiet topic (#1431)',
    'src/lib/track-event.ts::url': 'our analytics endpoint',
    'src/lib/search/repeat-capture-hits.ts::unread': 'a local function named fetch, not the global',
    'src/lib/search/repeat-capture-hits.ts::missing': 'a local function named fetch, not the global',
    'src/lib/search/question-search.ts::JEV_URL': 'an outside search service',
    'src/lib/outbound-fetch.ts::input': 'someone else\'s server by contract (its doc comment)',
    'src/lib/mcp-inprocess.ts::url': 'our /api',
    'src/lib/indexnow.ts::INDEXNOW_ENDPOINT': 'IndexNow',
    'src/lib/gemini-batch.ts::uploadUrl': 'Gemini upload',
    'src/lib/collection-hero-collage.ts::url': 'HEAD of a collection-hero/ composite, not a master prefix',
    'src/lib/catalog/ask-client.ts::url': 'catalogue API',
    'src/lib/author-authority.ts::url': 'authority files (VIAF, Wikidata)',
    'src/lib/api-client/client.ts::url': 'our /api',
    'src/app/platform/(protected)/admin/gallery-dedup-review/page.tsx::url': 'HEAD of gallery/ crops, not a master prefix',
    'src/app/api/[tenant]/pages/[id]/ask/route.ts::searchUrl': 'our /api',
    'src/app/api/[tenant]/pages/[id]/ask/route.ts::quoteUrl': 'our /api',
    'src/app/api/pages/[id]/ask/route.ts::searchUrl': 'our /api',
    'src/app/api/pages/[id]/ask/route.ts::quoteUrl': 'our /api',
    'src/app/api/mcp/route.ts::url': 'our /api',
    'src/app/api/mcp/route.ts::uri': 'a fixed list of MCP resources',
    'src/app/api/mcp/route.ts::fixedReq': 'the MCP handler, not the network',
    'src/app/api/health/auth/route.ts::tokenEndpoint': 'an OAuth token endpoint',
    'src/app/api/gallery/image/[id]/hires/route.ts::existingUrl': 'HEAD of gallery/…-hires-marked.jpg (hiresStorageKey), not a master prefix',
    'src/app/api/cron/sync-catalog-sl-book-ids/route.ts::url': 'Supabase',
    'src/app/api/cron/sync-bph-sl-book-ids/route.ts::url': 'Supabase',
    'src/app/api/books/audit-splits/route.ts::checkUrl': 'our /api',
  };

  const hits = execFileSync('git', ['grep', '-nE', '\\bfetch\\(\\s*[A-Za-z_][A-Za-z0-9_.]*\\s*[,)]', '--', 'src/**/*.ts', 'src/**/*.tsx',
    ':!**/*.test.ts', ':!**/*.test.tsx'], { encoding: 'utf8' }).trim().split('\n')
    .map((line) => { const [file, n] = line.split(':'); return { file, n: Number(n) }; })
    // A browser component cannot hold the key (its readers go through /api/image, #1464 PR 2). The directive may
    // follow a doc comment, so look for it as a line of its own near the top.
    .filter(({ file }) => !/^['"]use client['"];?\s*$/m.test(fs.readFileSync(file, 'utf8').slice(0, 4000)));

  it('the sweep finds the fetchers it should (positive control)', () => {
    const files = new Set(hits.map((h) => h.file));
    for (const f of ['src/lib/og-own-image.ts', 'src/app/api/process/route.ts', 'src/lib/api-client/images.ts']) {
      expect(files.has(f), f).toBe(true);
    }
  });

  it('every server-side fetch of a variable URL passes the fence or says why it cannot be a master', () => {
    const unexplained: string[] = [];
    const used = new Set<string>();
    for (const { file, n } of hits) {
      const text = fs.readFileSync(file, 'utf8').split('\n').slice(n - 1).join('\n');
      const m = text.match(/\bfetch\(\s*([A-Za-z_][A-Za-z0-9_.]*)/)!;
      const call = text.slice(m.index!, m.index! + 400); // the call and its init
      const id = `${file}::${m[1]}`;
      if (/masterFence|withMasterFence/.test(call)) continue;
      if (NOT_A_MASTER[id]) { used.add(id); continue; }
      unexplained.push(`${file}:${n} fetch(${m[1]}, …)`);
    }
    expect(unexplained, 'add withMasterFence(url, init), or a NOT_A_MASTER line with the reason').toEqual([]);
    // An exemption whose call site is gone is stale; drop it so it cannot excuse a new fetcher of the same name.
    expect(Object.keys(NOT_A_MASTER).filter((k) => !used.has(k))).toEqual([]);
  });
});
