import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

/**
 * A `Referer` header is forgeable on the bare apex. A tenant context mined from it
 * (x-tenant-source: referer) must not lift the free-sample wall or the reader-page
 * budget on /api/pages/[id] and /api/pages/batch; only the real partner subdomain
 * (and the explicit path sources) keep the exemption.
 */
const seen = vi.hoisted(() => ({ gate: [] as unknown[], meter: [] as unknown[] }));

vi.mock('@/lib/hunt-payloads', () => ({ primeHuntPayloads: async () => {} }));
vi.mock('@/lib/mongodb', () => ({
  getDb: async () => ({
    collection: () => ({
      findOne: async () => ({ id: 'p1', book_id: 'b1', page_number: 40 }),
      find: () => ({ toArray: async () => [{ id: 'p1', book_id: 'b1', page_number: 40 }] }),
    }),
  }),
}));
vi.mock('@/lib/tenant-page-scope', () => ({ findUntaggedPagesOfTenantBooks: async () => [] }));
vi.mock('@/lib/english-original-text', () => ({ serveEnglishOriginalPages: async (_d: unknown, p: unknown) => p }));
vi.mock('@/lib/provenance', () => ({ markPageForReader: (p: unknown) => p, stripProvenanceMarks: (p: unknown) => p }));
vi.mock('@/lib/page-master-fields', () => ({
  isInternalPageCaller: async () => false,
  forCaller: (p: unknown) => p,
  storedFormRefused: () => false,
}));
vi.mock('@/lib/metered-gate', () => ({
  gatePagesForRequest: async (_d: unknown, _r: unknown, pages: unknown, opts: unknown) => { seen.gate.push(opts); return pages; },
}));
vi.mock('@/lib/pages-api-meter', () => ({
  checkPagesApiBudget: async (_r: unknown, opts: unknown) => { seen.meter.push(opts); return { overBudget: false }; },
  recordPagesApi: () => {},
  pagesWithText: () => 0,
  pagesApiOverBudgetBody: () => ({}),
}));
vi.mock('@/lib/partner-access', () => ({ isScriptOnPartnerPages: async () => false, SURFACE_REFUSED_RESPONSE: '' }));
vi.mock('@/lib/suspected-pool', () => ({ poolRefFor: () => null }));
vi.mock('@/lib/citation-token', () => ({ verifyCitationToken: () => false }));
vi.mock('@/lib/reader-text-layer', () => ({
  takeReaderTextLayers: async (_d: unknown, pages: unknown) => ({ pages, layers: new Map() }),
  applyReaderTextLayer: (p: unknown) => p,
}));
vi.mock('@/lib/free-preview', () => ({ meteredReaderEnabled: () => true }));
vi.mock('@/lib/auth-helpers', () => ({ withAuth: (_o: unknown, h: unknown) => h, withAdminAuth: (h: unknown) => h }));
vi.mock('@/lib/audit-logger', () => ({ logAuditEvent: async () => {} }));
vi.mock('@/lib/page-revisions', () => ({ createRevision: async () => {} }));
vi.mock('@/lib/correction-events', () => ({ recordCorrectionEvent: async () => {} }));
vi.mock('@/lib/withdraw-page-vectors', () => ({ withdrawPageVectors: async () => {} }));
vi.mock('@/lib/translate-write', () => ({ CLEAR_STALE_UNSET: {} }));

import { GET } from '@/app/api/pages/[id]/route';
import { POST } from '@/app/api/pages/batch/route';

const hdr = (source?: string): Record<string, string> => ({
  'content-type': 'application/json',
  ...(source ? { 'x-tenant-id': 't-bph', 'x-tenant-slug': 'bph', 'x-tenant-source': source } : {}),
});
const getReq = (source?: string) => new NextRequest('https://sourcelibrary.org/api/pages/p1', { headers: hdr(source) });
const postReq = (source?: string) =>
  new NextRequest('https://sourcelibrary.org/api/pages/batch', { method: 'POST', headers: hdr(source), body: JSON.stringify({ ids: ['p1'] }) });
const ctx = { params: Promise.resolve({ id: 'p1' }) };

beforeEach(() => { seen.gate = []; seen.meter = []; });

describe.each([
  ['GET /api/pages/[id]', async (s?: string) => { await GET(getReq(s), ctx); }],
  ['POST /api/pages/batch', async (s?: string) => { await POST(postReq(s)); }],
])('%s', (_name, call) => {
  it('referer-sourced tenant: wall and budget apply (no exemption)', async () => {
    await call('referer');
    expect(seen.gate[0]).toMatchObject({ exempt: false });
    expect(seen.meter[0]).toMatchObject({ exempt: false });
  });
  it('subdomain-sourced tenant: still exempt', async () => {
    await call('subdomain');
    expect(seen.gate[0]).toMatchObject({ exempt: true });
    expect(seen.meter[0]).toMatchObject({ exempt: true });
  });
  it('no tenant context (bare apex): wall and budget apply', async () => {
    await call(undefined);
    expect(seen.gate[0]).toMatchObject({ exempt: false });
    expect(seen.meter[0]).toMatchObject({ exempt: false });
  });
});
