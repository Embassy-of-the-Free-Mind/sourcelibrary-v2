import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * Three routes that take a write from anyone, with no sign-in (ops #31):
 *
 *   POST /api/review/submit               one volunteer judgment
 *   POST /api/contribute/wikipedia/event  one playbook state change
 *   POST /api/annotations/[id]/upvote     a vote toggle
 *
 * The first two stored a free-form `detail` of any size, as often as a caller
 * liked. The third took the voter's identity from the request body, so one
 * caller could cast any number of votes. The real route modules are exercised;
 * the limiter, Postgres and Mongo are faked.
 *
 * Negative controls, run by hand when this was written: without the
 * guardPublicSubmission call the 429 cases go red; without the size check the
 * "refuses an oversized detail" cases go red; with `body.user_id` honoured
 * again the upvote case counts two votes.
 */

let denied = false;
vi.mock('@/lib/rate-limit', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/rate-limit')>();
  return {
    ...actual,
    checkRateLimitShared: vi.fn(async () =>
      denied ? { allowed: false as const, retryAfter: 900 } : { allowed: true as const },
    ),
  };
});

const rows: Array<Record<string, unknown>> = [];
vi.mock('@/lib/supabase', () => ({
  supabaseAdmin: {
    from: () => ({
      insert: async (row: Record<string, unknown>) => {
        rows.push(row);
        return { error: null };
      },
    }),
  },
}));

const annotation = { id: 'ann-1', upvotes: 0, upvoted_by: [] as string[] };
vi.mock('@/lib/mongodb', () => {
  const db = {
    collection: () => ({
      findOne: async () => ({ ...annotation, upvoted_by: [...annotation.upvoted_by] }),
      updateOne: async (_q: unknown, u: { $inc: { upvotes: number }; $push?: { upvoted_by: string }; $pull?: { upvoted_by: string } }) => {
        annotation.upvotes += u.$inc.upvotes;
        if (u.$push) annotation.upvoted_by.push(u.$push.upvoted_by);
        if (u.$pull) annotation.upvoted_by = annotation.upvoted_by.filter((v) => v !== u.$pull!.upvoted_by);
        return { matchedCount: 1 };
      },
    }),
  };
  return { getDb: async () => db, getReadDb: async () => db };
});

const VOLUNTEER = '3f2b8c1e-5d4a-4b6f-9a7e-1c2d3e4f5a6b';
// What a request looks like behind the CDN: the peer is an edge node, the reader is in cf-connecting-ip.
const from = (ip: string) => ({ 'content-type': 'application/json', 'cf-connecting-ip': ip, 'x-forwarded-for': '172.68.1.1' });

async function call(load: () => Promise<Record<string, unknown>>, body: unknown, ip = '203.0.113.9', params: Record<string, string> = {}) {
  const { NextRequest } = await import('next/server');
  const POST = (await load()).POST as (req: Request, ctx: unknown) => Promise<Response>;
  return POST(
    new NextRequest('https://sourcelibrary.org/api/x', { method: 'POST', headers: from(ip), body: JSON.stringify(body) }),
    { params: Promise.resolve(params) },
  );
}

const INBOXES = [
  {
    name: 'POST /api/review/submit',
    limiter: 'review-submit',
    load: () => import('@/app/api/review/submit/route') as Promise<Record<string, unknown>>,
    body: { queue: 'scan-quality', item_id: 'page-1', note: 'The gutter is cut off.', volunteer_id: VOLUNTEER },
    // A full review-shift detail: twelve findings at their clipped maximum.
    honestDetail: {
      via: 'mcp-shift',
      assistant_findings: Array.from({ length: 12 }, () => ({ layer: 'translation', quote: 'q'.repeat(300), problem: 'p'.repeat(500), user_agreed: true })),
    },
    tooBig: { blob: 'x'.repeat(40_000) },
  },
  {
    name: 'POST /api/contribute/wikipedia/event',
    limiter: 'wikipedia-event',
    load: () => import('@/app/api/contribute/wikipedia/event/route') as Promise<Record<string, unknown>>,
    body: { item_id: 'some-article', event: 'claimed', volunteer_id: VOLUNTEER },
    honestDetail: { note: 'Posted on the talk page.' },
    tooBig: { blob: 'x'.repeat(3_000) },
  },
];

beforeEach(() => {
  denied = false;
  rows.length = 0;
  annotation.upvotes = 0;
  annotation.upvoted_by = [];
});

describe.each(INBOXES)('$name', (r) => {
  it('stores a submission under the limit', async () => {
    const res = await call(r.load, r.body);
    expect(res.status).toBe(200);
    expect(rows).toHaveLength(1);
  });

  it('answers 429 once the limit is hit, and stores nothing', async () => {
    denied = true;
    const res = await call(r.load, r.body);
    expect(res.status).toBe(429);
    expect(res.headers.get('Retry-After')).toBe('900');
    expect(rows).toEqual([]);
  });

  it('counts against the reader\'s own address under its own limiter name', async () => {
    const { checkRateLimitShared } = await import('@/lib/rate-limit');
    vi.mocked(checkRateLimitShared).mockClear();
    await call(r.load, r.body, '198.51.100.7');
    expect(checkRateLimitShared).toHaveBeenCalledWith(expect.objectContaining({ name: r.limiter }), '198.51.100.7');
  });

  it('stores the largest detail an honest client sends', async () => {
    const res = await call(r.load, { ...r.body, detail: r.honestDetail });
    expect(res.status).toBe(200);
    expect(rows[0].detail).toEqual(r.honestDetail);
  });

  it('refuses an oversized detail, and stores nothing', async () => {
    const res = await call(r.load, { ...r.body, detail: r.tooBig });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'detail too large' });
    expect(rows).toEqual([]);
  });
});

describe('POST /api/annotations/[id]/upvote', () => {
  const load = () => import('@/app/api/annotations/[id]/upvote/route') as Promise<Record<string, unknown>>;
  const vote = (body: unknown, ip: string) => call(load, body, ip, { id: 'ann-1' });

  it('one address is one voter, whatever name the body claims', async () => {
    await vote({ user_id: 'invented-1' }, '203.0.113.9');
    expect(annotation.upvoted_by).toHaveLength(1);
    expect(annotation.upvoted_by).not.toContain('invented-1');
    // A second call from the same address is the same voter taking the vote back.
    await vote({ user_id: 'invented-2' }, '203.0.113.9');
    expect(annotation.upvoted_by).toEqual([]);
    expect(annotation.upvotes).toBe(0);
  });

  it('two addresses are two voters', async () => {
    await vote({}, '203.0.113.9');
    await vote({}, '198.51.100.7');
    expect(annotation.upvoted_by).toHaveLength(2);
    expect(annotation.upvotes).toBe(2);
  });
});
