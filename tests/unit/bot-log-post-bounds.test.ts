/**
 * POST /api/analytics/bots and its tenant twin are open: a reader-origin box's proxy posts
 * its bot hits there and holds no secret to show. So what they accept is held to the shape
 * and size of a real hit. These run the real routes over a recording Mongo and pin that
 * nothing a caller posts lands larger, or in another shape, than the proxy's own hits.
 *
 * Negative control, run and restored: with both routes at `main`, the oversized path,
 * made-up address, odd action, wrong-type and oversized-body cases go red.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { NextRequest } from 'next/server';

const writes: Array<{ col: string; filter: Record<string, unknown>; update: Record<string, Record<string, unknown>> }> = [];
vi.mock('@/lib/mongodb', () => ({
  getDb: async () => ({
    collection: (col: string) => ({
      createIndex: async () => 'ok',
      updateOne: async (filter: Record<string, unknown>, update: Record<string, Record<string, unknown>>) => {
        writes.push({ col, filter, update });
        return { acknowledged: true };
      },
    }),
  }),
}));
vi.mock('@/lib/auth-helpers', () => ({ withAuth: (h: unknown) => h }));
vi.mock('@/lib/tenant-context', () => ({ resolveTenantId: async () => 'tenant-uuid-1' }));

import { POST as postGlobal } from '@/app/api/analytics/bots/route';
import { POST as postTenant } from '@/app/api/[tenant]/analytics/bots/route';
import { botAccessFromBody } from '@/lib/bot-access-log';

const routes = [
  ['/api/analytics/bots', (body: unknown) => postGlobal(req('/api/analytics/bots', body))],
  ['/api/[tenant]/analytics/bots', (body: unknown) =>
    postTenant(req('/api/bph/analytics/bots', body), { params: Promise.resolve({ tenant: 'bph' }) })],
] as const;

function req(path: string, body: unknown): NextRequest {
  return new Request(`https://sourcelibrary.org${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  }) as unknown as NextRequest;
}

const HIT = { userAgent: 'Mozilla/5.0 (compatible; GPTBot/1.2)', path: '/book/abc-def', action: 'blocked', ip: '203.0.113.9', country: 'us' };

beforeEach(() => { writes.length = 0; });

describe.each(routes)('POST %s', (_name, post) => {
  it('records a hit shaped like the proxy sends', async () => {
    const res = await post(HIT);
    expect(res.status).toBe(200);
    const daily = writes.find((w) => w.col === 'analytics_bot_access')!;
    expect(daily.filter).toMatchObject({ bot: 'openai', path_prefix: '/book/*' });
    expect(daily.update.$addToSet).toMatchObject({ actions: 'blocked', ips: '203.0.113.0' });
  });

  it('a megabyte path is not written at all', async () => {
    const res = await post({ ...HIT, path: '/' + 'a'.repeat(1_000_000) });
    expect(res.status).toBe(200);
    expect(writes).toHaveLength(0);
  });

  it('a long path inside the size limit is cut to 200 characters', async () => {
    await post({ ...HIT, path: '/' + 'a'.repeat(3000) });
    const prefix = writes[0].filter.path_prefix as string;
    expect(prefix.length).toBeLessThanOrEqual(200);
  });

  it('a made-up address is recorded as unknown, never stored as sent', async () => {
    await post({ ...HIT, ip: 'aaaa.bbbb.cccc.dddd' });
    await post({ ...HIT, ip: 'x'.repeat(300) + '.1.2.3' });
    await post({ ...HIT, ip: { $ne: 1 } });
    expect(writes.length).toBeGreaterThanOrEqual(3);
    for (const w of writes) {
      expect(w.update.$addToSet.ips).toBe('unknown');
      expect(w.update.$set.last_ip).toBe('unknown');
    }
  });

  it('an action that is not one short lowercase word falls back to "request"', async () => {
    await post({ ...HIT, action: 'x'.repeat(200) });
    await post({ ...HIT, action: 'Blocked <script>' });
    await post({ ...HIT, action: { $each: ['a', 'b'] } });
    expect(writes.length).toBeGreaterThanOrEqual(3);
    for (const w of writes) expect(w.update.$addToSet.actions).toBe('request');
  });

  it("the proxy's own action names pass", async () => {
    for (const action of ['blocked', 'rate-limited', 'api-bot', 'refused-forged-browser']) {
      writes.length = 0;
      await post({ ...HIT, action });
      expect(writes[0].update.$addToSet.actions).toBe(action);
    }
  });

  it.each([
    ['a path that is not a site path', { ...HIT, path: 'https://example.com/x' }],
    ['a user agent that is not text', { ...HIT, userAgent: { $gt: '' } }],
    ['a path that is not text', { ...HIT, path: ['/book/x'] }],
    ['an empty user agent', { ...HIT, userAgent: '   ' }],
    ['an array', [HIT]],
    ['a JSON null', 'null'],
    ['a body that is not JSON', 'not json'],
  ])('%s writes nothing and still answers success', async (_label, body) => {
    const res = await post(body);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ success: true });
    expect(writes).toHaveLength(0);
  });
});

describe('botAccessFromBody', () => {
  it('keeps a real hit as it is', () => {
    expect(botAccessFromBody(HIT)).toEqual(HIT);
  });

  it('accepts IPv6, drops a query string, bounds the user agent', () => {
    const hit = botAccessFromBody({ userAgent: 'u'.repeat(900), path: '/search?q=secret', ip: '2001:db8::1', country: 'NL' })!;
    expect(hit.userAgent).toHaveLength(500);
    expect(hit.path).toBe('/search');
    expect(hit.ip).toBe('2001:db8::1');
    expect(hit.country).toBe('NL');
    expect(hit.action).toBeUndefined();
  });

  it('drops a country that is not two letters', () => {
    expect(botAccessFromBody({ ...HIT, country: 'Netherlands' })!.country).toBeUndefined();
    expect(botAccessFromBody({ ...HIT, country: 12 })!.country).toBeUndefined();
  });
});
