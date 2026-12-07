import { describe, it, expect, vi, beforeEach } from 'vitest';

// What /api/track stores for a pageview since #850: the reader's first language, the
// width class of the window, and the device, browser and system, beside the campaign
// tags. The real route handler runs against a mocked database and the stored document
// is asserted, so dropping a field from the insert fails here.

const inserted: Record<string, unknown>[] = [];

vi.mock('@/lib/mongodb', () => ({
  getDb: vi.fn(async () => ({
    collection: (name: string) => ({
      insertOne: async (doc: Record<string, unknown>) => {
        if (name === 'analytics_pageviews') inserted.push(doc);
        return { insertedId: 'test' };
      },
      updateOne: async () => ({}),
      findOneAndUpdate: async () => null,
      findOne: async () => null,
      createIndex: async () => 'ok',
    }),
  })),
}));

const CHROME_ANDROID = 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Mobile Safari/537.36';

function pageview(properties: Record<string, unknown>, headers: Record<string, string> = {}) {
  return new Request('https://sourcelibrary.org/api/track', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'user-agent': CHROME_ANDROID,
      'sec-ch-ua': '"Chromium";v="142", "Google Chrome";v="142"',
      'sec-ch-ua-mobile': '?1',
      'sec-ch-ua-platform': '"Android"',
      ...headers,
    },
    body: JSON.stringify({ event: 'pageview', properties }),
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  }) as any;
}

async function stored(): Promise<Record<string, unknown>> {
  await vi.waitFor(() => expect(inserted).toHaveLength(1));
  return inserted[0];
}

beforeEach(() => { inserted.length = 0; });

describe('/api/track pageview fields', () => {
  it('stores language, width class, device, browser and system', async () => {
    const { POST } = await import('@/app/api/track/route');
    await POST(pageview(
      { path: '/book/fields-a', referrer: '', vw: 'xs' },
      { 'accept-language': 'es-MX,es;q=0.9,en;q=0.8', 'x-forwarded-for': '203.0.113.21' },
    ));
    expect(await stored()).toMatchObject({
      path: '/book/fields-a', lang: 'es', vw: 'xs', device: 'phone', browser: 'Chrome 142', os: 'Android',
      traffic_class: 'human',
    });
    expect(inserted[0]).not.toHaveProperty('in_app');
  });

  it('stores a null language when the header is absent, and no width that is not a class', async () => {
    const { POST } = await import('@/app/api/track/route');
    await POST(pageview({ path: '/book/fields-b', referrer: '', vw: 1280 }, { 'x-forwarded-for': '203.0.113.22' }));
    const doc = await stored();
    expect(doc.lang).toBeNull();
    expect(doc).not.toHaveProperty('vw');
  });

  it('keeps the campaign tag of an assistant arrival', async () => {
    const { POST } = await import('@/app/api/track/route');
    await POST(pageview(
      { path: '/book/fields-c', referrer: 'https://chatgpt.com/', search: '?utm_source=chatgpt.com' },
      { 'x-forwarded-for': '203.0.113.23' },
    ));
    const doc = await stored();
    expect(doc.utm).toEqual({ source: 'chatgpt.com' });
    expect(doc.referrer).toBe('chatgpt.com');
  });
});
