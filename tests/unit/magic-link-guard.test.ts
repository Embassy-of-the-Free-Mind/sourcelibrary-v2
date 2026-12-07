/**
 * The magic-link guard's refusals must reach the reader (#1492 review, 2026-12-03).
 *
 * next-auth's client reads the reason as `new URL(data.url).searchParams.get('error')`.
 * A refusal body with no `url` throws there and the form shows "could not send, try
 * again" for every reason. These tests run the real route handler and read each
 * refusal the way that client does.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

const state = { allowed: true, turnstile: false, verify: true, users: [] as string[], dbThrows: false, passed: 0 };

vi.mock('@/lib/auth', () => ({
  SESSION_COOKIE_SCOPE: { shared: false, secure: false },
  handlers: {
    GET: async () => new Response('ok'),
    POST: async () => { state.passed++; return Response.json({ url: 'https://sourcelibrary.org/auth/verify-request' }); },
  },
}));
vi.mock('@/lib/rate-limit', () => ({
  getClientIp: () => '203.0.113.7',
  checkRateLimitShared: async () => ({ allowed: state.allowed, retryAfter: 60 }),
}));
vi.mock('@/lib/turnstile', () => ({
  TURNSTILE_FIELD: 'cf-turnstile-response',
  turnstileEnabled: () => state.turnstile,
  verifyTurnstile: async () => state.verify,
}));
vi.mock('@/lib/mongodb-client', () => ({
  default: Promise.resolve({
    db: () => ({
      collection: () => ({
        findOne: async (q: { email: string }) => {
          if (state.dbThrows) throw new Error('down');
          return state.users.includes(q.email) ? { _id: 1 } : null;
        },
      }),
    }),
  }),
}));

import { POST } from '@/app/api/auth/[...nextauth]/route';
import { refusalOf } from '@/lib/signin-refusal';

function send(email: string) {
  return POST(new NextRequest('https://sourcelibrary.org/api/auth/signin/nodemailer', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ email, csrfToken: 'x' }).toString(),
  }));
}

/** What next-auth/react's signIn(..., { redirect: false }) returns for this response (react.js). */
async function asClient(res: Response) {
  const data = await res.json();
  const error = new URL(data.url).searchParams.get('error') ?? undefined;
  return { error, status: res.status, ok: res.ok };
}

beforeEach(() => { Object.assign(state, { allowed: true, turnstile: false, verify: true, users: [], dbThrows: false, passed: 0 }); });

describe('magic-link guard refusals', () => {
  it('a new account at a throwaway inbox is refused with a code the form can read', async () => {
    const r = await asClient(await send('bot1@mailinator.com'));
    expect(r.status).toBe(400);
    expect(refusalOf(r)).toBe('DisposableEmail');
    expect(state.passed).toBe(0);
  });

  it('an existing account at a throwaway inbox still gets its link', async () => {
    state.users = ['old.reader@yopmail.com'];
    const res = await send('Old.Reader@yopmail.com');
    expect(res.status).toBe(200);
    expect(state.passed).toBe(1);
  });

  it('a database error lets the request through', async () => {
    state.dbThrows = true;
    expect((await send('bot1@mailinator.com')).status).toBe(200);
  });

  it('the rate limit and a failed verification carry their codes too', async () => {
    state.allowed = false;
    const limited = await asClient(await send('reader@example.org'));
    expect(limited.status).toBe(429);
    expect(refusalOf(limited)).toBe('RateLimited');

    Object.assign(state, { allowed: true, turnstile: true, verify: false });
    const unverified = await asClient(await send('reader@example.org'));
    expect(unverified.status).toBe(403);
    expect(refusalOf(unverified)).toBe('VerificationFailed');
  });

  it('a throwaway address is refused before the rate limit is charged', async () => {
    state.allowed = false;
    expect(refusalOf(await asClient(await send('bot1@mailinator.com')))).toBe('DisposableEmail');
  });

  it('an ordinary address passes to NextAuth, and a NextAuth error is not read as ours', async () => {
    expect((await send('reader@example.org')).status).toBe(200);
    expect(state.passed).toBe(1);
    expect(refusalOf({ error: 'Configuration', status: 200 })).toBeNull();
  });
});
