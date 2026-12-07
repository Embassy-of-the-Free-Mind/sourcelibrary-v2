/**
 * Short, countable summaries of a request's user agent, language and window (#850).
 * Design: .claude/docs/first-party-logging.md, section 5.2.
 *
 * PRIOR ART: src/lib/page-measures.ts `deviceClass` (phone | tablet | desktop) is reused
 * here, not repeated. src/lib/in-app-browser.ts `inAppBrowserName` names the host app of
 * a webview and is reused too. scripts/lib/likely-human.mjs holds user-agent rules as
 * Mongo aggregation regexes, which cannot be called on one string. Nothing parsed a
 * browser family, an operating system or Accept-Language.
 *
 * These exist so a report can group on `browser`, `os`, `device`, `lang` and `vw`
 * without reading the stored user-agent string, which is what lets that string be
 * cleared later. Each value is coarse on purpose: a family and a major version, a
 * language without its region, a width class and never a width.
 */
import { deviceClass, type DeviceClass } from './page-measures';
import { inAppBrowserName } from './in-app-browser';

/** Order matters: Edge, Opera and Samsung all say "Chrome", and Chrome says "Safari". */
const BROWSERS: Array<[string, RegExp]> = [
  ['Edge', /\bEdg(?:e|A|iOS)?\/(\d+)/],
  ['Opera', /\b(?:OPR|OPT)\/(\d+)/],
  ['Samsung Internet', /\bSamsungBrowser\/(\d+)/],
  ['Yandex', /\bYaBrowser\/(\d+)/],
  ['UC Browser', /\bUCBrowser\/(\d+)/],
  ['DuckDuckGo', /\bDuckDuckGo\/(\d+)/],
  ['Firefox', /\b(?:Firefox|FxiOS)\/(\d+)/],
  ['Chrome', /\b(?:Chrome|CriOS)\/(\d+)/],
  ['Safari', /\bVersion\/(\d+)[\d.]* (?:Mobile\/\w+ )?Safari\//],
];

/** A browser family and its major version, `Chrome 158`. `Other` when none is recognised. */
export function browserFamily(userAgent: string | null | undefined): string {
  const ua = userAgent || '';
  if (!ua) return 'Other';
  for (const [name, re] of BROWSERS) {
    const m = re.exec(ua);
    if (m) return `${name} ${m[1]}`;
  }
  // An iOS webview has no Version/ token: it is still WebKit.
  if (/AppleWebKit\//.test(ua) && /\b(iPhone|iPad|iPod)\b/.test(ua)) return 'Safari';
  return 'Other';
}

/** The operating system family, with no version. */
export function osFamily(userAgent: string | null | undefined): string {
  const ua = userAgent || '';
  if (/\b(iPhone|iPad|iPod)\b/.test(ua)) return 'iOS';
  if (/\bAndroid\b/.test(ua)) return 'Android';
  if (/\bWindows\b/.test(ua)) return 'Windows';
  if (/\bCrOS\b/.test(ua)) return 'ChromeOS';
  if (/\bMac OS X\b|\bMacintosh\b/.test(ua)) return 'macOS';
  if (/\bLinux\b|\bX11\b/.test(ua)) return 'Linux';
  return 'Other';
}

/**
 * The name of the app whose built-in browser this is (`Instagram`, `Facebook`), or
 * `webview` for an Android webview with no named host. Null in an ordinary browser.
 */
export function inAppName(userAgent: string | null | undefined): string | null {
  const ua = userAgent || '';
  const named = inAppBrowserName(ua);
  if (named) return named;
  if (/WhatsApp/i.test(ua)) return 'WhatsApp';
  if (/\bGSA\//.test(ua)) return 'Google app';
  if (/; wv\)/.test(ua)) return 'webview';
  return null;
}

/**
 * The reader's first language: the primary subtag of the first Accept-Language entry,
 * lower case (`es-MX,es;q=0.9,en;q=0.8` gives `es`). The region and the rest of the list
 * are dropped: together they help tell one browser from another, and the question this
 * answers is which language to translate into. Null when the header is absent or `*`.
 */
export function primaryLanguage(acceptLanguage: string | null | undefined): string | null {
  const first = (acceptLanguage || '').split(',')[0].split(';')[0].trim().toLowerCase();
  const m = /^([a-z]{2,3})(?:-[a-z0-9-]*)?$/.exec(first);
  return m ? m[1] : null;
}

export type ViewportClass = 'xs' | 'sm' | 'md' | 'lg' | 'xl';
const VIEWPORT_CLASSES = new Set<string>(['xs', 'sm', 'md', 'lg', 'xl']);

/**
 * The width class of a window, the same steps as the site's layout: `xs` under 480 px,
 * `sm` under 768, `md` under 1024, `lg` under 1440, `xl` from there. The page sends the
 * class and never the number.
 */
export function viewportClass(width: number): ViewportClass | null {
  if (!Number.isFinite(width) || width <= 0) return null;
  if (width < 480) return 'xs';
  if (width < 768) return 'sm';
  if (width < 1024) return 'md';
  if (width < 1440) return 'lg';
  return 'xl';
}

/** A class as received from a browser: one of the five, or null. */
export function cleanViewportClass(value: unknown): ViewportClass | null {
  return typeof value === 'string' && VIEWPORT_CLASSES.has(value) ? (value as ViewportClass) : null;
}

export interface UaSummary {
  device: DeviceClass;
  browser: string;
  os: string;
  /** Present only inside an app's built-in browser. */
  in_app?: string;
}

/** The three fields every stored row gets in place of reading the user-agent string. */
export function uaSummary(userAgent: string | null | undefined): UaSummary {
  const inApp = inAppName(userAgent);
  return {
    device: deviceClass(userAgent),
    browser: browserFamily(userAgent),
    os: osFamily(userAgent),
    ...(inApp ? { in_app: inApp } : {}),
  };
}
