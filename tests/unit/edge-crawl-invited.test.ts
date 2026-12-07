/**
 * The edge crawl detector must not page about a search crawler the edge verified
 * and let in, and must still page about one that only carries the name.
 *
 * In the 14 days to 2026-11-20 it paged 13 times; 10 were Exa's verified search
 * crawler crossing 2,000 pages an hour (v3 #576). Its list of invited names
 * mirrors Cloudflare skip rule 8b83150b, which passes most search crawlers only
 * when Cloudflare verifies the bot (cf.client.bot). So the detector trusts those
 * names only on a row the edge let skip; a forged name is still counted.
 *
 * Addresses are documentation addresses: this repo is mirrored publicly.
 */
import { describe, expect, it } from 'vitest';
// @ts-expect-error — plain .mjs worker, no types
import { findCrawlers, isInvited } from '../../scripts/workers/edge-crawl-alert.mjs';

type Row = { count: number; avg?: { sampleInterval: number }; dimensions: Record<string, string> };
const row = (clientIP: string, clientAsn: string, count: number, sampleInterval: number, userAgent: string, securityAction: string): Row => ({
  count,
  avg: { sampleInterval },
  dimensions: { clientIP, clientAsn, clientASNDescription: `net-${clientAsn}`, clientCountryName: 'XX', userAgent, securityAction },
});
const flagged = (rows: Row[]) => findCrawlers({ byAddress: rows, byAgent: rows }).filter((a: { thin: boolean }) => !a.thin);

const EXA = 'Mozilla/5.0 (compatible; ExaSearchBot/1.0; +https://crawler.exa.ai)';
const GOOGLEBOT = 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)';
const CLAUDE_SEARCH = 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; Claude-SearchBot/1.0; +claude.ai)';

describe('invited crawlers and the edge verdict', () => {
  it('does not flag a verified ExaSearchBot the edge let skip', () => {
    // 3,000 pages in the hour, sampled 1 in 10: 300 logged requests, well over both limits.
    expect(flagged([row('203.0.113.20', '64501', 3000, 10, EXA, 'skip')])).toEqual([]);
  });

  it('flags the same user agent when the edge did not verify it', () => {
    // 'unknown' is a request no rule acted on: it reached the site, but not as a verified bot.
    const found = flagged([row('203.0.113.20', '64501', 3000, 10, EXA, 'unknown')]);
    expect(found.map((a: { kind: string }) => a.kind)).toEqual(['address', 'agent']);
    expect(found[0]).toMatchObject({ count: 3000, sampled: 300 });
  });

  it('flags a forged Googlebot', () => {
    const found = flagged([row('198.51.100.30', '64502', 2500, 10, GOOGLEBOT, 'unknown')]);
    expect(found.map((a: { kind: string }) => a.kind)).toEqual(['address', 'agent']);
  });

  it('never flags Claude-SearchBot, whatever the edge did, because the edge passes it on the name', () => {
    for (const action of ['skip', 'unknown', 'log']) {
      expect(flagged([row('192.0.2.40', '64503', 3000, 10, CLAUDE_SEARCH, action)]), action).toEqual([]);
    }
  });

  it('matches the verified names as the edge does, and the lower-cased fetchers in any case', () => {
    for (const ua of ['YandexBot/3.0', 'Amzn-SearchBot/0.1', 'Qwantbot/1.0', 'SeznamBot/4.0', 'Bravebot/1.0', 'Baiduspider/2.0', 'archive.org_bot', 'PerplexityBot/1.0', 'Google-InspectionTool/1.0', 'bingbot/2.0', 'Applebot/0.1', 'DuckDuckBot/1.1', 'Mozilla/5.0 (+https://crawler.exa.ai)']) {
      expect(isInvited({ userAgent: ua, securityAction: 'skip' }), ua).toBe(true);
      expect(isInvited({ userAgent: ua, securityAction: 'unknown' }), ua).toBe(false);
    }
    for (const ua of ['WhatsApp/2.23', 'TelegramBot (like TwitterBot)', 'Bluesky Cardyb/1.1', 'grok-cli/1.0', 'MistralAI-User/1.0', 'mistralai-user/1.0', 'Meta-ExternalFetcher/1.1', 'Sogou web spider/4.0']) {
      expect(isInvited({ userAgent: ua, securityAction: 'unknown' }), ua).toBe(true);
    }
    expect(isInvited({ userAgent: undefined, securityAction: 'skip' })).toBe(false);
  });
});
