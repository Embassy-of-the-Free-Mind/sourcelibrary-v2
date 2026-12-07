/**
 * /api/auth/code and /api/auth/code/status at their edges (#1757): 404 with the
 * flag off, our own pages only, and the limits taken BEFORE any lookup. The
 * answers that need a stored code run against a real mongod in
 * tests/integration/signin-code.test.ts.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const state = { network: true, address: true, limiterCalls: [] as string[], dbCalls: 0 };

vi.mock('@/lib/mongodb', () => ({
  getDb: async () => {
    state.dbCalls++;
    throw new Error('the database must not be reached in these tests');
  },
}));
vi.mock('@/lib/rate-limit', () => ({
  getClientIp: () => '203.0.113.7',
  checkRateLimitShared: async ({ name }: { name: string }) => {
    state.limiterCalls.push(name);
    const allowed = name === 'signin-code-address' ? state.address : state.network;
    return allowed ? { allowed: true } : { allowed: false, retryAfter: 1200 };
  },
}));

import { POST as check } from '@/app/api/auth/code/route';
import { POST as status } from '@/app/api/auth/code/status/route';

const ORIGIN = 'https://sourcelibrary.org';

function req(path: string, body: unknown, origin: string | null = ORIGIN) {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (origin) headers.origin = origin;
  return new NextRequest(`${ORIGIN}${path}`, { method: 'POST', headers, body: JSON.stringify(body) });
}

const ENV = { ...process.env };
beforeEach(() => {
  state.network = true;
  state.address = true;
  state.limiterCalls = [];
  state.dbCalls = 0;
  process.env.AUTH_SECRET = 'test-secret-not-production';
  delete process.env.SIGNIN_CODE_MODE;
  delete process.env.SL_PUBLIC_ORIGIN;
});
afterEach(() => {
  process.env = { ...ENV };
});

describe('with the flag off', () => {
  it('both routes answer 404 and touch neither the limiter nor the database', async () => {
    for (const mode of [undefined, '', 'true', 'off']) {
      if (mode === undefined) delete process.env.SIGNIN_CODE_MODE;
      else process.env.SIGNIN_CODE_MODE = mode;
      const a = await check(req('/api/auth/code', { email: 'reader@example.com', code: '482913' }));
      const b = await status(req('/api/auth/code/status', { email: 'reader@example.com' }));
      expect(a.status).toBe(404);
      expect(b.status).toBe(404);
    }
    expect(state.limiterCalls).toEqual([]);
    expect(state.dbCalls).toBe(0);
  });
});

describe('with the flag on', () => {
  beforeEach(() => {
    process.env.SIGNIN_CODE_MODE = 'on';
  });

  it('refuses a request that is not from our own page', async () => {
    for (const origin of [null, 'https://evil.example', 'https://sourcelibrary.org.evil.example', 'http://sourcelibrary.org']) {
      expect((await check(req('/api/auth/code', { email: 'reader@example.com', code: '482913' }, origin))).status).toBe(403);
      expect((await status(req('/api/auth/code/status', { email: 'reader@example.com' }, origin))).status).toBe(403);
    }
    expect(state.dbCalls).toBe(0);
  });

  it('takes the per-network limit, then the per-address one, before any lookup', async () => {
    state.network = false;
    let res = await check(req('/api/auth/code', { email: 'reader@example.com', code: '482913' }));
    expect(res.status).toBe(429);
    expect(res.headers.get('retry-after')).toBe('1200');
    expect((await res.json()).message).toBe('Too many tries. Wait a little, or use the button in the email.');

    state.network = true;
    state.address = false;
    res = await check(req('/api/auth/code', { email: 'reader@example.com', code: '482913' }));
    expect(res.status).toBe(429);

    expect(state.limiterCalls).toEqual(['signin-code-ip', 'signin-code-ip', 'signin-code-address']);
    expect(state.dbCalls).toBe(0);
  });

  it('counts a malformed code against the limits and answers like a wrong one', async () => {
    const res = await check(req('/api/auth/code', { email: 'reader@example.com', code: '12' }));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'code_failed', message: 'That code did not work. Check it, or ask for a new email.' });
    expect(state.limiterCalls).toEqual(['signin-code-ip', 'signin-code-address']);
    expect(state.dbCalls).toBe(0);
  });

  it('the status route answers no, never an error, when the limit is spent or the address is malformed', async () => {
    let res = await status(req('/api/auth/code/status', { email: 'not-an-address' }));
    expect(await res.json()).toEqual({ code: false });
    state.network = false;
    res = await status(req('/api/auth/code/status', { email: 'reader@example.com' }));
    expect(res.status).toBe(429);
    expect(await res.json()).toEqual({ code: false });
    expect(state.dbCalls).toBe(0);
  });
});
