import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { ObjectId } from 'mongodb';
import { encode } from 'next-auth/jwt';
import { getTestDb, cleanDb } from '../setup';
import { SoftAuthenticator } from './helpers/soft-authenticator';

/**
 * The /api/passkeys/* routes (#1763) against an in-memory Mongo: the flag-off
 * rule (every route 404, no row written), the one-answer rule on sign-in, the
 * fresh-sign-in rule for adding, and that one account cannot see or remove
 * another's passkeys. Mail and the shared rate limiter are stubbed.
 */

vi.mock('@/lib/mongodb', async () => {
  const { getTestDb } = await import('../setup');
  return {
    getDb: vi.fn().mockImplementation(async () => getTestDb()),
    getReadDb: vi.fn().mockImplementation(async () => getTestDb()),
    connectToDatabase: vi.fn(),
    isConnectionError: vi.fn().mockReturnValue(false),
  };
});
const sent: Array<{ to: string; kind: string }> = [];
vi.mock('@/lib/passkey-email', () => ({
  sendPasskeyNotice: vi.fn(async (to: string, kind: string) => {
    sent.push({ to, kind });
  }),
}));
vi.mock('@/lib/rate-limit', () => ({
  checkRateLimitShared: vi.fn(async () => ({ allowed: true, remaining: 1, retryAfter: 0 })),
  getClientIp: vi.fn(() => '203.0.113.9'),
}));

import { GET as listRoute } from '@/app/api/passkeys/route';
import { DELETE as removeRoute } from '@/app/api/passkeys/[id]/route';
import { POST as regOptions } from '@/app/api/passkeys/register/options/route';
import { POST as regVerify } from '@/app/api/passkeys/register/verify/route';
import { POST as authOptions } from '@/app/api/passkeys/authenticate/options/route';
import { POST as authVerify } from '@/app/api/passkeys/authenticate/verify/route';
import { CHALLENGE_COOKIE, ensurePasskeyIndexes, PASSKEY_SIGNIN_FAILED } from '@/lib/passkeys';

const BASE = 'http://localhost:3000';
const ORIGIN = BASE;
const SECRET = 'test-secret-for-passkey-routes-only-0123456789';

async function seedUser(email: string) {
  const _id = new ObjectId();
  await getTestDb().collection('users').insertOne({ _id, email, name: 'Reader' });
  return { id: String(_id), email };
}

async function sessionCookie(user: { id: string; email: string }, authTime: number | null = Date.now()) {
  const token = await encode({
    token: { id: user.id, email: user.email, sub: user.id, ...(authTime !== null ? { authTime } : {}) },
    secret: SECRET,
    salt: 'authjs.session-token',
  });
  return `authjs.session-token=${token}`;
}

function req(path: string, init: { method?: string; cookies?: string[]; body?: unknown } = {}) {
  return new Request(`${BASE}${path}`, {
    method: init.method ?? 'POST',
    headers: {
      'content-type': 'application/json',
      'user-agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36',
      ...(init.cookies?.length ? { cookie: init.cookies.join('; ') } : {}),
    },
    ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
  });
}

function challengeCookieFrom(res: Response): string {
  const set = res.headers.get('set-cookie') || '';
  const m = set.match(new RegExp(`${CHALLENGE_COOKIE}=([^;]+)`));
  if (!m) throw new Error('no challenge cookie');
  expect(set).toMatch(/HttpOnly/i);
  expect(set).toMatch(/SameSite=strict/i);
  return `${CHALLENGE_COOKIE}=${m[1]}`;
}

async function addPasskeyVia(session: string) {
  const o = await regOptions(req('/api/passkeys/register/options', { cookies: [session] }));
  expect(o.status).toBe(200);
  const cc = challengeCookieFrom(o);
  const { options } = await o.json();
  const auth = new SoftAuthenticator();
  const v = await regVerify(req('/api/passkeys/register/verify', { cookies: [session, cc], body: { response: auth.register(options, ORIGIN) } }));
  expect(v.status).toBe(200);
  const { passkey } = await v.json();
  return { auth, passkey };
}

async function signInVia(auth: SoftAuthenticator) {
  const o = await authOptions(req('/api/passkeys/authenticate/options'));
  const cc = challengeCookieFrom(o);
  const { options } = await o.json();
  return authVerify(req('/api/passkeys/authenticate/verify', { cookies: [cc], body: { response: auth.assert(options.challenge, 'localhost', ORIGIN) } }));
}

const ENV_KEYS = ['PASSKEY_MODE', 'PASSKEY_ALLOWLIST', 'AUTH_SECRET'] as const;
const saved: Record<string, string | undefined> = {};

beforeEach(async () => {
  for (const k of ENV_KEYS) saved[k] = process.env[k];
  process.env.AUTH_SECRET = SECRET;
  process.env.PASSKEY_MODE = 'on';
  delete process.env.PASSKEY_ALLOWLIST;
  sent.length = 0;
  await cleanDb();
  await ensurePasskeyIndexes(getTestDb(), true);
});
afterEach(() => {
  for (const k of ENV_KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});

describe('flag off', () => {
  for (const mode of [undefined, 'off', 'yes', 'ON ']) {
    it(`PASSKEY_MODE=${JSON.stringify(mode)}: every route answers 404 and writes nothing`, async () => {
      if (mode === undefined) delete process.env.PASSKEY_MODE;
      else process.env.PASSKEY_MODE = mode;
      // 'ON ' trims to 'on': only that one is on.
      if (mode === 'ON ') return expect((await authOptions(req('/api/passkeys/authenticate/options'))).status).toBe(200);
      const alice = await seedUser('alice@example.org');
      const s = await sessionCookie(alice);
      const responses = await Promise.all([
        listRoute(req('/api/passkeys', { method: 'GET', cookies: [s] })),
        removeRoute(req(`/api/passkeys/${new ObjectId()}`, { method: 'DELETE', cookies: [s] }), { params: Promise.resolve({ id: String(new ObjectId()) }) }),
        regOptions(req('/api/passkeys/register/options', { cookies: [s] })),
        regVerify(req('/api/passkeys/register/verify', { cookies: [s], body: { response: {} } })),
        authOptions(req('/api/passkeys/authenticate/options')),
        authVerify(req('/api/passkeys/authenticate/verify', { body: { response: {} } })),
      ]);
      expect(responses.map((r) => r.status)).toEqual([404, 404, 404, 404, 404, 404]);
      for (const r of responses) expect(r.headers.get('set-cookie')).toBeNull();
      const names = (await getTestDb().listCollections().toArray()).map((c) => c.name);
      for (const n of ['passkeys', 'passkey_challenges']) {
        if (names.includes(n)) expect(await getTestDb().collection(n).countDocuments()).toBe(0);
      }
    });
  }

  it('a host other than the main site (a partner subdomain) gets 404 even with the flag on', async () => {
    const r = await authOptions(new Request('https://bph.sourcelibrary.org/api/passkeys/authenticate/options', { method: 'POST' }));
    expect(r.status).toBe(404);
  });
});

describe('adding a passkey', () => {
  it('needs a session', async () => {
    expect((await regOptions(req('/api/passkeys/register/options'))).status).toBe(401);
  });

  it('needs a sign-in no older than ten minutes: a day-old session cannot plant a passkey', async () => {
    const alice = await seedUser('alice@example.org');
    for (const s of [await sessionCookie(alice, Date.now() - 24 * 3600_000), await sessionCookie(alice, null)]) {
      expect((await regOptions(req('/api/passkeys/register/options', { cookies: [s] }))).status).toBe(403);
      expect((await regVerify(req('/api/passkeys/register/verify', { cookies: [s], body: { response: {} } }))).status).toBe(403);
    }
    expect(await getTestDb().collection('passkey_challenges').countDocuments()).toBe(0);
  });

  it('adds, lists, and tells the account by email', async () => {
    const alice = await seedUser('alice@example.org');
    const s = await sessionCookie(alice);
    await addPasskeyVia(s);
    expect(sent).toEqual([{ to: 'alice@example.org', kind: 'added' }]);
    const list = await (await listRoute(req('/api/passkeys', { method: 'GET', cookies: [s] }))).json();
    expect(list.passkeys).toHaveLength(1);
    expect(list.passkeys[0].label).toBe('Chrome on Mac');
  });

  it('allowlist mode: an address not on the list gets 404', async () => {
    process.env.PASSKEY_MODE = 'allowlist';
    process.env.PASSKEY_ALLOWLIST = 'Someone@Example.org, other@example.org';
    const alice = await seedUser('alice@example.org');
    expect((await regOptions(req('/api/passkeys/register/options', { cookies: [await sessionCookie(alice)] }))).status).toBe(404);
    const someone = await seedUser('someone@example.org');
    expect((await regOptions(req('/api/passkeys/register/options', { cookies: [await sessionCookie(someone)] }))).status).toBe(200);
  });
});

describe('another account', () => {
  it("cannot list or remove the first account's passkeys", async () => {
    const alice = await seedUser('alice@example.org');
    const bob = await seedUser('bob@example.org');
    const sa = await sessionCookie(alice);
    const sb = await sessionCookie(bob);
    const { passkey } = await addPasskeyVia(sa);
    const bobList = await (await listRoute(req('/api/passkeys', { method: 'GET', cookies: [sb] }))).json();
    expect(bobList.passkeys).toEqual([]);
    const del = await removeRoute(req(`/api/passkeys/${passkey.id}`, { method: 'DELETE', cookies: [sb] }), { params: Promise.resolve({ id: passkey.id }) });
    expect(del.status).toBe(404);
    expect(await getTestDb().collection('passkeys').countDocuments()).toBe(1);
    // Its owner can.
    const own = await removeRoute(req(`/api/passkeys/${passkey.id}`, { method: 'DELETE', cookies: [sa] }), { params: Promise.resolve({ id: passkey.id }) });
    expect(own.status).toBe(200);
    expect(sent.map((m) => m.kind)).toEqual(['added', 'removed']);
  });
});

describe('signing in: one answer for every failure', () => {
  it('a good passkey gets a ticket', async () => {
    const alice = await seedUser('alice@example.org');
    const { auth } = await addPasskeyVia(await sessionCookie(alice));
    const r = await signInVia(auth);
    expect(r.status).toBe(200);
    expect(typeof (await r.json()).ticket).toBe('string');
  });

  it('unknown credential, no challenge, garbage body, not on allowlist: the same status and sentence', async () => {
    const alice = await seedUser('alice@example.org');
    const { auth } = await addPasskeyVia(await sessionCookie(alice));
    const answers: Array<{ status: number; body: unknown }> = [];
    const push = async (r: Response) => answers.push({ status: r.status, body: await r.json() });
    await push(await signInVia(new SoftAuthenticator()));
    await push(await authVerify(req('/api/passkeys/authenticate/verify', { body: { response: auth.assert('x', 'localhost', ORIGIN) } })));
    await push(await authVerify(new Request(`${BASE}/api/passkeys/authenticate/verify`, { method: 'POST', body: 'not json' })));
    process.env.PASSKEY_MODE = 'allowlist';
    process.env.PASSKEY_ALLOWLIST = 'someone@example.org';
    await push(await signInVia(auth));
    for (const a of answers) expect(a).toEqual({ status: 400, body: { error: PASSKEY_SIGNIN_FAILED } });
  });
});
