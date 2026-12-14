/**
 * Crawlers get a book's front page and its highlight pages, not its other single
 * pages (#1109, #1158). Googlebot and bingbot are among them since 2026-12-03:
 * SEARCH_ENGINES_KEPT_ON_PAGES is empty (Derek's word, #1681 decision 1). Both states
 * of that constant are pinned here: the shipped, empty one through the real proxy and
 * robots.txt, and the one that names them (the state since #1116, and the way back)
 * through the functions' `kept` parameter.
 *
 * Calls proxy() directly, for each class of crawler on each kind of single-page
 * address, and for each client that stays open. The robots.txt half is pinned at
 * the bottom: the two layers must say the same thing
 * (.claude/docs/invariants/crawler-access-gate.md).
 *
 * Negative control run when written: removing the `if (!tenant) { ... }` block
 * from src/proxy.ts turns every "closed" case red (the request falls through to
 * the book redirects or to NextResponse.next()).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';
import { TENANT_SUBDOMAINS } from '@/lib/tenant-subdomains';

function fakeCollection() {
  return new Proxy({}, {
    get: () => async () => null,
  });
}

vi.mock('@/lib/mongodb', () => ({
  getDb: async () => ({ collection: () => fakeCollection() }),
  getReadDb: async () => ({ collection: () => fakeCollection() }),
}));

// A real key or session is looked up in the key store; here one value stands for it.
vi.mock('@/lib/preview-credential', () => ({
  hasVerifiedCredential: async (req: NextRequest) => req.headers.get('authorization') === 'Bearer sl_data_valid',
}));

import { proxy } from '@/proxy';
import { GET as robots } from '@/app/robots.txt/route';
import { GET as partnerRobots } from '@/app/robots-partner.txt/route';
import nextConfig from '../../next.config';
import { closesSinglePagesTo, isHighlightPageAddress, RESERVED_CRAWLERS, SEARCH_ENGINES_KEPT_ON_PAGES, singlePageFrontPage } from '@/lib/single-page-crawlers';
import { robotsTxtBody } from '@/lib/robots-txt';
import { highlightPageEntries, isHighlightPage } from '@/lib/highlight-pages';

const CHROME = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const OTHER_IP = '198.51.100.7';

const GOOGLEBOT = 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)';
const BINGBOT = 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; bingbot/2.0; +http://www.bing.com/bingbot.htm) Chrome/131.0 Safari/537.36';

const CRAWLERS: Record<string, string> = {
  Googlebot: GOOGLEBOT,
  'Googlebot smartphone': 'Mozilla/5.0 (Linux; Android 6.0.1; Nexus 5X Build/MMB29P) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)',
  bingbot: BINGBOT,
  PerplexityBot: 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; PerplexityBot/1.0; +https://perplexity.ai/perplexitybot)',
  Applebot: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Safari/605.1.15 (Applebot/0.1; +http://www.apple.com/go/applebot)',
  'Claude-SearchBot': 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; Claude-SearchBot/1.0; +Claude-SearchBot@anthropic.com)',
  'OAI-SearchBot': 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko); compatible; OAI-SearchBot/1.3; +https://openai.com/searchbot',
  GPTBot: 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko); compatible; GPTBot/1.2; +https://openai.com/gptbot',
  ClaudeBot: 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; ClaudeBot/1.0; +claudebot@anthropic.com)',
  YandexBot: 'Mozilla/5.0 (compatible; YandexBot/3.0; +http://yandex.com/bots)',
  'an unlisted crawler': 'Mozilla/5.0 (compatible; SomeNewBot/2.1; +https://example.com/bot)',
  'a spider': 'Sogou web spider/4.0(+http://www.sogou.com/docs/help/webmasters.htm#07)',
  // A name the operator's address list does not back is not that assistant.
  'Claude-User from an address not on the list': 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; Claude-User/1.0; +Claude-User@anthropic.com)',
};

const SINGLE_PAGES: Array<[string, string]> = [
  ['/book/de-alchimia/page/6a58f512a1b2c3d4e5f60718', '/book/de-alchimia'],
  ['/book/de-alchimia/page/met-12', '/book/de-alchimia'],
  ['/book/de-alchimia/page/5', '/book/de-alchimia'],
  ['/book/de-alchimia/page-number/12', '/book/de-alchimia'],
  ['/book/de-alchimia/read', '/book/de-alchimia'],
  ['/book/de-alchimia?page=4', '/book/de-alchimia'],
  ['/book/6a58f512a1b2c3d4e5f60718/page/6a58f512a1b2c3d4e5f60719', '/book/6a58f512a1b2c3d4e5f60718'],
  ['/es/book/de-alchimia/page/6a58f512a1b2c3d4e5f60718', '/es/book/de-alchimia'],
  ['/la/book/de-alchimia/page-number/3', '/la/book/de-alchimia'],
  ['/nl/book/de-alchimia/page/6a58f512a1b2c3d4e5f60718', '/nl/book/de-alchimia'],
  ['/zh/book/de-alchimia/page/6a58f512a1b2c3d4e5f60718', '/zh/book/de-alchimia'],
];

// Google's and Bing's crawlers: like every other search crawler while
// SEARCH_ENGINES_KEPT_ON_PAGES is empty, kept on every single page when it names them.
const KEPT = ['Googlebot', 'Googlebot smartphone', 'bingbot'];
// The list as it was before 2026-12-03, and what reopening every single page would put back.
const NAMED: readonly string[] = ['googlebot', 'bingbot'];
// The search crawlers #1158 opens highlight pages to, and the training crawlers it does not.
const SEARCH = ['PerplexityBot', 'Applebot', 'Claude-SearchBot', 'OAI-SearchBot', 'YandexBot', 'an unlisted crawler', 'a spider'];
const TRAINING = ['GPTBot', 'ClaudeBot'];

// A real highlight page from the committed list, and its book.
const [HL_ID, HL_SLUG] = highlightPageEntries()[0];
const HL_PAGE = `/book/${HL_SLUG}/page/${HL_ID}`;
const HL_FRONT = `/book/${HL_SLUG}`;

function get(url: string, ua: string, ip = OTHER_IP, extra: Record<string, string> = {}) {
  const host = new URL(url).host;
  // Client hints as Chrome sends them, so the forged-Chrome gate (a separate layer) stays out of the way.
  const hints = { 'sec-ch-ua': '"Chromium";v="131", "Google Chrome";v="131"', 'sec-ch-ua-platform': '"Windows"' };
  return new NextRequest(url, { headers: { host, 'user-agent': ua, 'cf-connecting-ip': ip, ...hints, ...extra } });
}

function closedTo(res: Response, frontPage: string) {
  expect(res.status).toBe(301);
  expect(res.headers.get('location')).toBe(`https://sourcelibrary.org${frontPage}`);
  // A reader asking for the same address gets the page: nothing may store this answer.
  expect(res.headers.get('cache-control')).toContain('no-store');
  expect(res.headers.get('cloudflare-cdn-cache-control')).toBe('no-store');
  expect(res.headers.get('cdn-cache-control')).toBe('no-store');
}

/** Not our answer: whatever the proxy would have done without the gate. */
function notClosed(res: Response) {
  const location = res.headers.get('location') || '';
  const ours = res.status === 301 && res.headers.get('cloudflare-cdn-cache-control') === 'no-store';
  expect(ours, `${res.status} ${location}`).toBe(false);
}

/** Served: the proxy passed the request on to the page (or rewrote it to one). */
function open(res: Response) {
  const passed = res.headers.get('x-middleware-next') === '1' || !!res.headers.get('x-middleware-rewrite');
  expect(passed, `${res.status} ${res.headers.get('location') || ''}`).toBe(true);
}

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('{}')));
});

describe('crawlers on single-page addresses', () => {
  for (const [name, ua] of Object.entries(CRAWLERS)) {
    it(`${name} gets the front page for every kind of single-page address`, async () => {
      for (const [path, front] of SINGLE_PAGES) {
        closedTo(await proxy(get(`https://sourcelibrary.org${path}`, ua)), front);
      }
    });
  }

  it('the front page itself stays open to every crawler', async () => {
    for (const ua of Object.values(CRAWLERS)) {
      for (const path of ['/book/de-alchimia', '/es/book/de-alchimia', '/book/de-alchimia/overview', '/book/de-alchimia/guide']) {
        open(await proxy(get(`https://sourcelibrary.org${path}`, ua)));
      }
    }
  });

  it('partner hosts keep what they serve (out of scope for #1109)', async () => {
    for (const host of ['bph.sourcelibrary.org', 'bhutan.sourcelibrary.org']) {
      notClosed(await proxy(get(`https://${host}/book/de-alchimia/page/6a58f512a1b2c3d4e5f60718`, CRAWLERS.PerplexityBot)));
    }
  });
});

describe('who stays open on single pages', () => {
  const page = 'https://sourcelibrary.org/book/de-alchimia/page/6a58f512a1b2c3d4e5f60718';

  it('every human reader', async () => {
    open(await proxy(get(page, CHROME)));
    open(await proxy(get(page, 'Mozilla/5.0 (Linux; Android 12; CUBOT KINGKONG 7) AppleWebKit/537.36 Chrome/131.0 Mobile Safari/537.36')));
  });

  it('the three assistants reading for a person, from their operators\' published addresses', async () => {
    open(await proxy(get(page, 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; Claude-User/1.0; +Claude-User@anthropic.com)', '136.79.143.251')));
    open(await proxy(get(page, 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko); compatible; ChatGPT-User/1.0; +https://openai.com/bot', '104.208.184.193')));
    open(await proxy(get(page, 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; Perplexity-User/1.0; +https://perplexity.ai/perplexity-user)', '18.97.43.80')));
  });

  it('the Wikimedia and Internet Archive link checkers', async () => {
    for (const ua of [
      'IABot/2.0 (+https://meta.wikimedia.org/wiki/InternetArchiveBot/FAQ_for_sysadmins) (Checking if link from Wikipedia is broken and needs removal)',
      'Mozilla/5.0 (compatible; archive.org_bot +http://archive.org/details/archive.org_bot)',
      'Wikidata link checker/1.0',
    ]) {
      open(await proxy(get(page, ua)));
    }
  });

  it("Wikipedia's citation tool, which sends a desktop Chrome name with no client hints (#2247)", async () => {
    // The two user agents Cloudflare logged from Wikimedia's network on 2026-12-11. The proxy's
    // browser-name filter must not take either for a forged Chrome, and the single page must open.
    for (const token of ['Citoid/WMF', 'ZoteroTranslationServer/WMF']) {
      open(await proxy(get(page, `Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.0.0 Safari/537.36 ${token} (mailto:noc@wikimedia.org)`)));
    }
  });

  it('our own MCP server', async () => {
    open(await proxy(get(page, 'SourceLibrary-MCP/2.4.0')));
  });

  it('a crawler carrying a valid API key, and not one carrying a made-up key', async () => {
    open(await proxy(get(page, CRAWLERS.GPTBot, OTHER_IP, { authorization: 'Bearer sl_data_valid' })));
    closedTo(await proxy(get(page, CRAWLERS.GPTBot, OTHER_IP, { authorization: 'Bearer sl_data_made_up' })), '/book/de-alchimia');
  });

  it('not Googlebot or bingbot: SEARCH_ENGINES_KEPT_ON_PAGES is empty, and naming them again would keep them (#1116)', async () => {
    expect([...SEARCH_ENGINES_KEPT_ON_PAGES]).toEqual([]);
    for (const name of KEPT) {
      closedTo(await proxy(get(page, CRAWLERS[name])), '/book/de-alchimia');
      expect(closesSinglePagesTo(CRAWLERS[name], OTHER_IP, { kept: NAMED }), name).toBe(false);
    }
  });

  it('social-card scrapers fetching the link a person shared', async () => {
    for (const ua of ['facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)', 'Twitterbot/1.0', 'Slackbot-LinkExpanding 1.0 (+https://api.slack.com/robots)', 'WhatsApp/2.23.20.0']) {
      open(await proxy(get(page, ua)));
    }
  });
});

describe('highlight pages (#1158)', () => {
  it('the list is not empty and the fixture ids are not on it', () => {
    expect(highlightPageEntries().length).toBeGreaterThan(100);
    for (const [path] of SINGLE_PAGES) expect(isHighlightPageAddress(path.split('?')[0]), path).toBe(false);
  });

  for (const name of [...KEPT, ...SEARCH]) {
    it(`${name}: a highlight page is open, a non-highlight page and its twins go to the front page, the front page is open`, async () => {
      const ua = CRAWLERS[name];
      // Highlight page: served, with or without a trailing slash, and under the book's id as well as its slug.
      open(await proxy(get(`https://sourcelibrary.org${HL_PAGE}`, ua)));
      open(await proxy(get(`https://sourcelibrary.org${HL_PAGE}/`, ua)));
      // Not a highlight page: the front page.
      closedTo(await proxy(get('https://sourcelibrary.org/book/de-alchimia/page/6a58f512a1b2c3d4e5f60718', ua)), '/book/de-alchimia');
      // The highlight page's other addresses stay closed: its editor, its localized twin.
      closedTo(await proxy(get(`https://sourcelibrary.org${HL_PAGE}/preview`, ua)), HL_FRONT);
      closedTo(await proxy(get(`https://sourcelibrary.org/es${HL_PAGE}`, ua)), `/es${HL_FRONT}`);
      // Front page: open.
      open(await proxy(get(`https://sourcelibrary.org${HL_FRONT}`, ua)));
    });
  }

  for (const name of TRAINING) {
    it(`${name} (reserved for training): a highlight page goes to the front page too`, async () => {
      closedTo(await proxy(get(`https://sourcelibrary.org${HL_PAGE}`, CRAWLERS[name])), HL_FRONT);
    });
  }

  for (const name of KEPT) {
    it(`${name}: the highlight page only, as shipped; every single page if the list named it again`, () => {
      const ua = CRAWLERS[name];
      const other = '/book/de-alchimia/page/6a58f512a1b2c3d4e5f60718';
      // As shipped (SEARCH_ENGINES_KEPT_ON_PAGES = []), by default and passed explicitly:
      // the highlight page stays open, every other single page closes.
      for (const opts of [{}, { kept: [] }]) {
        expect(closesSinglePagesTo(ua, OTHER_IP, { highlight: isHighlightPageAddress(HL_PAGE), ...opts })).toBe(false);
        expect(closesSinglePagesTo(ua, OTHER_IP, { highlight: isHighlightPageAddress(other), ...opts })).toBe(true);
        expect(closesSinglePagesTo(ua, OTHER_IP, { highlight: isHighlightPageAddress(`${HL_PAGE}/preview`), ...opts })).toBe(true);
        expect(closesSinglePagesTo(ua, OTHER_IP, { highlight: isHighlightPageAddress(`/es${HL_PAGE}`), ...opts })).toBe(true);
      }
      // Named again: kept on every page, highlight or not.
      expect(closesSinglePagesTo(ua, OTHER_IP, { highlight: false, kept: NAMED })).toBe(false);
      expect(closesSinglePagesTo(ua, OTHER_IP, { highlight: true, kept: NAMED })).toBe(false);
    });
  }

  it('the kept list changes nothing for the other crawlers', () => {
    for (const name of [...SEARCH, ...TRAINING]) {
      for (const highlight of [true, false]) {
        expect(closesSinglePagesTo(CRAWLERS[name], OTHER_IP, { highlight, kept: NAMED }), `${name} ${highlight}`)
          .toBe(closesSinglePagesTo(CRAWLERS[name], OTHER_IP, { highlight }));
      }
    }
  });

  it('readers and assistants reading for a person keep it', async () => {
    open(await proxy(get(`https://sourcelibrary.org${HL_PAGE}`, CHROME)));
    open(await proxy(get(`https://sourcelibrary.org${HL_PAGE}`, 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; Claude-User/1.0; +Claude-User@anthropic.com)', '136.79.143.251')));
  });

  it('matches only the English reader address of a listed page', () => {
    expect(isHighlightPage(HL_ID)).toBe(true);
    expect(isHighlightPageAddress(HL_PAGE)).toBe(true);
    expect(isHighlightPageAddress(`/book/any-other-book/page/${HL_ID}`)).toBe(true);
    expect(isHighlightPageAddress(`${HL_PAGE}/preview`)).toBe(false);
    expect(isHighlightPageAddress(`/es${HL_PAGE}`)).toBe(false);
    expect(isHighlightPageAddress(`/book/${HL_SLUG}/page-number/3`)).toBe(false);
    expect(isHighlightPage('')).toBe(false);
    expect(isHighlightPage(undefined)).toBe(false);
  });
});

describe('the address matcher', () => {
  it('names the front page of a single page and nothing else', () => {
    expect(singlePageFrontPage('/book/x/page/abc/preview')).toBe('/book/x');
    expect(singlePageFrontPage('/book/x')).toBeNull();
    expect(singlePageFrontPage('/book/x', new URLSearchParams('page=3'))).toBe('/book/x');
    expect(singlePageFrontPage('/book/x/overview')).toBeNull();
    expect(singlePageFrontPage('/book/x/reading-notes')).toBeNull();
    expect(singlePageFrontPage('/book/x/search/text')).toBeNull();
    expect(singlePageFrontPage('/fr/book/x/page/abc')).toBeNull();
    expect(singlePageFrontPage('/collections/x/page/2')).toBeNull();
  });

  it('closes nothing to a client with no User-Agent (that is the browser-signal gates\' job)', () => {
    expect(closesSinglePagesTo('', OTHER_IP)).toBe(false);
  });
});

describe('robots.txt says the same as the proxy', () => {
  const groups = async () => (await (robots() as Response).text()).split('\n\n').filter((b) => b.startsWith('User-agent:'));
  // A group may open with several User-agent lines (the AI search crawlers share one).
  const group = async (ua: string) => (await groups()).find((g) => g.split('\n').filter((l) => l.startsWith('User-agent: ')).includes(`User-agent: ${ua}`))!;
  const kinds = ['', '/es', '/la', '/nl', '/zh'].flatMap((p) => [`${p}/book/*/page/`, `${p}/book/*/page-number/`, `${p}/book/*?page=`]);

  it('disallows every single-page address for the default group (Googlebot and bingbot read it) and the AI search crawlers', async () => {
    // No group of their own, so RFC 9309 sends them to '*'.
    expect(await (robots() as Response).text()).not.toMatch(/^User-agent: (Googlebot|bingbot)$/im);
    for (const ua of ['*', 'Claude-SearchBot', 'OAI-SearchBot', 'PerplexityBot']) {
      const g = await group(ua);
      for (const path of [...kinds, '/book/*/read$', '/book/*/read?']) {
        expect(g.split('\n'), `${ua} ${path}`).toContain(`Disallow: ${path}`);
      }
      // The front page stays open: no Disallow covers /book/<book> itself.
      expect(g, ua).not.toMatch(/^Disallow: \/book\/(\*)?$/m);
      expect(g, ua).not.toMatch(/^Disallow: \/book\/\*\/?$/m);
    }
  });

  it('keeps single pages open to the assistants reading for a person', async () => {
    for (const ua of ['Claude-User', 'ChatGPT-User', 'Perplexity-User']) {
      const g = await group(ua);
      expect(g, ua).not.toContain('Disallow: /book/*/page/');
      expect(g, ua).not.toContain('Disallow: /es/book/*/page/');
    }
  });

  it('gives Googlebot, bingbot, Sogou and Applebot no group of their own as shipped; named again, Googlebot and bingbot get one each with no single-page Disallow (#1116, #1158)', async () => {
    const body = await (robots() as Response).text();
    expect(body).not.toMatch(/^User-agent: (Sogou web spider|Applebot|Googlebot|bingbot)$/m);
    const named = robotsTxtBody('main', NAMED).split('\n\n');
    for (const ua of ['Googlebot', 'bingbot']) {
      const g = named.find((b) => b.split('\n').includes(`User-agent: ${ua}`))!;
      expect(g, ua).toBeTruthy();
      expect(g.split('\n').filter((l) => l.startsWith('User-agent: ')), ua).toEqual([`User-agent: ${ua}`]);
      // `/book/*/page-number/` is in the defaults every group repeats, as on main.
      for (const path of kinds.filter((k) => !k.endsWith('/page-number/'))) expect(g.split('\n'), `${ua} ${path}`).not.toContain(`Disallow: ${path}`);
      expect(g, ua).not.toContain('Allow: /book/');
      // The crawl-budget defaults stay.
      for (const path of ['/api/', '/admin/', '/book/*/read$']) expect(g.split('\n'), `${ua} ${path}`).toContain(`Disallow: ${path}`);
    }
  });

  it('the list decides only those two groups: named again, the file is the shipped one plus a group each', () => {
    const shipped = robotsTxtBody('main');
    expect(shipped).toBe(robotsTxtBody('main', []));
    const named = robotsTxtBody('main', NAMED);
    expect(named).toMatch(/^User-agent: Googlebot$/m);
    expect(named).toMatch(/^User-agent: bingbot$/m);
    // Nothing else changes: the same file less those two groups.
    const without = named.split('\n\n').filter((g) => !/^User-agent: (Googlebot|bingbot)$/m.test(g)).join('\n\n');
    expect(shipped).toBe(without);
    // Partner hosts never had them.
    expect(robotsTxtBody('partner', NAMED)).toBe(robotsTxtBody('partner'));
  });

  it('puts every reserved crawler\'s `Disallow: /` group and the Sitemap line in the first 8 KB', async () => {
    const body = await (robots() as Response).text();
    const head = new TextDecoder().decode(new TextEncoder().encode(body).slice(0, 8 * 1024));
    const shutGroups = (await groups()).filter((g) => g.split('\n').includes('Disallow: /'));
    expect(shutGroups.length).toBeGreaterThan(10);
    for (const g of shutGroups) expect(head.includes(g), g.split('\n')[0]).toBe(true);
    expect(head).toMatch(/^Sitemap: https:\/\/sourcelibrary\.org\/sitemap\.xml$/m);
    expect(head).toMatch(/^License: /m);
  });

  it('writes each group\'s Disallow lines before its Allow lines, and the two long groups last', async () => {
    const all = await groups();
    for (const g of all) {
      const lines = g.split('\n');
      const lastDisallow = lines.map((l) => l.startsWith('Disallow: ')).lastIndexOf(true);
      const firstAllow = lines.findIndex((l) => l.startsWith('Allow: '));
      if (lastDisallow >= 0 && firstAllow >= 0) expect(lastDisallow, lines[0]).toBeLessThan(firstAllow);
    }
    expect(all.slice(-2).map((g) => g.split('\n')[0])).toEqual(['User-agent: *', 'User-agent: Claude-SearchBot']);
  });

  it('allows every highlight page, and nothing else under /book/*/page/, to * and to the AI search crawlers', async () => {
    const ids = highlightPageEntries().map(([id]) => id);
    for (const ua of ['*', 'Claude-SearchBot', 'OAI-SearchBot', 'PerplexityBot']) {
      const g = await group(ua);
      const allowed = [...g.matchAll(/^Allow: \/book\/\*\/page\/(.+)\$$/gm)].map((m) => m[1]);
      expect(allowed, ua).toEqual(ids);
      // Each Allow is longer than the Disallow it overrides (RFC 9309 longest match).
      expect(g.split('\n'), ua).toContain('Disallow: /book/*/page/');
    }
    // The training crawlers get none of them.
    for (const ua of ['GPTBot', 'ClaudeBot', 'CCBot']) expect(await group(ua), ua).not.toContain('Allow: /book/');
  });

  it('stays under the 500 KiB Google reads', async () => {
    const body = await (robots() as Response).text();
    expect(new TextEncoder().encode(body).length).toBeLessThan(500 * 1024);
  });

  it('refuses highlight pages to exactly the crawlers robots.txt shuts out with Disallow: /', async () => {
    const shut = (await groups())
      .filter((g) => g.split('\n').includes('Disallow: /'))
      .flatMap((g) => g.split('\n').filter((l) => l.startsWith('User-agent: ')).map((l) => l.slice(12).toLowerCase()))
      // Tokens, not User-Agents: no client sends these names.
      .filter((n) => n !== 'google-extended' && n !== 'applebot-extended');
    expect([...RESERVED_CRAWLERS].sort()).toEqual(shut.sort());
  });

  it('serves partner hosts the robots.txt they had before #1109', async () => {
    const partner = await (partnerRobots() as Response).text();
    const main = await (robots() as Response).text();
    // Nothing of the closure: no locale page lines, no ?page=, no Googlebot/bingbot groups.
    expect(partner).not.toMatch(/^Disallow: \/(es|la|nl|zh)\/book\//m);
    expect(partner).not.toContain('Disallow: /book/*?page=');
    expect(partner).not.toMatch(/^User-agent: (Googlebot|bingbot)$/m);
    expect(partner).not.toMatch(/^Allow: \/book\/\*\/page\//m);
    // `/book/*/page/` only in Sogou's group, as before.
    const withPage = partner.split('\n\n').filter((g) => g.split('\n').includes('Disallow: /book/*/page/'));
    expect(withPage.map((g) => g.split('\n')[0])).toEqual(['User-agent: Sogou web spider']);
    // The rest is the main file: same groups otherwise, same preamble and License line.
    expect(partner.split('\n\n')[0]).toBe(main.split('\n\n')[0]);
    expect(partner).toContain('License: https://sourcelibrary.org/license.xml');
  });

  it('rewrites /robots.txt to the partner file on exactly the proxy\'s partner hosts', async () => {
    const rewrites = await nextConfig.rewrites!();
    if (Array.isArray(rewrites)) throw new Error('rewrites must be phased so the partner rule runs before the app route');
    const rule = rewrites.beforeFiles!.find((r) => r.source === '/robots.txt')!;
    expect(rule.destination).toBe('/robots-partner.txt');
    // Next anchors a `has` value as ^value$.
    const hostRe = new RegExp(`^${rule.has!.find((h) => h.type === 'host')!.value}$`);
    // The proxy's partner hosts live in src/lib/tenant-subdomains.ts since #2217.
    const tenantHosts = Object.keys(TENANT_SUBDOMAINS);
    expect(tenantHosts.length).toBeGreaterThan(0);
    for (const h of tenantHosts) expect(hostRe.test(h), h).toBe(true);
    for (const h of ['sourcelibrary.org', 'www.sourcelibrary.org', 'kloss.sourcelibrary.org', 'bph.sourcelibrary.org.evil.example']) {
      expect(hostRe.test(h), h).toBe(false);
    }
  });

  it('gives no group an Allow and a Disallow on the same path', async () => {
    for (const g of await groups()) {
      const allows = new Set([...g.matchAll(/^Allow: (.+)$/gm)].map((m) => m[1]));
      for (const m of g.matchAll(/^Disallow: (.+)$/gm)) expect(allows.has(m[1]), `${g.split('\n')[0]} ${m[1]}`).toBe(false);
    }
  });
});
