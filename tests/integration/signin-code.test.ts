/**
 * The sign-in code store and route against a real mongod (#1757): expiry,
 * replace on resend, five tries then dead, parallel guesses counted atomically,
 * one answer for wrong / none / expired, and a right code handing back our own
 * callback URL and deleting the row. In-memory database only: no production row.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import type { Db } from 'mongodb';
import { getTestDb, cleanDb } from '../setup';

vi.mock('@/lib/mongodb', async () => {
  const setup = await import('../setup');
  return { getDb: async () => setup.getTestDb() };
});
// The limits are exercised in tests/unit/signin-code-routes.test.ts; here they always allow.
vi.mock('@/lib/rate-limit', () => ({
  getClientIp: () => '203.0.113.7',
  checkRateLimitShared: async () => ({ allowed: true }),
}));

import {
  CODE_TTL_MS,
  checkSigninCode,
  codeForEmail,
  hasLiveSigninCode,
  issueSigninCode,
  sealCallback,
  SIGNIN_CODES_COLLECTION,
  _resetSigninCodeIndexCache,
} from '@/lib/signin-code';
import { POST as check } from '@/app/api/auth/code/route';
import { POST as status } from '@/app/api/auth/code/status/route';

const EMAIL = 'reader@example.com';
const ORIGIN = 'https://sourcelibrary.org';
const CALLBACK = `${ORIGIN}/api/auth/callback/nodemailer?callbackUrl=%2Fbook%2Fx&token=t0k3n&email=reader%40example.com`;
const FAILED = { error: 'code_failed', message: 'That code did not work. Check it, or ask for a new email.' };

const ENV = { ...process.env };
beforeEach(async () => {
  await cleanDb();
  _resetSigninCodeIndexCache();
  process.env.AUTH_SECRET = 'test-secret-not-production';
  process.env.SIGNIN_CODE_MODE = 'on';
  delete process.env.PLATFORM_ADMIN_EMAILS;
  delete process.env.SL_PUBLIC_ORIGIN;
});
afterEach(() => {
  process.env = { ...ENV };
});

const rows = () => getTestDb().collection(SIGNIN_CODES_COLLECTION);
const wrong = (code: string) => (code === '000000' ? '000001' : '000000');

function post(path: string, body: unknown) {
  return new NextRequest(`${ORIGIN}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: ORIGIN },
    body: JSON.stringify(body),
  });
}

/** Counts the tries the store actually took (a findOneAndUpdate that matched a row). */
function countingDb(db: Db) {
  const counted = { tries: 0 };
  const proxy = new Proxy(db, {
    get(target, prop, receiver) {
      if (prop !== 'collection') return Reflect.get(target, prop, receiver);
      return (name: string) => {
        const col = target.collection(name);
        return new Proxy(col, {
          get(c, p, r) {
            if (p !== 'findOneAndUpdate') return Reflect.get(c, p, r);
            return async (...args: Parameters<typeof col.findOneAndUpdate>) => {
              const res = await (c.findOneAndUpdate as (...a: unknown[]) => Promise<unknown>)(...args);
              if (res) counted.tries++;
              return res;
            };
          },
        });
      };
    },
  });
  return { db: proxy as Db, counted };
}

describe('the store', () => {
  it('makes the indexes it relies on: one row per address, and a TTL on expires_at', async () => {
    await issueSigninCode(getTestDb(), EMAIL, CALLBACK);
    const idx = await rows().indexes();
    expect(idx.find((i) => i.name === 'email_unique')?.unique).toBe(true);
    expect(idx.find((i) => i.name === 'expires_at_ttl')?.expireAfterSeconds).toBe(0);
  });

  it('a right code works once, hands back the callback, and deletes the row', async () => {
    const db = getTestDb();
    const code = await issueSigninCode(db, EMAIL, CALLBACK);
    expect(await checkSigninCode(db, 'Reader@Example.com ', code)).toEqual({ ok: true, callbackUrl: CALLBACK });
    expect(await rows().countDocuments()).toBe(0);
    expect(await checkSigninCode(db, EMAIL, code)).toEqual({ ok: false });
  });

  it('a code past its 10 minutes is refused even before the TTL reaper removes it', async () => {
    const db = getTestDb();
    const sent = new Date(Date.now() - CODE_TTL_MS - 1000);
    const code = await issueSigninCode(db, EMAIL, CALLBACK, sent);
    expect(await rows().countDocuments()).toBe(1);
    expect(await hasLiveSigninCode(db, EMAIL)).toBe(false);
    expect(await checkSigninCode(db, EMAIL, code)).toEqual({ ok: false });
    // Just inside the 10 minutes it still works.
    const fresh = await issueSigninCode(db, EMAIL, CALLBACK, new Date(Date.now() - CODE_TTL_MS + 5000));
    expect((await checkSigninCode(db, EMAIL, fresh)).ok).toBe(true);
  });

  it('a new email replaces the code: one row, the old code dead, the new one working', async () => {
    const db = getTestDb();
    const first = await issueSigninCode(db, EMAIL, CALLBACK);
    await checkSigninCode(db, EMAIL, wrong(first));
    let second = await issueSigninCode(db, EMAIL, CALLBACK);
    while (second === first) second = await issueSigninCode(db, EMAIL, CALLBACK);
    expect(await rows().countDocuments({ email: EMAIL })).toBe(1);
    expect((await rows().findOne({ email: EMAIL }))?.attempts).toBe(0);
    expect(await checkSigninCode(db, EMAIL, first)).toEqual({ ok: false });
    expect((await checkSigninCode(db, EMAIL, second)).ok).toBe(true);
  });

  it('two sends for one address at the same moment still leave one row', async () => {
    const db = getTestDb();
    await Promise.all(Array.from({ length: 8 }, () => issueSigninCode(db, EMAIL, CALLBACK)));
    expect(await rows().countDocuments({ email: EMAIL })).toBe(1);
  });

  it('five wrong tries and the code is dead, even the right one after', async () => {
    const db = getTestDb();
    const code = await issueSigninCode(db, EMAIL, CALLBACK);
    for (let i = 1; i <= 4; i++) {
      expect(await checkSigninCode(db, EMAIL, wrong(code))).toEqual({ ok: false });
      expect((await rows().findOne({ email: EMAIL }))?.attempts).toBe(i);
    }
    expect(await checkSigninCode(db, EMAIL, wrong(code))).toEqual({ ok: false });
    expect(await rows().countDocuments()).toBe(0);
    expect(await checkSigninCode(db, EMAIL, code)).toEqual({ ok: false });
  });

  it('guesses sent all at once take at most five tries between them', async () => {
    const { db, counted } = countingDb(getTestDb());
    const code = await issueSigninCode(db, EMAIL, CALLBACK);
    const guesses = Array.from({ length: 40 }, (_, i) => String((Number(code) + 1 + i) % 1_000_000).padStart(6, '0'));
    const results = await Promise.all(guesses.map((g) => checkSigninCode(db, EMAIL, g)));
    expect(results.every((r) => !r.ok)).toBe(true);
    expect(counted.tries).toBe(5);
    expect(await rows().countDocuments()).toBe(0);
  });

  it('the right code among a burst of guesses signs in at most once', async () => {
    const db = getTestDb();
    const code = await issueSigninCode(db, EMAIL, CALLBACK);
    const results = await Promise.all([code, code, code].map((g) => checkSigninCode(db, EMAIL, g)));
    expect(results.filter((r) => r.ok)).toHaveLength(1);
  });
});

describe('who gets a code', () => {
  it('a reader does; an admin, a tenant editor or a pending superadmin never does', async () => {
    const db = getTestDb();
    await db.collection('memberships').insertMany([
      { email: 'reader@example.com', tenantId: 'bph', role: 'reader', status: 'active' },
      { email: 'editor@example.com', tenantId: 'bph', role: 'editor', status: 'active' },
      { email: 'super@example.com', tenantId: null, role: 'superadmin', status: 'pending' },
    ]);
    process.env.PLATFORM_ADMIN_EMAILS = 'boss@example.com';
    const get = async () => db;
    expect(await codeForEmail(get, 'reader@example.com', CALLBACK)).toMatch(/^\d{6}$/);
    for (const email of ['editor@example.com', 'super@example.com', 'boss@example.com']) {
      expect(await codeForEmail(get, email, CALLBACK)).toBeNull();
      expect(await rows().countDocuments({ email })).toBe(0);
    }
  });

  it('with the flag off nothing is written at all', async () => {
    process.env.SIGNIN_CODE_MODE = 'off';
    expect(await codeForEmail(async () => getTestDb(), EMAIL, CALLBACK)).toBeNull();
    expect(await rows().countDocuments()).toBe(0);
  });
});

describe('POST /api/auth/code', () => {
  it('a right code answers our own callback URL, deletes the row, and records code_ok', async () => {
    const code = await issueSigninCode(getTestDb(), EMAIL, CALLBACK);
    const res = await check(post('/api/auth/code', { email: 'Reader@Example.com', code: `${code.slice(0, 3)} ${code.slice(3)}` }));
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toContain('no-store');
    const { url } = await res.json();
    expect(url).toBe(CALLBACK);
    expect(new URL(url).origin).toBe(ORIGIN);
    expect(await rows().countDocuments()).toBe(0);
    const ev = await getTestDb().collection('auth_events').findOne({ kind: 'code_ok' });
    expect(ev).toMatchObject({ kind: 'code_ok', provider: 'nodemailer', email: EMAIL });
    // A sign-in by code is not itself a `signin` row: Auth.js writes that when the page opens the URL.
    expect(await getTestDb().collection('auth_events').countDocuments({ kind: 'signin' })).toBe(0);
  });

  it('gives ONE answer for a wrong code, no code, an expired code and a spent one', async () => {
    const db = getTestDb();
    const answers: unknown[] = [];
    const record = async (body: unknown) => {
      const res = await check(post('/api/auth/code', body));
      answers.push({ status: res.status, body: await res.json() });
    };

    const code = await issueSigninCode(db, EMAIL, CALLBACK);
    await record({ email: EMAIL, code: wrong(code) });                    // wrong
    await record({ email: 'nobody@example.com', code: '123456' });          // no row
    const old = await issueSigninCode(db, 'late@example.com', CALLBACK, new Date(Date.now() - CODE_TTL_MS - 1));
    await record({ email: 'late@example.com', code: old });                 // expired
    for (let i = 0; i < 4; i++) await check(post('/api/auth/code', { email: EMAIL, code: wrong(code) }));
    await record({ email: EMAIL, code });                                   // spent (right code, too late)

    for (const a of answers) expect(a).toEqual({ status: 400, body: FAILED });
  });

  it('refuses a stored callback that is not on our host, and sends the reader nowhere', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    const code = await issueSigninCode(getTestDb(), EMAIL, CALLBACK);
    await rows().updateOne({ email: EMAIL }, { $set: { callback: sealCallback(EMAIL, 'https://evil.example/api/auth/callback/nodemailer?token=x') } });
    const res = await check(post('/api/auth/code', { email: EMAIL, code }));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual(FAILED);
    expect(JSON.stringify(err.mock.calls)).not.toContain('evil.example');
    err.mockRestore();
  });

  it('never logs the code, the token or the URL', async () => {
    const lines: string[] = [];
    const spies = (['log', 'info', 'warn', 'error'] as const).map((m) =>
      vi.spyOn(console, m).mockImplementation((...a: unknown[]) => void lines.push(a.map(String).join(' '))));
    const code = await issueSigninCode(getTestDb(), EMAIL, CALLBACK);
    await check(post('/api/auth/code', { email: EMAIL, code: wrong(code) }));
    await check(post('/api/auth/code', { email: EMAIL, code }));
    spies.forEach((s) => s.mockRestore());
    const all = lines.join('\n');
    expect(all).not.toContain(code);
    expect(all).not.toContain('t0k3n');
    expect(all).not.toContain('callback/nodemailer');
    expect(all).toContain('code_ok');
  });
});

describe('POST /api/auth/code/status', () => {
  it('says yes only while the address has a live code', async () => {
    const ask = async (email: string) => (await (await status(post('/api/auth/code/status', { email }))).json()).code;
    expect(await ask(EMAIL)).toBe(false);
    const code = await issueSigninCode(getTestDb(), EMAIL, CALLBACK);
    expect(await ask('READER@example.com')).toBe(true);
    await checkSigninCode(getTestDb(), EMAIL, code);
    expect(await ask(EMAIL)).toBe(false);
  });
});
