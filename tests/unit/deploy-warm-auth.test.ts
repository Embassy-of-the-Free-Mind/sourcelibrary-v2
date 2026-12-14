import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * POST /api/deploy-warm revalidates pages and re-warms the site, so only a
 * caller holding the cron secret may start it. It used to admit any request
 * that carried an `x-vercel-signature` header, whatever its value.
 *
 * The refusals are checked on the real route module. Admission is checked by
 * the handler getting past the gate: with the database faked to throw, it
 * carries on and answers 200 with its own report (the fetches are stubbed).
 */

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/mongodb', () => ({
  getDb: vi.fn(async () => {
    throw new Error('no database in tests');
  }),
}));
vi.mock('@/lib/cloudflare-cache', () => ({ purgeCloudflareUrls: vi.fn(async () => ({ purged: 0 })) }));

async function post(headers: Record<string, string>) {
  const { POST } = await import('@/app/api/deploy-warm/route');
  const { NextRequest } = await import('next/server');
  return POST(new NextRequest('https://sourcelibrary.org/api/deploy-warm?check', { method: 'POST', headers }));
}

describe('POST /api/deploy-warm admits the cron secret and nothing else', () => {
  beforeEach(() => {
    vi.unstubAllEnvs();
    vi.stubEnv('CRON_SECRET', 'test-cron-secret');
    vi.stubGlobal('fetch', vi.fn(async () => new Response('ok', { status: 200 })));
  });

  it('refuses a caller with no credentials', async () => {
    expect((await post({})).status).toBe(401);
  });

  it('refuses a caller that only names a Vercel signature header', async () => {
    expect((await post({ 'x-vercel-signature': 'anything' })).status).toBe(401);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('refuses a wrong bearer', async () => {
    expect((await post({ authorization: 'Bearer wrong' })).status).toBe(401);
  });

  it('refuses everyone in production when the secret is unset', async () => {
    vi.stubEnv('CRON_SECRET', '');
    vi.stubEnv('NODE_ENV', 'production');
    const res = await post({ 'x-vercel-signature': 'anything' });
    expect(res.status).toBe(500);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('admits the cron secret', async () => {
    const res = await post({ authorization: 'Bearer test-cron-secret' });
    expect(res.status).toBe(200);
    expect(fetch).toHaveBeenCalled();
  });
});
