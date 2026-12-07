import { describe, it, expect } from 'vitest';
import {
  browserFamily, cleanViewportClass, inAppName, osFamily, primaryLanguage, uaSummary, viewportClass,
} from '@/lib/ua-summary';
import { readUtm } from '@/lib/email-utm';
import { sanitizeEngaged, ENGAGED_MAX_MS } from '@/lib/page-measures';

// The countable summaries stored on a pageview (#850). Each case is a real shape of
// header; the point of the fields is that a report groups on them and never reads the
// user-agent string, so a wrong family here is a wrong chart with no error anywhere.

const CHROME_WIN = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36';
const EDGE_WIN = `${CHROME_WIN} Edg/142.0.0.0`;
const SAFARI_MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15';
const SAFARI_IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1';
const INSTAGRAM_IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/22B83 Instagram 355.0.0.31.71 (iPhone15,2; iOS 18_1; en_US; en; scale=3.00; 1179x2556; 654111336)';
const CHROME_ANDROID = 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Mobile Safari/537.36';
const WEBVIEW_ANDROID = 'Mozilla/5.0 (Linux; Android 14; SM-S918B Build/UP1A; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/142.0.0.0 Mobile Safari/537.36';
const FIREFOX_LINUX = 'Mozilla/5.0 (X11; Linux x86_64; rv:132.0) Gecko/20100101 Firefox/132.0';
const SAMSUNG = 'Mozilla/5.0 (Linux; Android 14; SAMSUNG SM-A546B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/26.0 Chrome/122.0.0.0 Mobile Safari/537.36';

describe('browserFamily and osFamily', () => {
  it('names the family and major version, most specific token first', () => {
    expect(browserFamily(CHROME_WIN)).toBe('Chrome 142');
    expect(browserFamily(EDGE_WIN)).toBe('Edge 142');
    expect(browserFamily(SAFARI_MAC)).toBe('Safari 18');
    expect(browserFamily(SAFARI_IPHONE)).toBe('Safari 18');
    expect(browserFamily(FIREFOX_LINUX)).toBe('Firefox 132');
    expect(browserFamily(SAMSUNG)).toBe('Samsung Internet 26');
    expect(browserFamily(INSTAGRAM_IPHONE)).toBe('Safari');
    expect(browserFamily('')).toBe('Other');
    expect(browserFamily('curl/8.5.0')).toBe('Other');
  });

  it('names the system without a version', () => {
    expect(osFamily(CHROME_WIN)).toBe('Windows');
    expect(osFamily(SAFARI_MAC)).toBe('macOS');
    expect(osFamily(SAFARI_IPHONE)).toBe('iOS');
    expect(osFamily(CHROME_ANDROID)).toBe('Android');
    expect(osFamily(FIREFOX_LINUX)).toBe('Linux');
    expect(osFamily(null)).toBe('Other');
  });
});

describe('inAppName and uaSummary', () => {
  it('names the host app, and leaves an ordinary browser without the field', () => {
    expect(inAppName(INSTAGRAM_IPHONE)).toBe('Instagram');
    expect(inAppName(WEBVIEW_ANDROID)).toBe('webview');
    expect(inAppName(CHROME_ANDROID)).toBeNull();
    expect(uaSummary(CHROME_WIN)).toEqual({ device: 'desktop', browser: 'Chrome 142', os: 'Windows' });
    expect(uaSummary(INSTAGRAM_IPHONE)).toEqual({ device: 'phone', browser: 'Safari', os: 'iOS', in_app: 'Instagram' });
  });
});

describe('primaryLanguage', () => {
  it('keeps only the primary subtag of the first entry', () => {
    expect(primaryLanguage('es-MX,es;q=0.9,en;q=0.8')).toBe('es');
    expect(primaryLanguage('ru')).toBe('ru');
    expect(primaryLanguage('zh-Hans-CN;q=0.9')).toBe('zh');
    expect(primaryLanguage('EN-us')).toBe('en');
    expect(primaryLanguage('fil-PH')).toBe('fil');
  });

  it('is null for a missing, wildcard or malformed header', () => {
    expect(primaryLanguage(null)).toBeNull();
    expect(primaryLanguage('')).toBeNull();
    expect(primaryLanguage('*')).toBeNull();
    expect(primaryLanguage('<script>')).toBeNull();
    expect(primaryLanguage('english')).toBeNull();
  });
});

describe('viewport class', () => {
  it('maps a width to one of five classes at the layout steps', () => {
    expect([320, 479, 480, 767, 768, 1023, 1024, 1439, 1440, 3840].map(viewportClass))
      .toEqual(['xs', 'xs', 'sm', 'sm', 'md', 'md', 'lg', 'lg', 'xl', 'xl']);
    expect(viewportClass(0)).toBeNull();
    expect(viewportClass(NaN)).toBeNull();
  });

  it('accepts only a class from the browser, never a number', () => {
    expect(cleanViewportClass('md')).toBe('md');
    expect(cleanViewportClass(1280)).toBeNull();
    expect(cleanViewportClass('1280')).toBeNull();
    expect(cleanViewportClass(undefined)).toBeNull();
  });
});

describe('utm tags from assistant arrivals', () => {
  // ChatGPT adds ?utm_source=chatgpt.com to the links it cites. The value has a dot in
  // it; a stricter pattern in readUtm would drop every assistant arrival without an error.
  it('keeps utm_source=chatgpt.com and its neighbours', () => {
    expect(readUtm('?utm_source=chatgpt.com')).toEqual({ source: 'chatgpt.com' });
    expect(readUtm('?utm_source=perplexity.ai&utm_medium=referral')).toEqual({ source: 'perplexity.ai', medium: 'referral' });
    expect(readUtm('?q=salt&utm_source=copilot.microsoft.com')).toEqual({ source: 'copilot.microsoft.com' });
  });
});

describe('sanitizeEngaged', () => {
  it('keeps the path without its query, the route made from it, and whole milliseconds', () => {
    expect(sanitizeEngaged({ path: '/book/agrippa-1533/page/12?utm_source=x#top', ms: 5321.7, ip: '1.2.3.4', route: '/forged' }))
      .toEqual({ path: '/book/agrippa-1533/page/12', route: '/book/:id/page/:n', ms: 5322 });
  });

  it('caps one send and refuses anything that is not a time on a path', () => {
    expect(sanitizeEngaged({ path: '/', ms: 9e9 })?.ms).toBe(ENGAGED_MAX_MS);
    expect(sanitizeEngaged({ path: '/', ms: 400 })).toBeNull();
    expect(sanitizeEngaged({ path: '/', ms: -5 })).toBeNull();
    expect(sanitizeEngaged({ path: '/', ms: '5000' })).toBeNull();
    expect(sanitizeEngaged({ path: 'https://evil.example/', ms: 5000 })).toBeNull();
    expect(sanitizeEngaged(null)).toBeNull();
  });
});
