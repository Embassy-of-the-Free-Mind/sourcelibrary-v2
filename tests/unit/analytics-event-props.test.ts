import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// /api/analytics/event drops any prop key not on its allowlist. That is the
// right default (the route is public and unauthenticated), but it fails
// SILENTLY: the client fires, the request 200s, and the field simply is not
// there when someone later queries for it.
//
// #3399 was the cost of that. `share` was reported at 37 events in 30 days,
// which read as "readers don't share" — when in fact two live share surfaces
// emitted nothing at all and the book page had no share control. The fix adds a
// `surface` prop so an undifferentiated share count can never again hide a
// surface that simply is not wired up. If `surface` falls off the allowlist,
// that diagnosis capability disappears without any error.
//
// These tests exercise the real route handler and assert on the document it
// actually writes — not on the shape of the source. Deleting the allowlist
// entry makes them fail; so does breaking sanitizeProps.

const inserted: Record<string, unknown>[] = [];

vi.mock('@/lib/mongodb', () => ({
  getDb: vi.fn(async () => ({
    collection: () => ({
      insertOne: async (doc: Record<string, unknown>) => {
        inserted.push(doc);
        return { insertedId: 'test' };
      },
    }),
  })),
}));

function post(body: unknown) {
  return new Request('https://sourcelibrary.org/api/analytics/event', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  }) as any;
}

beforeEach(() => { inserted.length = 0; });
afterEach(() => { vi.clearAllMocks(); });

describe('/api/analytics/event prop allowlist', () => {
  it('persists `surface` on a share event', async () => {
    const { POST } = await import('@/app/api/analytics/event/route');
    const res = await POST(post({
      event: 'share',
      props: { channel: 'twitter', surface: 'gallery_image', url: 'https://sourcelibrary.org/gallery/image/x' },
    }));

    expect(res.status).toBe(200);
    expect(inserted).toHaveLength(1);
    expect(inserted[0].event).toBe('share');
    expect(inserted[0].surface).toBe('gallery_image');
    expect(inserted[0].channel).toBe('twitter');
  });

  it('still drops keys that are not on the allowlist', async () => {
    const { POST } = await import('@/app/api/analytics/event/route');
    await POST(post({
      event: 'share',
      props: { channel: 'link', surface: 'book', notAllowed: 'should-vanish' },
    }));

    expect(inserted[0].surface).toBe('book');
    expect(inserted[0]).not.toHaveProperty('notAllowed');
  });

  it('persists every welcome_save field flag, including hasLanguage', async () => {
    // Each field on the welcome form contributes a flag here. A new field whose
    // flag is not allowlisted looks fine at the call site and is simply missing
    // from the data later — so the flags are asserted as a SET, and adding a
    // form field without its flag should fail this rather than ship silently.
    const { POST } = await import('@/app/api/analytics/event/route');
    await POST(post({
      event: 'welcome_save',
      props: { source: 'gate', hasName: true, hasAbout: true, hasHelp: false, hasLanguage: true },
    }));

    expect(inserted).toHaveLength(1);
    const doc = inserted[0];
    expect(doc.hasName).toBe(true);
    expect(doc.hasAbout).toBe(true);
    // false must survive too — "left it blank" is the answer we most want to count.
    expect(doc.hasHelp).toBe(false);
    expect(doc.hasLanguage).toBe(true);
  });

  it('stores engaged_time with the path, route, time and device, and no address or user agent', async () => {
    const { POST } = await import('@/app/api/analytics/event/route');
    const req = new Request('https://sourcelibrary.org/api/analytics/event', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'user-agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1',
        'x-forwarded-for': '203.0.113.9',
      },
      body: JSON.stringify({ event: 'engaged_time', props: { path: '/book/agrippa-1533?x=1', ms: 42_000, title: 'dropped' } }),
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
    }) as any;
    const res = await POST(req);

    expect(res.status).toBe(200);
    expect(inserted).toHaveLength(1);
    const doc = inserted[0];
    expect(doc).toMatchObject({
      event: 'engaged_time', path: '/book/agrippa-1533', route: '/book/:id', ms: 42_000, device: 'phone', traffic_class: 'human',
    });
    // The key is there (null in this test: the mocked database holds no salt), so a visit's rows can be summed.
    expect(doc).toHaveProperty('visit_key');
    expect(doc).not.toHaveProperty('ip');
    expect(doc).not.toHaveProperty('user_agent');
    expect(doc).not.toHaveProperty('title');
  });

  it('drops engaged_time from a crawler, and one with no usable time', async () => {
    const { POST } = await import('@/app/api/analytics/event/route');
    const bot = new Request('https://sourcelibrary.org/api/analytics/event', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'user-agent': 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)' },
      body: JSON.stringify({ event: 'engaged_time', props: { path: '/', ms: 42_000 } }),
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
    }) as any;
    expect((await POST(bot)).status).toBe(200);
    expect((await POST(post({ event: 'engaged_time', props: { path: '/', ms: 200 } }))).status).toBe(200);
    expect(inserted).toHaveLength(0);
  });

  it('rejects an event name that is not allowlisted', async () => {
    const { POST } = await import('@/app/api/analytics/event/route');
    const res = await POST(post({ event: 'not_a_real_event', props: { surface: 'book' } }));

    expect(res.status).toBe(400);
    expect(inserted).toHaveLength(0);
  });

  describe('several events in one request (#1802)', () => {
    // Safari sends no client hints, so it does not read as a forged Chrome.
    const UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1';
    const req = (body: unknown) => new Request('https://sourcelibrary.org/api/analytics/event', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'user-agent': UA, 'x-forwarded-for': '203.0.113.7' },
      body: JSON.stringify(body),
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
    }) as any;
    const measures = [
      { event: 'web_vitals', props: { route: '/', device: 'phone', referred: false, softNavs: 0, lcp: 1200, cls: 0.01, inp: 80 } },
      { event: 'scroll_depth', props: { route: '/', device: 'phone', referred: false, depth: 60 } },
      { event: 'engaged_time', props: { path: '/', ms: 42_000 } },
    ];
    // Timestamps and the visit key differ between calls; everything else must match.
    const strip = (d: Record<string, unknown>) => {
      const { timestamp: _t, created_at: _c, ...rest } = d;
      return rest;
    };

    it('writes the same rows as one request per event', async () => {
      const { POST } = await import('@/app/api/analytics/event/route');
      for (const m of measures) await POST(req(m));
      const single = inserted.splice(0).map(strip);
      const res = await POST(req({ events: measures }));
      expect(res.status).toBe(200);
      expect(single).toHaveLength(3);
      expect(inserted.map(strip)).toEqual(single);
    });

    it('skips an unknown event in a batch and keeps the rest', async () => {
      const { POST } = await import('@/app/api/analytics/event/route');
      const res = await POST(req({ events: [{ event: 'not_a_real_event' }, measures[2], null] }));
      expect(res.status).toBe(200);
      expect(inserted.map((d) => d.event)).toEqual(['engaged_time']);
    });

    it('takes at most five events from one request', async () => {
      const { POST } = await import('@/app/api/analytics/event/route');
      await POST(req({ events: Array.from({ length: 8 }, () => measures[2]) }));
      expect(inserted).toHaveLength(5);
    });
  });
});
