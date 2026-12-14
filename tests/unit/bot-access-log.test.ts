/**
 * The proxy's bot log writes in process (#1802). These pin the rows it writes: the same
 * upserts the /api/analytics/bots POST made before, so the dashboard series does not move.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const calls: Array<{ col: string; filter: unknown; update: Record<string, unknown> }> = [];
vi.mock('@/lib/mongodb', () => ({
  getDb: async () => ({
    collection: (col: string) => ({
      createIndex: async () => 'ok',
      updateOne: async (filter: unknown, update: Record<string, unknown>) => {
        calls.push({ col, filter, update });
        return { acknowledged: true };
      },
    }),
  }),
}));

import { recordBotAccess, recordCrawlerVerdict, classifyBot, extractPathPrefix } from '@/lib/bot-access-log';

const today = () => new Date().toISOString().slice(0, 10);

beforeEach(() => { calls.length = 0; });

describe('recordBotAccess', () => {
  it('upserts one daily counter for a named bot', async () => {
    await recordBotAccess({ userAgent: 'Mozilla/5.0 (compatible; GPTBot/1.2)', path: '/book/abc-def', action: 'blocked', ip: '203.0.113.9', country: 'us' });
    expect(calls).toHaveLength(1);
    expect(calls[0].col).toBe('analytics_bot_access');
    expect(calls[0].filter).toEqual({ bot: 'openai', path_prefix: '/book/*', date: today() });
    expect(calls[0].update.$inc).toEqual({ hits: 1 });
    expect((calls[0].update.$addToSet as { actions: string }).actions).toBe('blocked');
  });

  it('also samples the raw user-agent for an opaque bucket, with the country', async () => {
    await recordBotAccess({ userAgent: 'python-requests/2.31', path: '/api/books/0123456789abcdef01234567/pages', ip: '203.0.113.9', country: 'nl' });
    expect(calls.map((c) => c.col)).toEqual(['analytics_bot_access', 'bot_unknown_agents']);
    expect(calls[0].filter).toEqual({ bot: 'script', path_prefix: '/api/books/*', date: today() });
    expect((calls[0].update.$addToSet as { actions: string }).actions).toBe('request');
    expect(calls[1].filter).toEqual({ ua: 'python-requests/2.31', date: today() });
    expect(calls[1].update.$addToSet).toEqual({ paths: '/api/books/*', countries: 'NL' });
  });

  it('writes nothing without a user-agent or a path', async () => {
    await recordBotAccess({ userAgent: '', path: '/x' });
    await recordBotAccess({ userAgent: 'GPTBot', path: '' });
    expect(calls).toHaveLength(0);
  });
});

describe('classifiers', () => {
  it('names the buckets the dashboard groups by', () => {
    expect(classifyBot('ClaudeBot/1.0')).toBe('anthropic');
    expect(classifyBot('SomeCrawler/1')).toBe('other-bot');
    expect(classifyBot('Mozilla/5.0')).toBe('unknown-bot');
    expect(extractPathPrefix('/collection/alchemy')).toBe('/collection/*');
    expect(extractPathPrefix('/gallery')).toBe('/gallery');
  });
});

describe('the proxy', () => {
  it('writes in process on Vercel, and posts to the route only on a web box', async () => {
    const { readFileSync } = await import('fs');
    const src = readFileSync('src/proxy.ts', 'utf8');
    const body = src.slice(src.indexOf('function logBotAccess('), src.indexOf('// --- Tenant subdomain'));
    expect(body).toMatch(/recordBotAccess\(hit\)/);
    // The one fetch left sits inside the box branch, which returns before the in-process write.
    const boxBranch = body.slice(body.indexOf('if (onReaderOriginBox())'), body.indexOf('recordBotAccess(hit)'));
    expect(boxBranch).toMatch(/fetch\(`\$\{request\.nextUrl\.origin\}\/api\/analytics\/bots`/);
    expect(boxBranch).toMatch(/return;/);
    expect(body.match(/fetch\(/g)).toHaveLength(1);
  });
});

describe('recordCrawlerVerdict', () => {
  it.each(['verified', 'forged', 'unknown'] as const)('counts a %s verdict without touching hits', async (verdict) => {
    calls.length = 0;
    await recordCrawlerVerdict({ claim: 'googlebot', verdict, path: '/book/abc-def' });
    expect(calls).toHaveLength(1);
    expect(calls[0].col).toBe('analytics_bot_access');
    expect(calls[0].filter).toEqual({ bot: 'google', path_prefix: '/book/*', date: today() });
    const inc = (calls[0].update as { $inc: Record<string, number> }).$inc;
    expect(inc).toEqual({ [`verdicts.googlebot.${verdict}`]: 1 });
  });
});
