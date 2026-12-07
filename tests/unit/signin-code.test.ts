/**
 * The sign-in code's flag, secrets and role rule (#1757), without a database.
 * The store's atomic behaviour runs against a real mongod in
 * tests/integration/signin-code.test.ts.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHash } from 'crypto';
import type { Db } from 'mongodb';
import {
  codeAllowedForAddress,
  codeForEmail,
  formatCode,
  hashCode,
  isOwnCallbackUrl,
  makeCode,
  normalizeCodeInput,
  openCallback,
  sealCallback,
  signinCodeMode,
  _resetSigninCodeIndexCache,
} from '@/lib/signin-code';

const ENV = { ...process.env };
beforeEach(() => {
  process.env.AUTH_SECRET = 'test-secret-not-production';
  delete process.env.SIGNIN_CODE_MODE;
  delete process.env.SIGNIN_CODE_ALLOWLIST;
  delete process.env.PLATFORM_ADMIN_EMAILS;
  _resetSigninCodeIndexCache();
});
afterEach(() => {
  process.env = { ...ENV };
  vi.restoreAllMocks();
});

const CALLBACK = 'https://sourcelibrary.org/api/auth/callback/nodemailer?callbackUrl=%2F&token=t0k3n&email=reader%40example.com';

describe('the flag', () => {
  it('is off when unset or set to anything but allowlist / on', () => {
    expect(signinCodeMode()).toBe('off');
    for (const v of ['', 'true', '1', 'yes', 'ONN', 'off']) {
      process.env.SIGNIN_CODE_MODE = v;
      expect(signinCodeMode()).toBe('off');
      expect(codeAllowedForAddress('reader@example.com')).toBe(false);
    }
  });

  it('on gives every address a code; allowlist only the listed ones, compared lower-cased', () => {
    process.env.SIGNIN_CODE_MODE = 'on';
    expect(codeAllowedForAddress('anyone@example.com')).toBe(true);
    process.env.SIGNIN_CODE_MODE = ' Allowlist ';
    process.env.SIGNIN_CODE_ALLOWLIST = ' Tester@Example.com , other@example.org';
    expect(signinCodeMode()).toBe('allowlist');
    expect(codeAllowedForAddress('tester@example.com')).toBe(true);
    expect(codeAllowedForAddress('TESTER@EXAMPLE.COM ')).toBe(true);
    expect(codeAllowedForAddress('reader@example.com')).toBe(false);
  });
});

describe('the code', () => {
  it('is six digits, leading zeros kept, printed as "482 913"', () => {
    for (let i = 0; i < 2000; i++) expect(makeCode()).toMatch(/^\d{6}$/);
    expect(formatCode('048213')).toBe('048 213');
  });

  it('accepts what a reader types or pastes, and nothing else', () => {
    for (const typed of ['482913', '482 913', ' 482 913 ', '482-913', '482.913', '48 29 13']) {
      expect(normalizeCodeInput(typed)).toBe('482913');
    }
    for (const bad of ['48291', '4829134', 'abcdef', '', null, undefined, 482913]) {
      expect(normalizeCodeInput(bad)).toBeNull();
    }
  });

  it('is stored as a keyed hash: not the bare SHA-256 a million guesses would undo', () => {
    const h = hashCode('reader@example.com', '482913');
    expect(h).toBe(hashCode('READER@example.com ', '482913'));
    expect(h).not.toBe(hashCode('reader@example.com', '482914'));
    expect(h).not.toBe(hashCode('other@example.com', '482913'));
    expect(h).not.toContain('482913');
    expect(h).not.toBe(createHash('sha256').update('482913').digest('base64url'));
    expect(h).not.toBe(createHash('sha256').update('reader@example.com:482913').digest('base64url'));
    process.env.AUTH_SECRET = 'another-secret';
    expect(hashCode('reader@example.com', '482913')).not.toBe(h);
  });

  it('keeps the callback encrypted, bound to its address, and refuses a tampered copy', () => {
    const sealed = sealCallback('reader@example.com', CALLBACK);
    expect(sealed).not.toContain('t0k3n');
    expect(sealed).not.toContain('sourcelibrary');
    expect(openCallback('Reader@Example.com', sealed)).toBe(CALLBACK);
    expect(() => openCallback('other@example.com', sealed)).toThrow();
    const [iv, tag, ct] = sealed.split('.');
    const flipped = ct.slice(0, -2) + (ct.endsWith('A') ? 'BA' : 'AA');
    expect(() => openCallback('reader@example.com', [iv, tag, flipped].join('.'))).toThrow();
    process.env.AUTH_SECRET = 'another-secret';
    expect(() => openCallback('reader@example.com', sealed)).toThrow();
  });

  it('cannot be made without AUTH_SECRET', () => {
    delete process.env.AUTH_SECRET;
    expect(() => hashCode('reader@example.com', '482913')).toThrow(/AUTH_SECRET/);
  });
});

describe('the URL a right code hands back', () => {
  it('is our own email callback on the reader\'s origin or a sourcelibrary.org host', () => {
    expect(isOwnCallbackUrl(CALLBACK, 'https://sourcelibrary.org')).toBe(true);
    expect(isOwnCallbackUrl('http://127.0.0.1:3100/api/auth/callback/nodemailer?token=x', 'http://127.0.0.1:3100')).toBe(true);
    expect(isOwnCallbackUrl('https://bph.sourcelibrary.org/api/auth/callback/nodemailer?token=x', 'https://sourcelibrary.org')).toBe(true);
  });

  it('is refused anywhere else', () => {
    const origin = 'https://sourcelibrary.org';
    for (const url of [
      'https://evil.example/api/auth/callback/nodemailer?token=x',
      'https://sourcelibrary.org.evil.example/api/auth/callback/nodemailer?token=x',
      'http://sourcelibrary.org/api/auth/callback/nodemailer?token=x',
      'https://sourcelibrary.org/api/auth/callback/google?code=x',
      'https://sourcelibrary.org/somewhere-else',
      'https://user:pw@sourcelibrary.org/api/auth/callback/nodemailer?token=x',
      'http://127.0.0.1:3100/api/auth/callback/nodemailer?token=x',
      'javascript:alert(1)',
      'not a url',
    ]) {
      expect(isOwnCallbackUrl(url, origin)).toBe(false);
    }
  });
});

/** A fake Db that records what was asked of it. */
function fakeDb(opts: { memberships?: Record<string, unknown>[]; failWrite?: boolean } = {}) {
  const calls: string[] = [];
  const rows: Record<string, unknown>[] = [];
  const db = {
    collection: (name: string) => ({
      createIndex: async () => { calls.push(`${name}.createIndex`); return 'ok'; },
      findOne: async (q: Record<string, unknown>) => {
        calls.push(`${name}.findOne`);
        if (name !== 'memberships') return null;
        return (opts.memberships ?? []).find((m) =>
          m.email === q.email
          && !((q.role as { $nin: string[] }).$nin).includes(m.role as string)
          && ((q.status as { $in: string[] }).$in).includes(m.status as string)) ?? null;
      },
      replaceOne: async (_q: unknown, doc: Record<string, unknown>) => {
        calls.push(`${name}.replaceOne`);
        if (opts.failWrite) throw new Error('write refused');
        rows.push(doc);
        return { acknowledged: true };
      },
      deleteOne: async () => { calls.push(`${name}.deleteOne`); return { deletedCount: 0 }; },
    }),
  } as unknown as Db;
  return { db, calls, rows };
}

describe('codeForEmail (what sendVerificationRequest puts in the email)', () => {
  it('with the flag off makes no code and never touches the database', async () => {
    const getDb = vi.fn(async () => fakeDb().db);
    expect(await codeForEmail(getDb, 'reader@example.com', CALLBACK)).toBeNull();
    expect(getDb).not.toHaveBeenCalled();
  });

  it('in allowlist mode makes no code for an address off the list, and touches nothing', async () => {
    process.env.SIGNIN_CODE_MODE = 'allowlist';
    process.env.SIGNIN_CODE_ALLOWLIST = 'tester@example.com';
    const getDb = vi.fn(async () => fakeDb().db);
    expect(await codeForEmail(getDb, 'reader@example.com', CALLBACK)).toBeNull();
    expect(getDb).not.toHaveBeenCalled();
  });

  it('makes a code for a reader and stores only its hash and the sealed callback', async () => {
    process.env.SIGNIN_CODE_MODE = 'on';
    const f = fakeDb({ memberships: [{ email: 'reader@example.com', tenantId: 'bph', role: 'reader', status: 'active' }] });
    const code = await codeForEmail(async () => f.db, 'Reader@Example.com', CALLBACK);
    expect(code).toMatch(/^\d{6}$/);
    expect(f.rows).toHaveLength(1);
    const row = f.rows[0];
    expect(row.email).toBe('reader@example.com');
    expect(row.attempts).toBe(0);
    expect(JSON.stringify(row)).not.toContain(code);
    expect(JSON.stringify(row)).not.toContain('t0k3n');
    expect((row.expires_at as Date).getTime() - (row.created_at as Date).getTime()).toBe(10 * 60 * 1000);
    expect(openCallback('reader@example.com', row.callback as string)).toBe(CALLBACK);
  });

  it('never gives a code to an account above reader', async () => {
    process.env.SIGNIN_CODE_MODE = 'on';
    process.env.PLATFORM_ADMIN_EMAILS = 'boss@example.com';
    const cases: [string, Record<string, unknown>[]][] = [
      ['boss@example.com', []],
      ['super@example.com', [{ email: 'super@example.com', tenantId: null, role: 'superadmin', status: 'active' }]],
      ['admin@example.com', [{ email: 'admin@example.com', tenantId: 'bph', role: 'admin', status: 'active' }]],
      ['editor@example.com', [{ email: 'editor@example.com', tenantId: 'bph', role: 'editor', status: 'pending' }]],
      ['contrib@example.com', [{ email: 'contrib@example.com', tenantId: 'bph', role: 'contributor', status: 'active' }]],
      ['legacy@example.com', [{ email: 'legacy@example.com', tenantId: null, role: 'inner_circle', status: 'active' }]],
    ];
    for (const [email, memberships] of cases) {
      const f = fakeDb({ memberships });
      expect(await codeForEmail(async () => f.db, email, CALLBACK)).toBeNull();
      expect(f.rows).toHaveLength(0);
      // An older code from before the role was granted is removed.
      expect(f.calls).toContain('signin_codes.deleteOne');
    }
  });

  it('a removed or lapsed grant counts as a reader again', async () => {
    process.env.SIGNIN_CODE_MODE = 'on';
    const f = fakeDb({ memberships: [{ email: 'ex@example.com', tenantId: 'bph', role: 'editor', status: 'removed' }] });
    expect(await codeForEmail(async () => f.db, 'ex@example.com', CALLBACK)).toMatch(/^\d{6}$/);
  });

  it('on any failure sends the email without a code (never throws)', async () => {
    process.env.SIGNIN_CODE_MODE = 'on';
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(await codeForEmail(async () => { throw new Error('db down'); }, 'reader@example.com', CALLBACK)).toBeNull();
    expect(await codeForEmail(async () => fakeDb({ failWrite: true }).db, 'reader@example.com', CALLBACK)).toBeNull();
    delete process.env.AUTH_SECRET;
    expect(await codeForEmail(async () => fakeDb().db, 'reader@example.com', CALLBACK)).toBeNull();
    // Logged by name only: never the URL or its token.
    for (const call of err.mock.calls) expect(JSON.stringify(call)).not.toContain('t0k3n');
  });
});
