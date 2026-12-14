/**
 * POST /api/decode, staff-only passage match (#2208): signed-in staff get `passage_match`; anonymous,
 * reader and a failing session lookup get the unchanged response, and the matcher is never called.
 */
import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest';

const session = vi.fn<() => Promise<unknown>>();
const finder = vi.fn(async () => ({ ours: true, book_id: 'b1', page_number: 7, containment: 0.9, short_url: 'https://sourcelibrary.org/q/abc', doi: '10.5281/zenodo.1', edition_date: '2026-01-02' }));

vi.mock('@/lib/rate-limit', () => ({
  checkRateLimitShared: async () => ({ allowed: true as const }),
  getClientIp: () => '203.0.113.9',
}));
vi.mock('@/lib/mongodb', () => ({ getReadDb: async () => ({}) }));
vi.mock('@/lib/auth', () => ({ auth: () => session(), ROLE_LEVEL: { reader: 0, contributor: 1, editor: 2, admin: 3, superadmin: 4 } }));
vi.mock('@/lib/passage-source', () => ({ findPassageSource: (...a: unknown[]) => finder(...(a as [])) }));

type Handler = (r: Request) => Promise<Response>;
let POST: Handler;
const TEXT = 'The salts are drawn from the ashes. Then they are dissolved in rain water. The water is filtered and boiled away.';
const post = () =>
  POST(new Request('https://sourcelibrary.org/api/decode', { method: 'POST', body: JSON.stringify({ text: TEXT }), headers: { 'content-type': 'application/json' } }));

beforeAll(async () => {
  process.env.PROVENANCE_SECRET_KEY = 'route-test-key';
  ({ POST } = (await import('@/app/api/decode/route')) as unknown as { POST: Handler });
});
beforeEach(() => { finder.mockClear(); session.mockReset(); });

describe('POST /api/decode passage_match', () => {
  it('gives staff the passage match', async () => {
    session.mockResolvedValue({ user: { email: 's@x.org', role: 'editor' } });
    const body = await (await post()).json();
    expect(body.passage_match).toMatchObject({ ours: true, page_number: 7, doi: '10.5281/zenodo.1' });
    expect(body.status).toBe('none');
  });

  it('gives anonymous callers exactly the mark-only response', async () => {
    session.mockResolvedValue(null);
    const body = await (await post()).json();
    expect(Object.keys(body).sort()).toEqual(['books', 'books_sharing_code', 'edition', 'message', 'signed_reference', 'status', 'zero_width']);
    expect(finder).not.toHaveBeenCalled();
  });

  it('gives signed-in non-staff the same, and never runs the matcher', async () => {
    session.mockResolvedValue({ user: { email: 'r@x.org', role: 'reader' } });
    const body = await (await post()).json();
    expect('passage_match' in body).toBe(false);
    expect(finder).not.toHaveBeenCalled();
  });

  it('treats a failing session lookup as not staff', async () => {
    session.mockRejectedValue(new Error('no request scope'));
    const res = await post();
    expect(res.status).toBe(200);
    expect('passage_match' in (await res.json())).toBe(false);
    expect(finder).not.toHaveBeenCalled();
  });

  it('keeps the mark answer when the matcher fails for staff', async () => {
    session.mockResolvedValue({ user: { role: 'admin' } });
    finder.mockRejectedValueOnce(new Error('atlas down'));
    const body = await (await post()).json();
    expect(body.status).toBe('none');
    expect(body.passage_match).toEqual({ unavailable: true });
  });
});
