import { describe, it, expect, vi, beforeEach } from 'vitest';

// What POST /api/errors stores since #850. Before it, `ip` was the first x-forwarded-for
// entry in full (the one collection that contradicted "we do not store full IP addresses"
// on /privacy), and a row said nothing about the release or the kind of page.

const inserted: Record<string, unknown>[] = [];

vi.mock('@/lib/mongodb', () => ({
  getDb: vi.fn(async () => ({
    collection: (name: string) => ({
      insertOne: async (doc: Record<string, unknown>) => {
        if (name === 'application_errors') inserted.push(doc);
        return { insertedId: 'test' };
      },
      findOneAndUpdate: async () => null,
      findOne: async () => null,
      createIndex: async () => 'ok',
    }),
  })),
}));
vi.mock('@/lib/auth-helpers', () => ({ withAdminAuth: (h: unknown) => h }));

const INSTAGRAM = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/22B83 Instagram 355.0.0.31.71';

function report(body: Record<string, unknown>, headers: Record<string, string>) {
  return new Request('https://sourcelibrary.org/api/errors', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  }) as any;
}

beforeEach(() => {
  inserted.length = 0;
  process.env.VERCEL_GIT_COMMIT_SHA = '498ea15f6e53b8d936465a823059eaa283507ec2';
});

describe('POST /api/errors row fields', () => {
  it('stores the truncated address, the verdict, the release, the route and the browser', async () => {
    const { POST } = await import('@/app/api/errors/route');
    const res = await POST(report(
      { message: 'boom', source: 'window.onerror', url: 'https://sourcelibrary.org/book/agrippa-1533/page/12?x=1', userAgent: INSTAGRAM },
      { 'user-agent': INSTAGRAM, 'x-forwarded-for': '203.0.113.77, 172.70.1.1' },
    ));
    expect(res.status).toBe(200);
    expect(inserted).toHaveLength(1);
    expect(inserted[0]).toMatchObject({
      ip: '203.0.113.0',
      traffic_class: 'human',
      release: '498ea15f',
      route: '/book/:id/page/:n',
      device: 'phone', browser: 'Safari', os: 'iOS', in_app: 'Instagram',
    });
    expect(inserted[0]).toHaveProperty('visit_key');
    expect(JSON.stringify(inserted[0])).not.toContain('203.0.113.77');
  });

  it('tags a crawler instead of counting it as a reader', async () => {
    const { POST } = await import('@/app/api/errors/route');
    await POST(report(
      { message: 'boom', source: 'window.onerror', url: 'https://sourcelibrary.org/' },
      { 'user-agent': 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)', 'x-forwarded-for': '203.0.113.78' },
    ));
    expect(inserted[0].traffic_class).not.toBe('human');
  });

  it('stores no address, class or visit key on a report from our own server', async () => {
    const { POST } = await import('@/app/api/errors/route');
    await POST(report(
      { message: 'operation exceeded time limit', source: 'server_render', url: '/collections/kabbalah', userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36' },
      { 'user-agent': 'node', 'x-forwarded-for': '198.51.100.4' },
    ));
    const doc = inserted[0];
    expect(doc).not.toHaveProperty('ip');
    expect(doc).not.toHaveProperty('traffic_class');
    expect(doc).not.toHaveProperty('visit_key');
    expect(doc).toMatchObject({ route: '/collections/:id', release: '498ea15f', browser: 'Chrome 142', os: 'Windows', device: 'desktop' });
  });
});
