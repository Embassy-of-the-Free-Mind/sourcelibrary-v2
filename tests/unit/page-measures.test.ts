import { describe, it, expect } from 'vitest';
import { ALLOWED_EVENTS, ALLOWED_PROPS } from '@/lib/analytics-event-allowlist';
import {
  MEASURE_EVENTS, depthPercent, deviceClass, isReferred, isScrollDepthRoute, routePattern, sanitizeMeasure,
} from '@/lib/page-measures';

/**
 * The page measures (#804): web vitals and scroll depth, sent with a route pattern
 * and a device class and no id. These tests run the real helpers and the real
 * allowlists, so a prop the sender adds without listing it turns this file red
 * instead of being dropped by the route with a 200.
 */

describe('routePattern', () => {
  const cases: Array<[string, string]> = [
    ['/', '/'],
    ['/es', '/:loc'],
    ['/search', '/search'],
    ['/book/de-occulta-philosophia', '/book/:id'],
    ['/book/69774c0bd3644fa1bbe94209', '/book/:id'],
    ['/book/de-occulta-philosophia/page/69774c0bd3644fa1bbe94209', '/book/:id/page/:oid'],
    ['/es/book/de-occulta-philosophia', '/:loc/book/:id'],
    ['/collections/alchemy', '/collections/:id'],
    ['/gallery/some-book/69774c0bd3644fa1bbe94209', '/gallery/:id/:oid'],
    ['/book/x/page/69774c0bd3644fa1bbe94209-2', '/book/:id/page/:oid'],
    ['/timeline/1600/1650', '/timeline/:n/:n'],
    ['/book/abc?utm_source=chatgpt.com', '/book/:id'],
  ];
  for (const [path, pattern] of cases) {
    it(`${path} → ${pattern}`, () => expect(routePattern(path)).toBe(pattern));
  }

  it('carries no slug or object id out of a book address', () => {
    const out = routePattern('/book/reader-specific-slug-1533/page/69774c0bd3644fa1bbe94209');
    expect(out).not.toMatch(/reader-specific|69774c0b/);
  });

  it('falls back to / for an empty path', () => {
    expect(routePattern('')).toBe('/');
    expect(routePattern(null)).toBe('/');
  });
});

describe('isScrollDepthRoute', () => {
  it('covers the homepage, book front pages and collection pages, in any language', () => {
    for (const p of ['/', '/es', '/book/x', '/es/book/x', '/collections/x', '/la/collections/x']) {
      expect(isScrollDepthRoute(routePattern(p)), p).toBe(true);
    }
  });
  it('leaves out the reader, search and everything else', () => {
    for (const p of ['/book/x/page/69774c0bd3644fa1bbe94209', '/search', '/collections', '/book/x/read', '/gallery']) {
      expect(isScrollDepthRoute(routePattern(p)), p).toBe(false);
    }
  });
});

describe('deviceClass', () => {
  it('reads phone, tablet and desktop from the user agent', () => {
    expect(deviceClass('Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 Version/27.2 Mobile/15E148 Safari/604.1')).toBe('phone');
    expect(deviceClass('Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 Chrome/154.0.0.0 Mobile Safari/537.36')).toBe('phone');
    expect(deviceClass('Mozilla/5.0 (Linux; Android 14; SM-X710) AppleWebKit/537.36 Chrome/154.0.0.0 Safari/537.36')).toBe('tablet');
    expect(deviceClass('Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148')).toBe('tablet');
    expect(deviceClass('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/154.0.0.0 Safari/537.36')).toBe('desktop');
    expect(deviceClass('')).toBe('desktop');
  });
});

describe('depthPercent', () => {
  it('is the lowest point seen over the page height, as a whole percentage', () => {
    expect(depthPercent(800, 8000)).toBe(10);
    expect(depthPercent(8000, 8000)).toBe(100);
  });
  it('never exceeds 100 when the page shrank after the reader scrolled', () => {
    expect(depthPercent(9000, 8000)).toBe(100);
  });
  it('is null for a page with no height', () => {
    expect(depthPercent(800, 0)).toBeNull();
    expect(depthPercent(NaN, 100)).toBeNull();
  });
});

describe('isReferred', () => {
  it('is true for another site and for a utm_source', () => {
    expect(isReferred('https://www.google.com/', 'sourcelibrary.org', '')).toBe(true);
    expect(isReferred('', 'sourcelibrary.org', '?utm_source=chatgpt.com')).toBe(true);
  });
  it('is false with no referrer, and for our own pages with or without www', () => {
    expect(isReferred('', 'sourcelibrary.org', '')).toBe(false);
    expect(isReferred('https://www.sourcelibrary.org/book/x', 'sourcelibrary.org', '')).toBe(false);
    expect(isReferred('https://sourcelibrary.org/', 'www.sourcelibrary.org', '?q=1')).toBe(false);
    expect(isReferred('not a url', 'sourcelibrary.org', '')).toBe(false);
  });
});

describe('the allowlists hold everything the senders emit', () => {
  it('the events', () => {
    for (const e of ['web_vitals', 'scroll_depth', 'read_book_click', 'pane_switch', 'contents_open', 'book_search_open']) {
      expect(ALLOWED_EVENTS.has(e), e).toBe(true);
    }
    for (const e of MEASURE_EVENTS) expect(ALLOWED_EVENTS.has(e), e).toBe(true);
  });
  it('the props', () => {
    const sent = [
      'route', 'device', 'referred', 'softNavs', 'lcp', 'cls', 'inp', // web_vitals
      'depth',                                                         // scroll_depth
      'bookId', 'source', 'pane',                                      // the clicks
    ];
    for (const k of sent) expect(ALLOWED_PROPS.has(k), k).toBe(true);
  });
});

describe('sanitizeMeasure: what the route stores for a measure, whatever was sent', () => {
  it('keeps a well-formed web_vitals row as it is', () => {
    const row = { route: '/book/:id', device: 'phone', referred: true, softNavs: 0, lcp: 2400, cls: 0.02, inp: 180 };
    expect(sanitizeMeasure(row)).toEqual(row);
  });
  it('collapses a raw address, so no slug or id is stored', () => {
    const out = sanitizeMeasure({ route: '/book/some-slug/page/69774c0bd3644fa1bbe94209', device: 'phone' });
    expect(out.route).toBe('/book/:id/page/:oid');
  });
  it('drops every key that is not a measure, and values out of range', () => {
    const out = sanitizeMeasure({
      route: 'someone@example.org', device: 'toaster', referred: 'yes', lcp: -1, cls: 1e9, depth: 101,
      bookId: 'abc', ip: '1.2.3.4', user_agent: 'x', email: 'someone@example.org',
    });
    expect(out).toEqual({});
  });
  it('survives a body that is not an object', () => {
    expect(sanitizeMeasure(null)).toEqual({});
    expect(sanitizeMeasure('x')).toEqual({});
  });
});
