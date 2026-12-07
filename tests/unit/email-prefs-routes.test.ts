import { describe, it, expect, beforeEach, vi } from 'vitest';
import { NextRequest } from 'next/server';

/**
 * The two routes that write users.email_prefs (#77 item 4), called as handlers
 * with the database, the session and Resend stubbed.
 * - /api/email/unsubscribe: a bad token writes nothing; a good one writes
 *   digest:false for the account in the token and for no other.
 * - /api/me/email-prefs: no session is a 401; the account written is the
 *   session's, never one named in the body; turning ON is refused (and nothing
 *   is saved) when Resend does not confirm, because the daily job would
 *   otherwise turn it back off.
 */
const calls: Array<{ op: string; filter: any; update?: any }> = [];
let sessionValue: any = null;
let resendOk = true;
const afterFns: Array<() => unknown> = [];

vi.mock('@/lib/mongodb', () => ({
  getDb: async () => ({
    collection: () => ({
      findOne: async (filter: any) => { calls.push({ op: 'findOne', filter }); return { email_prefs: { digest: false } }; },
      updateOne: async (filter: any, update: any) => { calls.push({ op: 'updateOne', filter, update }); return { modifiedCount: 1 }; },
      findOneAndUpdate: async (filter: any, update: any) => { calls.push({ op: 'findOneAndUpdate', filter, update }); return { email: 'Reader@Example.org' }; },
    }),
  }),
}));
vi.mock('@/lib/auth', () => ({ auth: async () => sessionValue }));
vi.mock('next/server', async (orig) => ({ ...(await orig<typeof import('next/server')>()), after: (fn: () => unknown) => { afterFns.push(fn); } }));

const A = '64b7f0c2a1b2c3d4e5f60718';
const B = '64b7f0c2a1b2c3d4e5f60719';

beforeEach(() => {
  calls.length = 0;
  afterFns.length = 0;
  sessionValue = null;
  resendOk = true;
  process.env.AUTH_SECRET = 'test-secret-for-email-prefs-routes';
  process.env.RESEND_API_KEY = 'test-key';
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (!resendOk) return new Response('{}', { status: 500 });
    if (String(url).endsWith('/audiences')) return new Response(JSON.stringify({ data: [{ id: 'aud1' }] }), { status: 200 });
    return new Response(JSON.stringify({ ok: true, method: init?.method }), { status: 200 });
  }));
  vi.useFakeTimers({ shouldAdvanceTime: true, advanceTimeDelta: 600 });
});

describe('POST /api/email/unsubscribe', () => {
  it('refuses a token minted for another account and writes nothing', async () => {
    const { mintUnsubscribeToken } = await import('@/lib/email-prefs');
    const { POST } = await import('@/app/api/email/unsubscribe/route');
    const res = await POST(new NextRequest(`https://sourcelibrary.org/api/email/unsubscribe?u=${A}&t=${mintUnsubscribeToken(B)}`, { method: 'POST' }));
    expect(res.status).toBe(400);
    expect(calls).toHaveLength(0);
  });

  it('writes digest:false for the account in the token', async () => {
    const { mintUnsubscribeToken } = await import('@/lib/email-prefs');
    const { POST } = await import('@/app/api/email/unsubscribe/route');
    const res = await POST(new NextRequest(`https://sourcelibrary.org/api/email/unsubscribe?u=${A}&t=${mintUnsubscribeToken(A)}`, { method: 'POST' }));
    expect(res.status).toBe(200);
    expect(calls).toHaveLength(1);
    expect(String(calls[0].filter._id)).toBe(A);
    expect(calls[0].update.$set.email_prefs.digest).toBe(false);
    expect(calls[0].update.$set.email_prefs.source).toBe('unsubscribe-link');
    expect(afterFns).toHaveLength(1); // the Resend push, after the response
  });
});

describe('/api/me/email-prefs', () => {
  const post = (body: unknown) => new NextRequest('https://sourcelibrary.org/api/me/email-prefs', { method: 'POST', body: JSON.stringify(body) });

  it('is a 401 without a session', async () => {
    const { POST, GET } = await import('@/app/api/me/email-prefs/route');
    expect((await POST(post({ digest: false }))).status).toBe(401);
    expect((await GET()).status).toBe(401);
    expect(calls).toHaveLength(0);
  });

  it('writes the session account, ignoring any id in the body', async () => {
    sessionValue = { user: { id: A, email: 'reader@example.org' } };
    const { POST } = await import('@/app/api/me/email-prefs/route');
    const res = await POST(post({ digest: false, id: B, _id: B, user_id: B }));
    expect(res.status).toBe(200);
    expect(calls).toHaveLength(1);
    expect(String(calls[0].filter._id)).toBe(A);
    expect(calls[0].update.$set).toEqual({ email_prefs: { digest: false, updated_at: expect.any(Date), source: 'account' } });
  });

  it('rejects a body without a boolean and writes nothing', async () => {
    sessionValue = { user: { id: A, email: 'reader@example.org' } };
    const { POST } = await import('@/app/api/me/email-prefs/route');
    expect((await POST(post({}))).status).toBe(400);
    expect((await POST(post({ digest: 'off' }))).status).toBe(400);
    expect(calls).toHaveLength(0);
  });

  it('does not save ON when Resend does not confirm', async () => {
    sessionValue = { user: { id: A, email: 'reader@example.org' } };
    resendOk = false;
    const { POST } = await import('@/app/api/me/email-prefs/route');
    const res = await POST(post({ digest: true }));
    expect(res.status).toBe(502);
    expect(calls).toHaveLength(0);
  });

  it('saves ON after clearing the Resend flag', async () => {
    sessionValue = { user: { id: A, email: 'reader@example.org' } };
    const { POST } = await import('@/app/api/me/email-prefs/route');
    const res = await POST(post({ digest: true }));
    expect(res.status).toBe(200);
    const patch = (fetch as any).mock.calls.find((c: any[]) => c[1]?.method === 'PATCH');
    expect(patch[0]).toContain('/audiences/aud1/contacts/reader%40example.org');
    expect(JSON.parse(patch[1].body)).toEqual({ unsubscribed: false });
    expect(calls[0].update.$set.email_prefs.digest).toBe(true);
  });

  it('GET reports the stored preference', async () => {
    sessionValue = { user: { id: A, email: 'reader@example.org' } };
    const { GET } = await import('@/app/api/me/email-prefs/route');
    expect(await (await GET()).json()).toEqual({ digest: false });
  });
});
