import { isIP } from 'node:net';
import { getDb } from '@/lib/mongodb';
import { anonymizeIp } from '@/lib/anonymize-ip';

/**
 * The bot access log (`analytics_bot_access`, `bot_unknown_agents`), written in process.
 *
 * PRIOR ART: src/app/api/analytics/bots/route.ts — the POST this logic came from, which the
 * proxy reached by fetching its own public URL: a second request, a second function call,
 * about 27,900 a day through Cloudflare (#1802). src/lib/agent-requests.ts — the proxy's other
 * counter, already written in process; it records a different thing (operator and outcome per
 * host), so it is not a replacement. The tenant copy in src/app/api/[tenant]/analytics/bots is
 * a separate dashboard and is left alone.
 *
 * Same rows as before: one daily counter per bot + path prefix, and for the opaque buckets a
 * per-user-agent daily sample. Read by GET /api/analytics/bots (admin dashboard) and
 * /api/admin/metrics-snapshot.
 */

const COLLECTION = 'analytics_bot_access';
// Per-raw-UA samples for the opaque buckets (unknown-bot / other-bot / script),
// so the 90%-of-volume "unknown" pile can be broken down by actual user-agent.
const UNKNOWN_COLLECTION = 'bot_unknown_agents';
// classifyBot categories that tell us nothing on their own — worth sampling.
const OPAQUE_BUCKETS = new Set(['unknown-bot', 'other-bot', 'script']);
let indexEnsured = false;
let unknownIndexEnsured = false;

export interface BotAccess {
  userAgent: string;
  path: string;
  action?: string;
  ip?: string;
  country?: string;
}

// What a posted hit may carry. The proxy builds its own hits from the request it is handling;
// the POST routes take theirs from a body anyone can send, so every field is checked there.
const MAX_UA_CHARS = 500;
const MAX_PATH_CHARS = 200;
const ACTION = /^[a-z][a-z0-9-]{0,39}$/;

/**
 * A hit read from an untrusted JSON body, or null when it is not one. Each field is the type
 * and size the proxy itself would send: a user agent and a site path of bounded length, an
 * action that is one short lowercase word, an address that parses as an address (anything
 * else is recorded as unknown), a two-letter country. Without this a caller could post a
 * megabyte path, grow a row's address list with made-up strings, or write actions the
 * dashboard has never heard of.
 */
export function botAccessFromBody(body: unknown): BotAccess | null {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
  const b = body as Record<string, unknown>;
  if (typeof b.userAgent !== 'string' || typeof b.path !== 'string') return null;
  const userAgent = b.userAgent.slice(0, MAX_UA_CHARS);
  const path = b.path.split('?')[0].slice(0, MAX_PATH_CHARS);
  if (!userAgent.trim() || !path.startsWith('/')) return null;
  return {
    userAgent,
    path,
    action: typeof b.action === 'string' && ACTION.test(b.action) ? b.action : undefined,
    ip: typeof b.ip === 'string' && isIP(b.ip) ? b.ip : undefined,
    country: typeof b.country === 'string' && /^[A-Za-z]{2}$/.test(b.country) ? b.country : undefined,
  };
}

/** Write one bot access. Throws on a database error; callers that must not fail catch it. */
export async function recordBotAccess({ userAgent, path, action, ip: rawIp, country }: BotAccess): Promise<void> {
  if (!userAgent || !path) return;

  const ip = anonymizeIp(rawIp || 'unknown');
  const botName = classifyBot(userAgent);
  const pathPrefix = extractPathPrefix(path);
  const today = new Date().toISOString().slice(0, 10); // YYYY-MM-DD
  const geo = typeof country === 'string' && country ? country.slice(0, 2).toUpperCase() : null;

  const db = await getDb();
  const col = db.collection(COLLECTION);

  // Ensure compound index once per instance
  if (!indexEnsured) {
    col.createIndex(
      { bot: 1, path_prefix: 1, date: 1 },
      { name: 'bot_daily_idx', background: true }
    ).catch(() => {});
    indexEnsured = true;
  }

  // Upsert daily counter: one doc per bot+path_prefix+day
  await col.updateOne(
    { bot: botName, path_prefix: pathPrefix, date: today },
    {
      $inc: { hits: 1 },
      $set: { last_ua: userAgent.substring(0, 200), last_ip: ip },
      $addToSet: { actions: action || 'request', ips: ip },
      $setOnInsert: { created_at: new Date() },
    },
    { upsert: true }
  );

  // For the opaque buckets, also record a per-raw-UA daily sample so the
  // "unknown" pile can be identified. Keyed by the (truncated) UA string;
  // a flood of singleton UAs is itself the signal (UA-randomizing scraper).
  if (OPAQUE_BUCKETS.has(botName)) {
    const ucol = db.collection(UNKNOWN_COLLECTION);
    if (!unknownIndexEnsured) {
      ucol.createIndex({ ua: 1, date: 1 }, { name: 'ua_daily_idx', background: true }).catch(() => {});
      ucol.createIndex({ date: 1, hits: -1 }, { name: 'date_hits_idx', background: true }).catch(() => {});
      unknownIndexEnsured = true;
    }
    await ucol.updateOne(
      { ua: userAgent.substring(0, 200), date: today },
      {
        $inc: { hits: 1 },
        $set: { bucket: botName, last_ip: ip },
        $addToSet: {
          paths: pathPrefix,
          ...(geo ? { countries: geo } : {}),
        },
        $setOnInsert: { created_at: new Date() },
      },
      { upsert: true }
    );
  }
}

/**
 * Count one reverse-DNS verdict on a search crawler's claimed name (#1470). Measurement only:
 * it changes no decision. Lands on the daily row recordBotAccess already writes (bot + path
 * prefix + day) as `verdicts.<claim>.<verified|forged|unknown>`, a counter per request. It does
 * NOT touch `hits`, so the dashboards' totals do not move. Read with
 * scripts/audit/crawler-verdicts.mjs. Throws on a database error; the caller swallows it.
 */
export async function recordCrawlerVerdict(
  { claim, verdict, path }: { claim: string; verdict: 'verified' | 'forged' | 'unknown'; path: string },
): Promise<void> {
  if (!claim || !path) return;
  const db = await getDb();
  await db.collection(COLLECTION).updateOne(
    {
      bot: classifyBot(claim),
      path_prefix: extractPathPrefix(path),
      date: new Date().toISOString().slice(0, 10),
    },
    { $inc: { [`verdicts.${claim}.${verdict}`]: 1 }, $setOnInsert: { created_at: new Date() } },
    { upsert: true },
  );
}

/** Classify a User-Agent string into a named bot category */
export function classifyBot(ua: string): string {
  const lower = ua.toLowerCase();

  // MCP server (ours)
  if (lower.startsWith('sourcelibrary-mcp')) return 'sourcelibrary-mcp';

  // Major AI companies
  if (lower.includes('gptbot') || lower.includes('chatgpt') || lower.includes('oai-searchbot')) return 'openai';
  if (lower.includes('claudebot') || lower.includes('claude-web') || lower.includes('anthropic')) return 'anthropic';
  if (lower.includes('google-extended') || lower.includes('googlebot')) return 'google';
  if (lower.includes('bingbot') || lower.includes('msnbot')) return 'bing';
  if (lower.includes('perplexitybot')) return 'perplexity';
  if (lower.includes('bytespider') || lower.includes('bytedance')) return 'bytedance';
  if (lower.includes('cohere-ai')) return 'cohere';
  if (lower.includes('meta-externalagent')) return 'meta';
  if (lower.includes('youbot')) return 'you.com';

  // SEO crawlers
  if (lower.includes('semrush')) return 'semrush';
  if (lower.includes('ahrefsbot')) return 'ahrefs';
  if (lower.includes('mj12bot')) return 'majestic';
  if (lower.includes('ccbot')) return 'commoncrawl';

  // Generic bot patterns
  if (/bot|crawl|spider|scrape/i.test(lower)) return 'other-bot';
  if (/curl|wget|python|java\/|php\//i.test(lower)) return 'script';

  return 'unknown-bot';
}

/** Extract a meaningful path prefix for aggregation */
export function extractPathPrefix(path: string): string {
  // API routes: keep first two segments
  if (path.startsWith('/api/')) {
    const parts = path.split('/').slice(0, 4); // /api/books/[id] → /api/books/*
    // Replace ObjectId-like segments with *
    return parts.map(p => /^[0-9a-f]{24}$/.test(p) ? '*' : p).join('/');
  }

  // Book pages
  if (path.startsWith('/book/')) return '/book/*';

  // Collection pages
  if (path.startsWith('/collection/')) return '/collection/*';

  // Keep other paths as-is (they're usually static routes)
  return path.split('?')[0];
}
