/**
 * Helpers for the first-party page measures: web vitals and scroll depth (#804).
 *
 * PRIOR ART: scripts/analytics/posthog-archive/export.mjs — holds the same path-pattern
 * rule as a HogQL expression inside a query string, so it cannot be imported; the rule is
 * repeated here in the same order so new rows compare with `path-pattern-month.json`.
 * scripts/lib/likely-human.mjs (`PHONE_UA`) is a Mongo aggregation regex, not a function.
 *
 * Both measures are sent through `trackEvent` to POST /api/analytics/event and stored in
 * `analytics_events` with a route pattern and a device class. A route pattern has every
 * id collapsed, and the route stores no IP address and no user agent for these two
 * events, so a row cannot be tied to a reader or to a visit. Nothing is kept in the
 * browser.
 */

const LOCALES = 'es|la|zh|de|fr|it|nl|pt|ar|he|ja|ru';
const ID_ROOTS =
  'book|collections|author|gallery|articles|work|encyclopedia|read|artwork|concept|entity|topic|tradition|edition|b|s|q|people|person|libraries|languages|browse|rooms|listen|podcast|quote|image';

const LOCALE_RE = new RegExp(`^/(${LOCALES})(/|$)`);
const ID_RE = new RegExp(`^((/:loc)?/(${ID_ROOTS})/)[^/]+`);

/**
 * One row per kind of page: `/book/agrippa-1533/page/69774c0b…` becomes
 * `/book/:id/page/:oid`. `:loc` is a language prefix, `:oid` a 24-character object id,
 * `:id` a slug under a known root, `:n` a number.
 */
export function routePattern(pathname: string | null | undefined): string {
  const path = (pathname || '/').split('?')[0].split('#')[0] || '/';
  return path
    .replace(LOCALE_RE, '/:loc$2')
    .replace(/[0-9a-f]{24}(-[0-9]+)?/g, ':oid')
    .replace(ID_RE, '$1:id')
    .replace(/\/[0-9]+(?=\/|$)/g, '/:n')
    .slice(0, 120);
}

/** Scroll depth is recorded on the homepage, book front pages and collection pages only. */
const SCROLL_ROUTES = new Set([
  '/', '/:loc', '/:loc/',
  '/book/:id', '/:loc/book/:id',
  '/collections/:id', '/:loc/collections/:id',
]);

export function isScrollDepthRoute(pattern: string): boolean {
  return SCROLL_ROUTES.has(pattern);
}

export type DeviceClass = 'phone' | 'tablet' | 'desktop';

/** Device class from the user agent. An Android agent without "Mobile" is a tablet. */
export function deviceClass(userAgent: string | null | undefined): DeviceClass {
  const ua = userAgent || '';
  if (/iPad|Tablet/i.test(ua) || (/Android/i.test(ua) && !/Mobile/i.test(ua))) return 'tablet';
  if (/Mobile|iPhone|Android/i.test(ua)) return 'phone';
  return 'desktop';
}

/**
 * How far down the page the reader got, as a whole percentage: the lowest point that
 * was on screen, over the height of the page. A page that fits on one screen is 100.
 * Null when the page has no height yet.
 */
export function depthPercent(maxBottom: number, pageHeight: number): number | null {
  if (!Number.isFinite(maxBottom) || !Number.isFinite(pageHeight) || pageHeight <= 0) return null;
  return Math.max(0, Math.min(100, Math.round((maxBottom / pageHeight) * 100)));
}

/**
 * Whether this visit came from somewhere else: a referrer on another site, or a
 * `utm_source` in the landing address. With the device class this gives the
 * phone-or-referred filter the reports use to leave out automated desktop loads.
 */
export function isReferred(referrer: string, host: string, search: string): boolean {
  if (/[?&]utm_source=/.test(search)) return true;
  if (!referrer) return false;
  try {
    const from = new URL(referrer).hostname.replace(/^www\./, '');
    const here = host.replace(/:\d+$/, '').replace(/^www\./, '');
    return from !== here;
  } catch {
    return false;
  }
}

/** Events the route stores with no IP address and no user agent, and only for human traffic. */
export const MEASURE_EVENTS = new Set(['web_vitals', 'scroll_depth']);

const MEASURE_LIMITS: Record<string, number> = {
  lcp: 600_000, inp: 600_000, cls: 100, depth: 100, softNavs: 10_000,
};

/**
 * What the route stores for a measure event, whatever the browser sent: the route
 * collapsed again on the server (so a book slug or an object id is never stored, even
 * from a caller that sends the raw address), a known device class, a boolean, and
 * numbers inside their possible range. Every other key is dropped.
 */
export function sanitizeMeasure(props: unknown): Record<string, string | number | boolean> {
  const out: Record<string, string | number | boolean> = {};
  if (!props || typeof props !== 'object') return out;
  const p = props as Record<string, unknown>;
  if (typeof p.route === 'string' && p.route.startsWith('/')) out.route = routePattern(p.route);
  if (p.device === 'phone' || p.device === 'tablet' || p.device === 'desktop') out.device = p.device;
  if (typeof p.referred === 'boolean') out.referred = p.referred;
  for (const [key, max] of Object.entries(MEASURE_LIMITS)) {
    const v = p[key];
    if (typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= max) out[key] = v;
  }
  return out;
}

/**
 * Engaged time (#850): how long a page was on screen and in focus, sent when the page is
 * hidden or left. Stored with the path, its route pattern and the visit key, and like the
 * measures above with no IP address and no user agent, and only for human traffic.
 * Several rows can belong to one page view (a reader who switches tabs and comes back);
 * the engaged time of a page or of a visit is their sum.
 */
export const ENGAGED_EVENT = 'engaged_time';

/** Under a second is a bounce through the page, not reading; the page does not send it. */
export const ENGAGED_MIN_MS = 1000;
/** One send holds at most an hour: a longer stretch without a hide is a tab left open. */
export const ENGAGED_MAX_MS = 3_600_000;

/**
 * What the route stores for an engaged_time event, or null when it should store nothing:
 * the path without its query, the route pattern made from it on the server, and whole
 * milliseconds inside the possible range. Every other key is dropped.
 */
export function sanitizeEngaged(props: unknown): { path: string; route: string; ms: number } | null {
  if (!props || typeof props !== 'object') return null;
  const p = props as Record<string, unknown>;
  if (typeof p.path !== 'string' || !p.path.startsWith('/')) return null;
  if (typeof p.ms !== 'number' || !Number.isFinite(p.ms)) return null;
  if (p.ms < ENGAGED_MIN_MS) return null;
  const path = p.path.split('?')[0].split('#')[0].slice(0, 300);
  return { path, route: routePattern(path), ms: Math.min(Math.round(p.ms), ENGAGED_MAX_MS) };
}
