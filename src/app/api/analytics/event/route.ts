import { NextRequest, NextResponse } from 'next/server';
import { getToken } from 'next-auth/jwt';
import { getDb } from '@/lib/mongodb';
import { classifyRequest, verdictFields } from '@/lib/analytics-ingest';
import { ALLOWED_EVENTS, ALLOWED_PROPS } from '@/lib/analytics-event-allowlist';
import { clientCountry } from '@/lib/client-ip';
import { ENGAGED_EVENT, MEASURE_EVENTS, deviceClass, sanitizeEngaged, sanitizeMeasure } from '@/lib/page-measures';

/**
 * General-purpose analytics event sink for value-moment interactions that the
 * book-centric /api/analytics/track route doesn't cover — citing, sharing,
 * copying a quote, viewing a DOI, etc. These are the moments that show the
 * mission ("read and quote the original") is actually happening.
 *
 * POST /api/analytics/event  Body: { event: string, props?: object }
 *                            or { events: [{ event, props? }, …] } (at most 5; #1802)
 * Fire-and-forget; writes one row per event to analytics_events. Public (consistent with
 * /api/track) but locked down by an event-name allowlist + prop whitelist so it
 * can't be used to write arbitrary documents.
 */


const DB_TIMEOUT_MS = 3000;

/**
 * Giving events carry `signed_in` (Derek, 2026-12-02: "please record whether the reader
 * is signed in"). Read here from the session cookie, not sent by the page, so a page
 * cannot claim it. Two of the first four pledgers had made an account days before, and
 * nothing said whether the banner's readers had one. Only these events pay for the
 * decode; a request with no session cookie pays nothing.
 */
const SIGNED_IN_EVENTS = new Set([
  'giving_banner_view', 'giving_banner_dismiss', 'giving_banner_held',
  'give_nav_click', 'donate_click', 'pledge_submit', 'give_step', 'give_thanks_view',
]);

/** Same decode as src/proxy.ts (page states): a valid session token, or false. */
async function isSignedIn(request: NextRequest): Promise<boolean> {
  const secureCookie = request.cookies.has('__Secure-authjs.session-token');
  const cookieName = secureCookie ? '__Secure-authjs.session-token' : 'authjs.session-token';
  if (!request.cookies.has(cookieName)) return false;
  const token = await getToken({ req: request, secret: process.env.AUTH_SECRET, secureCookie, cookieName, salt: cookieName }).catch(() => null);
  return Boolean(token);
}

function sanitizeProps(props: unknown): Record<string, string | number | boolean> {
  const out: Record<string, string | number | boolean> = {};
  if (!props || typeof props !== 'object') return out;
  for (const [k, v] of Object.entries(props as Record<string, unknown>)) {
    if (!ALLOWED_PROPS.has(k)) continue;
    if (typeof v === 'string') out[k] = v.slice(0, 300);
    else if (typeof v === 'number' && Number.isFinite(v)) out[k] = v;
    else if (typeof v === 'boolean') out[k] = v;
  }
  return out;
}

/**
 * A page may send several events in one request (#1802): `{ events: [{ event, props }, …] }`.
 * PageMeasures does, for the measures it sends when a page is hidden or left (web_vitals,
 * scroll_depth, engaged_time), which were one request each. Each event is classified,
 * capped and written exactly as if it had come alone: one row each, same fields.
 */
const MAX_EVENTS_PER_REQUEST = 5;

/** Classify and write one event, as the single-event body always has. */
async function recordEvent(request: NextRequest, event: string, props: unknown): Promise<void> {
  // Unlike the book/page sink, non-human traffic is STORED here (tagged), not
  // dropped. These events are click-driven and low-volume, so crawlers can't
  // swamp them — and for the confirm_view/confirm_click pair the bot share IS
  // the finding: mail-security scanners fetch magic links, which is the whole
  // reason the interstitial exists (#3305). Dropping them would hide a
  // scanner-driven "drop-off" instead of explaining it. Read paths that want
  // humans only filter on traffic_class. (#3405)
  // engaged_time arrives once per page leave. It is not counted against the per-address
  // event cap: a reader deep in a book would reach the cap twice as fast, and past it
  // their page turns stop being stored.
  const classified = classifyRequest(request, event === ENGAGED_EVENT ? { rateCapped: false } : {});
  const { cls, userAgent, ip } = classified;

  // The page measures (web_vitals, scroll_depth) are the exception to both halves
  // of that. They fire on every page load, so automated traffic WOULD swamp them:
  // non-human rows are dropped. And they are stored with no ip and no user agent,
  // because a measure of a page needs no trace of who loaded it (#804).
  const measure = MEASURE_EVENTS.has(event);
  if (measure && cls !== 'human') return;

  // Engaged time (#850) fires on every page leave, so it is dropped for non-human
  // traffic too, and it also stores no ip and no user agent. Unlike the measures it
  // keeps the visit key: time on the site is a sum over one visit's rows.
  const engaged = event === ENGAGED_EVENT;
  const engagedProps = engaged ? sanitizeEngaged(props) : null;
  if (engaged && (cls !== 'human' || !engagedProps)) return;

  const now = new Date();
  const signedIn = SIGNED_IN_EVENTS.has(event) ? { signed_in: await isSignedIn(request) } : {};
  const doc = {
    event,
    ...(engagedProps
      ? { ...engagedProps, device: deviceClass(userAgent) }
      : measure ? sanitizeMeasure(props) : sanitizeProps(props)),
    // After the page's props, so it is always the server's reading.
    ...signedIn,
    country: clientCountry(request.headers) || 'Unknown',
    ...(measure || engaged ? {} : { ip, user_agent: userAgent }),
    traffic_class: cls,
    timestamp: now,
    created_at: now,
  };

  const db = await getDb();
  // The measures stay untied to a visit: no visit key, as /privacy says of them.
  const verdict = measure ? {} : await verdictFields(request.headers, classified);
  await db.collection('analytics_events').insertOne({ ...doc, ...verdict });
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.json().catch(() => ({}));

    let writes: Promise<void>[];
    if (Array.isArray(body?.events)) {
      // A batch: unknown events are skipped, not refused, so one bad entry does not
      // cost the others.
      const items = (body.events as unknown[]).slice(0, MAX_EVENTS_PER_REQUEST);
      writes = [];
      for (const item of items) {
        const it = item as { event?: unknown; props?: unknown } | null;
        const event = typeof it?.event === 'string' ? it.event : '';
        if (ALLOWED_EVENTS.has(event)) writes.push(recordEvent(request, event, it?.props));
      }
    } else {
      const event = typeof body?.event === 'string' ? body.event : '';
      if (!ALLOWED_EVENTS.has(event)) {
        return NextResponse.json({ error: 'Invalid event type' }, { status: 400 });
      }
      writes = [recordEvent(request, event, body?.props)];
    }

    // Race the writes against a short timeout — never hold a slot on DB stress.
    // A single event fails as it always has; in a batch, one failed write does not hide the others.
    const done = Array.isArray(body?.events) ? Promise.all(writes.map((w) => w.catch(() => {}))) : writes[0];
    await Promise.race([
      done,
      new Promise((resolve) => setTimeout(resolve, DB_TIMEOUT_MS)),
    ]);

    return NextResponse.json({ ok: true });
  } catch {
    // Analytics must never surface an error to the user.
    return NextResponse.json({ ok: false }, { status: 200 });
  }
}
