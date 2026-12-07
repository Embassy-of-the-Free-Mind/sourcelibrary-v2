import { NextRequest, NextResponse, after } from 'next/server';
import { readUtm } from '@/lib/email-utm';
import { getDb } from '@/lib/mongodb';
import { classifyHeaders, verdictFields } from '@/lib/analytics-ingest';
import type { TrafficClass } from '@/lib/traffic-classification';
import { clientCountry } from '@/lib/client-ip';
import { cleanViewportClass, primaryLanguage, uaSummary } from '@/lib/ua-summary';

const SITE_HOST = 'sourcelibrary.org';

// Normalize the request host into a tenant-identifying key. Strips port and a
// leading www.; falls back to the canonical site host.
function resolveHost(request: NextRequest): string {
  const raw = (request.headers.get('x-forwarded-host') || request.headers.get('host') || SITE_HOST)
    .split(',')[0]
    .trim()
    .toLowerCase();
  return raw.replace(/:\d+$/, '').replace(/^www\./, '') || SITE_HOST;
}

// Increment the compact per-day/host/class counter. This is the ONLY place
// non-human traffic is recorded (bots/AI are not stored as full pageviews), and
// because it's tiny + aggregated it carries no TTL — it's our long-term
// human-vs-bot-vs-AI history, surviving the 90-day pageview TTL.
async function recordClass(
  db: Awaited<ReturnType<typeof getDb>>,
  host: string,
  cls: TrafficClass
): Promise<void> {
  const day = new Date().toISOString().slice(0, 10);
  await db.collection('analytics_traffic_class').updateOne(
    { _id: `${day}|${host}|${cls}` } as never,
    { $inc: { count: 1 }, $setOnInsert: { day, host, class: cls } },
    { upsert: true }
  );
}

// Rate limiting: in-memory dedup cache (persists within a single serverless instance)
const recentHits = new Map<string, number>();
const DEDUP_WINDOW_MS = 60_000; // 60 seconds

// Per-IP daily cap: catches spoofed-UA scrapers that pass the bot regex.
// Tracks count + distinct user-agents per IP over a 24h window. An IP that
// crosses the cap with only one UA fingerprint is dropped — real users cycle
// through paths via 1 UA but rarely exceed 500 logged pageviews/day after
// 60s dedup. Per-instance only (Vercel serverless); good enough for the
// single-IP scrapers we've seen (BG/RO/RS hitting 400-700 views/day).
const ipStats = new Map<string, { count: number; uas: Set<string>; resetAt: number }>();
const IP_DAILY_CAP = 500;
const IP_WINDOW_MS = 24 * 60 * 60 * 1000;

// Periodic cleanup to prevent memory leaks
let lastCleanup = Date.now();
function cleanupRecentHits() {
  const now = Date.now();
  if (now - lastCleanup < DEDUP_WINDOW_MS) return;
  lastCleanup = now;
  for (const [key, ts] of recentHits) {
    if (now - ts > DEDUP_WINDOW_MS) recentHits.delete(key);
  }
  for (const [ip, s] of ipStats) {
    if (now > s.resetAt) ipStats.delete(ip);
  }
}

function isDuplicate(ip: string, path: string): boolean {
  cleanupRecentHits();
  const key = `${ip}:${path}`;
  const now = Date.now();
  const lastHit = recentHits.get(key);
  if (lastHit && now - lastHit < DEDUP_WINDOW_MS) return true;
  recentHits.set(key, now);
  return false;
}

function exceedsIpCap(ip: string, ua: string): boolean {
  const now = Date.now();
  let s = ipStats.get(ip);
  if (!s || now > s.resetAt) {
    s = { count: 0, uas: new Set(), resetAt: now + IP_WINDOW_MS };
    ipStats.set(ip, s);
  }
  s.count++;
  s.uas.add(ua.slice(0, 60));
  return s.count > IP_DAILY_CAP && s.uas.size <= 1;
}

// Bound deferred DB work so a slow Atlas write doesn't hold the serverless slot.
const DB_TIMEOUT_MS = 3000;

const OK = NextResponse.json({ success: true });

/** Run a best-effort write after the HTTP response is sent (Next.js after()). */
function deferDbWrite(work: () => Promise<void>): void {
  const bounded = async () => {
    try {
      await Promise.race([
        work(),
        new Promise<void>((resolve) => setTimeout(resolve, DB_TIMEOUT_MS)),
      ]);
    } catch {
      // Analytics must never throw to the client or fail the background task loudly.
    }
  };
  try {
    after(bounded);
  } catch {
    // Tests / non-request contexts without after() scope — still attempt the write.
    void bounded();
  }
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    // Support both formats: { path, referrer, userAgent } and { event, properties: { path, referrer, userAgent } }
    const { path, referrer, userAgent, search, wd, vw } = body.properties || body;

    // Use server-side UA header as authoritative (client can be spoofed)
    const serverUA = request.headers.get('user-agent');
    const effectiveUA = serverUA || userAgent;
    const host = resolveHost(request);

    // One verdict for every analytics writer (#850): the user-agent patterns,
    // Cloudflare's bot signals, our own tools, forged Chrome hints, and a browser
    // that says it is driven by an automation tool (`wd`, sent by PageTracker).
    // The pageview cap below stays this route's own: it also asks whether one
    // address wore more than one user agent, which the shared event cap does not.
    const first = classifyHeaders(request.headers, { rateCapped: false, webdriver: wd === true });
    const ip = first.ip;
    // Spoofed-UA scrapers that pass the UA check are caught by the per-IP cap.
    const rateCapped = exceedsIpCap(ip, effectiveUA || '');
    const classified = rateCapped
      ? classifyHeaders(request.headers, { rateCapped: true, webdriver: wd === true })
      : first;
    const cls = classified.cls;

    // Non-human traffic: record the compact class counter only, no pageview.
    if (cls !== 'human') {
      deferDbWrite(async () => {
        await recordClass(await getDb(), host, cls);
      });
      return OK;
    }

    // Human: rate-limit same IP + path within 60s (don't double-count reloads).
    if (path && isDuplicate(ip, path)) {
      return OK;
    }

    // Parse referrer — filter out self-referrals
    let referrerDomain = 'direct';
    if (referrer) {
      try {
        const url = new URL(referrer);
        const hostname = url.hostname.replace('www.', '');
        if (hostname !== SITE_HOST) {
          referrerDomain = hostname;
        }
      } catch {
        referrerDomain = referrer.split('/')[2] || 'unknown';
      }
    }

    // Detect country (basic - from IP via headers)
    const country = clientCountry(request.headers) || 'Unknown';

    // Client hints, log-only (#4476). Chromium sends its real brand/version in
    // sec-ch-ua even when the User-Agent string is overridden, so a fleet that
    // rotates forged "Chrome/1xx" UAs should show a version mismatch, or no
    // hints at all. null = header absent; a missing field = row predates this.
    const chUa = request.headers.get('sec-ch-ua')?.slice(0, 160) ?? null;
    const chPlatform = request.headers.get('sec-ch-ua-platform')?.slice(0, 40) ?? null;
    // Newsletter campaign tags; absent on most rows (see src/lib/email-utm.ts).
    const utm = readUtm(typeof search === 'string' ? search.slice(0, 500) : null);
    // Countable summaries (#850), so a report need not read the user-agent string:
    // the reader's first language (primary subtag only), the width class of the
    // window as the page sent it, and the device, browser family and system.
    const lang = primaryLanguage(request.headers.get('accept-language'));
    const viewport = cleanViewportClass(vw);
    const summary = uaSummary(effectiveUA);

    const headers = request.headers;
    deferDbWrite(async () => {
      const db = await getDb();
      // traffic_class is always 'human' here (other classes are counted above and
      // not stored); it is written so one filter works on pageviews and events alike.
      const verdict = await verdictFields(headers, classified);
      await Promise.all([
        db.collection('analytics_pageviews').insertOne({
          path,
          referrer: referrerDomain,
          country,
          host,
          userAgent: (effectiveUA || userAgent)?.substring(0, 200),
          ch_ua: chUa,
          ch_platform: chPlatform,
          timestamp: new Date(),
          ip,
          ...summary,
          lang,
          ...(viewport ? { vw: viewport } : {}),
          ...verdict,
          ...(utm ? { utm } : {}),
        }),
        recordClass(db, host, 'human'),
      ]);
    });

    return OK;
  } catch {
    // Silently succeed — analytics must never error to the client
    return OK;
  }
}
