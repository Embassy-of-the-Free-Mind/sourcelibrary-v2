import { describe, expect, it } from 'vitest';
import { isForgedChrome } from '@/lib/client-hint-gate';

// UA strings as observed in analytics_pageviews, 2026-10-22 (#4476).
const LINUX_149 = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/149.0.0.0 Safari/537.36';
const MAC_145 = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/145.0.0.0 Safari/537.36';
const WIN_155 = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/155.0.0.0 Safari/537.36';
const GOOGLEBOT = 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; Googlebot/2.1; +http://www.google.com/bot.html) Chrome/155.0.0.0 Safari/537.36';
const EDGE = WIN_155 + ' Edg/155.0.0.0';
const ANDROID = 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/155.0.0.0 Mobile Safari/537.36';
const SAFARI = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19.0 Safari/605.1.15';
const OUR_AUDIT = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36 sourcelibrary-audit';

// Wikipedia's citation tool, as Cloudflare logged it from Wikimedia's network on 2026-12-11 (#2247):
// a desktop Chrome name with no hints, to which Wikimedia appends a token. It asks twice for one
// address, once as itself and once through Wikimedia's Zotero server.
const CITOID = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.0.0 Safari/537.36 Citoid/WMF (mailto:noc@wikimedia.org)';
const WIKIMEDIA_ZOTERO = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.0.0 Safari/537.36 ZoteroTranslationServer/WMF (mailto:noc@wikimedia.org)';

const REAL_HINTS = { 'sec-ch-ua': '"Google Chrome";v="155", "Chromium";v="155", "Not.A/Brand";v="24"', 'sec-ch-ua-platform': '"macOS"' };

function h(map: Record<string, string>) {
  const lower = Object.fromEntries(Object.entries(map).map(([k, v]) => [k.toLowerCase(), v]));
  return { get: (name: string) => lower[name.toLowerCase()] ?? null };
}

describe('isForgedChrome', () => {
  it('blocks desktop Chrome with no sec-ch-ua (the Linux/149 pool)', () => {
    expect(isForgedChrome('/book/abc', h({ 'user-agent': LINUX_149 }))).toBe(true);
  });

  it('blocks an unquoted platform hint (the Mac/145 pool)', () => {
    expect(isForgedChrome('/book/abc', h({
      'user-agent': MAC_145,
      'sec-ch-ua': '"Not(A:Brand";v="99", "Google Chrome";v="145", "Chromium";v="145"',
      'sec-ch-ua-platform': 'Mac OS X',
    }))).toBe(true);
  });

  it('passes real Chrome with its hints', () => {
    expect(isForgedChrome('/book/abc', h({ 'user-agent': WIN_155, ...REAL_HINTS }))).toBe(false);
  });

  it('passes real Chrome that sends sec-ch-ua but no platform hint', () => {
    expect(isForgedChrome('/book/abc', h({ 'user-agent': WIN_155, 'sec-ch-ua': REAL_HINTS['sec-ch-ua'] }))).toBe(false);
  });

  it.each([
    ['Googlebot (Chrome version, no hints)', GOOGLEBOT],
    ['Edge', EDGE],
    ['Android Chrome', ANDROID],
    ['Safari', SAFARI],
    ['our own audit scripts', OUR_AUDIT],
    ["Wikipedia's citation tool", CITOID],
    ["Wikipedia's citation tool reading through Wikimedia's Zotero server", WIKIMEDIA_ZOTERO],
  ])('never blocks %s, even without hints', (_label, ua) => {
    expect(isForgedChrome('/book/abc', h({ 'user-agent': ua }))).toBe(false);
  });

  it.each(['/book/abc', '/work/xyz', '/api/pages/123', '/api/image', '/api/image/foo'])('covers reader path %s', (p) => {
    expect(isForgedChrome(p, h({ 'user-agent': LINUX_149 }))).toBe(true);
  });

  it.each(['/', '/developers', '/licensing', '/feedback', '/api/mcp', '/api/books/abc', '/workshop', '/bookshelf'])('leaves %s alone', (p) => {
    expect(isForgedChrome(p, h({ 'user-agent': LINUX_149 }))).toBe(false);
  });
});

describe('isForgedChrome on translated URLs', () => {
  it.each(['/es/book/abc', '/la/book/abc', '/nl/book/abc', '/zh/book/abc/page/1', '/es/work/abc'])('refuses a fake Chrome on %s', (p) => {
    expect(isForgedChrome(p, h({ 'user-agent': LINUX_149 }))).toBe(true);
  });

  it.each(['/es', '/es/collections', '/zh/search', '/est/book/abc', '/embed/bph/book/abc'])('leaves %s alone', (p) => {
    expect(isForgedChrome(p, h({ 'user-agent': LINUX_149 }))).toBe(false);
  });

  it('lets a real Chrome read a translated page', () => {
    expect(isForgedChrome('/zh/book/abc', h({ 'user-agent': WIN_155, ...REAL_HINTS }))).toBe(false);
  });
});
