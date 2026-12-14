import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

/**
 * #1470 finding 3 / #1464 PR 2: the page API does not hand master-image fields to outside callers.
 * Real route modules (/api/pages/[id], /api/pages/batch and the /api/[tenant]/ twins) over an in-memory
 * Mongo that honours exclusion projections; only the session is mocked.
 *
 * Stripped for outsiders: fullres_master, enhanced_photo. Not yet (the reader's image chain and deep-zoom
 * viewer read them after every page turn): archived_photo, deepzoom. The last test pins that, so the
 * day they are stripped is a deliberate edit of this file.
 */

type Doc = Record<string, unknown>;
const store: Record<string, Doc[]> = {};
function matches(doc: Doc, filter: Doc): boolean {
  return Object.entries(filter).every(([k, cond]) => {
    const v = doc[k];
    if (cond && typeof cond === 'object' && '$in' in (cond as Doc)) return ((cond as Doc).$in as unknown[]).map(String).includes(String(v));
    if (cond && typeof cond === 'object') return true;
    return v === cond;
  });
}
function project(doc: Doc, opts?: { projection?: Record<string, number> }): Doc {
  const out = structuredClone(doc);
  for (const [k, v] of Object.entries(opts?.projection || {})) if (v === 0 && !k.includes('.')) delete out[k];
  return out;
}
const fakeDb = {
  collection: (name: string) => ({
    findOne: async (filter: Doc, opts?: { projection?: Record<string, number> }) => {
      const d = (store[name] || []).find((x) => matches(x, filter));
      return d ? project(d, opts) : null;
    },
    find: (filter: Doc = {}, opts?: { projection?: Record<string, number> }) => {
      const docs = (store[name] || []).filter((x) => matches(x, filter)).map((d) => project(d, opts));
      const c = { project: () => c, sort: () => c, limit: () => c, skip: () => c, maxTimeMS: () => c, toArray: async () => docs };
      return c;
    },
    countDocuments: async () => 0,
    insertOne: async () => ({}),
    aggregate: () => ({ toArray: async () => [] }),
  }),
};

const session = vi.hoisted(() => ({ user: null as null | { id: string; role?: string } }));
vi.mock('@/lib/mongodb', () => ({ getDb: async () => fakeDb, getReadDb: async () => fakeDb, default: Promise.resolve({ db: () => fakeDb }) }));
vi.mock('@/lib/auth', () => ({
  auth: vi.fn(async () => (session.user ? { user: session.user } : null)),
  ROLE_LEVEL: { reader: 1, contributor: 2, editor: 3, admin: 4, superadmin: 5 } as Record<string, number>,
}));
vi.mock('@/lib/tenant-context', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/tenant-context')>()),
  resolveTenantId: async (slug: string) => (slug === 'default' ? 'tenant-default' : null),
  getTenantContext: async () => null,
}));

import { GET as getPage } from '@/app/api/pages/[id]/route';
import { POST as postBatch } from '@/app/api/pages/batch/route';
import { GET as getTenantPage } from '@/app/api/[tenant]/pages/[id]/route';
import { POST as postTenantBatch } from '@/app/api/[tenant]/pages/batch/route';

const MASTER_ONLY = ['fullres_master', 'enhanced_photo'];
const URL_FULLRES = 'https://images.sourcelibrary.org/archive/b1/0002-master.tif';

beforeEach(() => {
  delete process.env.METERED_READER;
  process.env.CRON_SECRET = 'cron-secret-for-test';
  process.env.AUTH_SECRET ??= 'test-secret';
  session.user = null;
  store.books = [{ id: 'b1', slug: 'b1', title: 'Liber', language: 'Latin', visible: true, pages_count: 2 }];
  store.pages = [{
    id: 'p2', book_id: 'b1', page_number: 2, tenantId: 'tenant-default',
    ocr: { data: 'LATIN' }, translation: { data: 'ENGLISH' },
    archived_photo: 'https://images.sourcelibrary.org/archived/b1/2.jpg',
    enhanced_photo: 'https://images.sourcelibrary.org/archived/b1/2-enh.jpg',
    fullres_master: { url: URL_FULLRES, width: 8000 },
    deepzoom: { tileBase: 'https://images.sourcelibrary.org/deepzoom/p2' },
    detected_images: [{ bbox: [0, 0, 1, 1] }],
  }];
});

const ANON_CHROME = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36';
const req = (path: string, init: { method?: string; body?: unknown; headers?: Record<string, string> } = {}) =>
  new NextRequest(`https://sourcelibrary.org${path}`, {
    method: init.method || 'GET',
    headers: { 'user-agent': ANON_CHROME, ...(init.headers || {}) },
    ...(init.body ? { body: JSON.stringify(init.body) } : {}),
  });
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const tbctx = { params: Promise.resolve({ tenant: 'default' }) };
const tctx = (id: string) => ({ params: Promise.resolve({ tenant: 'default', id }) });

type Call = (headers?: Record<string, string>, full?: boolean) => Promise<Doc>;
const firstOf = async (res: Response) => ((await res.json()) as { pages: Doc[] }).pages[0];
const doors: Array<[string, Call]> = [
  ['GET /api/pages/[id]', async (h, full) => (await getPage(req(`/api/pages/p2${full ? '?full=true' : ''}`, { headers: h }), ctx('p2'))).json()],
  ['POST /api/pages/batch', async (h) => firstOf(await postBatch(req('/api/pages/batch', { method: 'POST', body: { ids: ['p2'] }, headers: h })))],
  ['GET /api/[tenant]/pages/[id]', async (h, full) => (await getTenantPage(req(`/api/default/pages/p2${full ? '?full=true' : ''}`, { headers: h }), tctx('p2'))).json()],
  ['POST /api/[tenant]/pages/batch', async (h) => firstOf(await postTenantBatch(req('/api/default/pages/batch', { method: 'POST', body: { ids: ['p2'] }, headers: h }), tbctx))],
];

describe.each(doors)('%s', (_name, call) => {
  it('gives an anonymous caller none of the stripped master fields', async () => {
    const body = await call();
    expect(body.id).toBe('p2');
    for (const f of MASTER_ONLY) expect(body, f).not.toHaveProperty(f);
    expect(JSON.stringify(body)).not.toContain(URL_FULLRES);
  });

  it('a verified internal caller (CRON_SECRET bearer) still gets them', async () => {
    const body = await call({ authorization: 'Bearer cron-secret-for-test' }, true);
    for (const f of MASTER_ONLY) expect(body, f).toHaveProperty(f);
  });

  it('an editor session still gets them; a plain reader session does not', async () => {
    session.user = { id: 'u1', role: 'editor' };
    expect(await call(undefined, true)).toHaveProperty('fullres_master');
    session.user = { id: 'u2', role: 'reader' };
    expect(await call(undefined, true)).not.toHaveProperty('fullres_master');
  });

  it('a wrong bearer token or a look-alike header proves nothing', async () => {
    const body = await call({ authorization: 'Bearer wrong', 'x-internal': '1', 'x-forwarded-for': '127.0.0.1' }, true);
    expect(body).not.toHaveProperty('fullres_master');
    expect(body).not.toHaveProperty('enhanced_photo');
  });
});

// An outsider's `?full=true` is refused, not answered in the default shape: an editor tab without the
// stored-form check would load that shape as the stored text and save it over the translation (#1470).
describe('?full=true from an outsider is refused', () => {
  const raw: Array<[string, (h?: Record<string, string>) => Promise<Response>]> = [
    ['GET /api/pages/[id]', (h) => getPage(req('/api/pages/p2?full=true', { headers: h }), ctx('p2'))],
    ['GET /api/[tenant]/pages/[id]', (h) => getTenantPage(req('/api/default/pages/p2?full=true', { headers: h }), tctx('p2'))],
  ];
  it.each(raw)('%s', async (_n, call) => {
    const anon = await call();
    expect(anon.status).toBe(403);
    expect(anon.headers.get('cache-control')).toContain('no-store');
    const body = (await anon.json()) as Doc;
    expect(Object.keys(body)).toEqual(['error']);

    session.user = { id: 'u2', role: 'reader' };
    expect((await call()).status).toBe(403);
    session.user = null;

    const internal = await call({ authorization: 'Bearer cron-secret-for-test' });
    expect(internal.status).toBe(200);
    expect(await internal.json()).toHaveProperty('detected_images');
  });

  it('a stored row that carries the marker key does not hand it to an outsider', async () => {
    const { withoutMasterFields } = await import('@/lib/page-master-fields');
    expect(withoutMasterFields({ id: 'p2', stored_form: true })).toEqual({ id: 'p2' });
  });
});

describe('what is deliberately not stripped yet', () => {
  it('archived_photo and deepzoom still reach the reader (its image chain and deep-zoom viewer read them)', async () => {
    const body = await doors[0][1]();
    expect(body).toHaveProperty('archived_photo');
    expect(body).toHaveProperty('deepzoom');
  });
});

// The read gate is the save's gate (#1470, review objection): whoever PATCH /api/pages/[id] accepts as an
// editor by tenant membership gets the stored form, and the answer says so.
describe('a tenant-membership editor (global role reader) is internal; others are not', () => {
  const asMember = (email: string, tenant = 'tenant-default') => {
    session.user = { id: email, role: 'reader', email } as { id: string; role?: string };
    return { 'x-tenant-id': tenant };
  };
  beforeEach(() => {
    store.memberships = [
      { email: 'ed@partner.org', tenantId: 'tenant-default', status: 'active', role: 'editor' },
      { email: 'rd@partner.org', tenantId: 'tenant-default', status: 'active', role: 'reader' },
      { email: 'other@partner.org', tenantId: 'tenant-other', status: 'active', role: 'editor' },
    ];
  });

  it.each(doors)('%s: editor member gets the stored form and the master fields', async (name, call) => {
    const body = await call(asMember('ed@partner.org'), true);
    expect(body).toHaveProperty('fullres_master');
    expect(body).toHaveProperty('enhanced_photo');
    if (name.startsWith('GET')) {
      expect(body.stored_form).toBe(true);
      expect(body).toHaveProperty('detected_images');
    }
  });

  it.each(doors)('%s: a member who is only a reader gets neither', async (name, call) => {
    const body = await call(asMember('rd@partner.org'), true);
    expect(body).not.toHaveProperty('fullres_master');
    expect(body).not.toHaveProperty('stored_form');
    expect(body).not.toHaveProperty('detected_images');
  });

  it.each(doors)('%s: an editor of a different tenant gets neither', async (name, call) => {
    const body = await call(asMember('other@partner.org'), true);
    expect(body).not.toHaveProperty('fullres_master');
    expect(body).not.toHaveProperty('stored_form');
  });
});

describe('the editor refuses a default-shaped answer', () => {
  it('isStoredFormResponse is true only for the marked stored form', async () => {
    const { isStoredFormResponse } = await import('@/lib/stored-form');
    expect(isStoredFormResponse({ id: 'p2', translation: { data: 'composed <note>markup</note>' } })).toBe(false);
    expect(isStoredFormResponse(null)).toBe(false);
    expect(isStoredFormResponse({ stored_form: 'true' })).toBe(false);
    expect(isStoredFormResponse({ stored_form: true })).toBe(true);
  });

  it('an outsider asking for full=true gets an answer that fails that check', async () => {
    const { isStoredFormResponse } = await import('@/lib/stored-form');
    session.user = { id: 'u2', role: 'reader' };
    const body = await doors[0][1](undefined, true);
    expect(isStoredFormResponse(body)).toBe(false);
    expect(isStoredFormResponse(await doors[0][1]({ authorization: 'Bearer cron-secret-for-test' }, true))).toBe(true);
  });
});
