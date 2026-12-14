import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';

/**
 * Passkeys behind PASSKEY_MODE (#1763): with the flag off nothing a reader can
 * reach changes. The routes' 404s are in tests/integration/passkeys-routes.test.ts;
 * this file covers the flag module, the Auth.js provider list, the jwt callback,
 * the sign-in form, the /account page, and the pure helpers.
 */

// ── the sign-in form's modules ─────────────────────────────────────────────
vi.mock('next/navigation', () => ({ useSearchParams: () => new URLSearchParams('') }));
vi.mock('next-auth/react', () => ({ signIn: vi.fn(), signOut: vi.fn(), useSession: () => ({ data: null }) }));
vi.mock('@/lib/track-event', () => ({ trackEvent: vi.fn() }));
// If anything imports the passkey client code at load, these factories run.
const loaded: string[] = [];
vi.mock('@/components/auth/PasskeySignIn', () => {
  loaded.push('PasskeySignIn');
  return { default: () => null };
});
vi.mock('@simplewebauthn/browser', () => {
  loaded.push('@simplewebauthn/browser');
  return { startAuthentication: vi.fn(), startRegistration: vi.fn() };
});
vi.mock('@simplewebauthn/server', () => {
  loaded.push('@simplewebauthn/server');
  return {};
});

// ── the Auth.js config, captured instead of run ────────────────────────────
let captured: { providers: Array<{ id?: string; options?: { id?: string } }>; callbacks: Record<string, (...a: unknown[]) => unknown> } | null = null;
vi.mock('next-auth', () => ({
  default: (cfg: typeof captured) => {
    captured = cfg;
    return { handlers: {}, signIn: vi.fn(), signOut: vi.fn(), auth: vi.fn() };
  },
}));
vi.mock('@auth/mongodb-adapter', () => ({ MongoDBAdapter: () => ({}) }));
vi.mock('@/lib/mongodb-client', () => {
  // No database here: the callbacks' lookups fail fast and fall back, as they do on a Mongo outage.
  const p = Promise.reject(new Error('no database in this test'));
  p.catch(() => {});
  return { default: p };
});
vi.mock('next/headers', () => ({ headers: async () => new Headers() }));

const ENV = ['PASSKEY_MODE', 'PASSKEY_ALLOWLIST', 'GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'RESEND_API_KEY'] as const;
const saved: Record<string, string | undefined> = {};
beforeEach(() => {
  for (const k of ENV) saved[k] = process.env[k];
  delete process.env.PASSKEY_MODE;
  delete process.env.PASSKEY_ALLOWLIST;
  loaded.length = 0;
  captured = null;
  vi.resetModules();
});
afterEach(() => {
  for (const k of ENV) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});

const providerIds = () => (captured?.providers ?? []).map((p) => p.options?.id ?? p.id);

describe('the flag module', () => {
  it('unset or any unknown value is off; one module reads it', async () => {
    const { passkeyMode, passkeysEnabled, passkeyAllowedForEmail, passkeySignInProp } = await import('@/lib/passkey-flag');
    for (const v of [undefined, '', 'true', '1', 'yes', 'enabled']) {
      if (v === undefined) delete process.env.PASSKEY_MODE;
      else process.env.PASSKEY_MODE = v;
      expect(passkeyMode()).toBe('off');
      expect(passkeysEnabled()).toBe(false);
      expect(passkeyAllowedForEmail('a@b.org')).toBe(false);
      expect(passkeySignInProp()).toBeUndefined();
    }
    process.env.PASSKEY_MODE = 'allowlist';
    process.env.PASSKEY_ALLOWLIST = ' Reader@Example.org ,x@y.org';
    expect(passkeyAllowedForEmail('reader@example.ORG')).toBe(true);
    expect(passkeyAllowedForEmail('other@example.org')).toBe(false);
    expect(passkeySignInProp()).toBe('allowlist');
    process.env.PASSKEY_MODE = 'on';
    expect(passkeyAllowedForEmail('anyone@example.org')).toBe(true);
  });
});

describe('Auth.js config', () => {
  it('flag off: the provider list is exactly google + nodemailer, as before', async () => {
    process.env.GOOGLE_CLIENT_ID = 'x';
    process.env.GOOGLE_CLIENT_SECRET = 'y';
    process.env.RESEND_API_KEY = 're_test';
    await import('@/lib/auth');
    expect(providerIds()).toEqual(['google', 'nodemailer']);
    expect(loaded).toEqual([]);
  });

  it('flag on: the passkey provider is added last, and nothing else changes', async () => {
    process.env.GOOGLE_CLIENT_ID = 'x';
    process.env.GOOGLE_CLIENT_SECRET = 'y';
    process.env.RESEND_API_KEY = 're_test';
    process.env.PASSKEY_MODE = 'on';
    await import('@/lib/auth');
    expect(providerIds()).toEqual(['google', 'nodemailer', 'passkey']);
    // The WebAuthn library is loaded only inside authorize(), never with the config.
    expect(loaded).toEqual([]);
  });

  it('flag off: the jwt callback adds no authTime', async () => {
    await import('@/lib/auth');
    const token = (await captured!.callbacks.jwt({ token: {}, user: { id: 'u1' } })) as Record<string, unknown>;
    expect(token.id).toBe('u1');
    expect('authTime' in token).toBe(false);
  });

  it('flag on: the jwt callback stamps the sign-in time', async () => {
    process.env.PASSKEY_MODE = 'on';
    await import('@/lib/auth');
    const before = Date.now();
    const token = (await captured!.callbacks.jwt({ token: {}, user: { id: 'u1' } })) as Record<string, unknown>;
    expect(token.authTime).toBeGreaterThanOrEqual(before);
  });
});

describe('the sign-in form', () => {
  it('flag off: renders exactly as without the prop, and loads no passkey code', async () => {
    const { default: SignInForm } = await import('@/components/auth/SignInForm');
    const withProp = renderToString(createElement(SignInForm, { locale: 'en', passkey: undefined }));
    const without = renderToString(createElement(SignInForm, { locale: 'en' }));
    expect(withProp).toBe(without);
    expect(withProp).not.toMatch(/passkey/i);
    expect(loaded).toEqual([]);
  });

  it('the sign-in page passes no prop with the flag off', async () => {
    const { default: SignInPage } = await import('@/app/auth/signin/page');
    const el = SignInPage() as { props: Record<string, unknown> };
    expect(el.props.passkey).toBeUndefined();
    const { default: EsSignInPage } = await import('@/app/es/auth/signin/page');
    const es = (EsSignInPage as () => { props: Record<string, unknown> })();
    expect(es.props.passkey).toBeUndefined();
  });
});

describe('when the button shows', () => {
  it('passkeyButtonWanted: off never; on on the ordinary form; allowlist only with ?passkey=1', async () => {
    const { passkeyButtonWanted } = await import('@/lib/passkey-support');
    expect(passkeyButtonWanted(undefined, 'default', '1')).toBe(false);
    expect(passkeyButtonWanted('on', 'default', null)).toBe(true);
    expect(passkeyButtonWanted('on', 'expiredLink', null)).toBe(false);
    expect(passkeyButtonWanted('on', 'interrupted', null)).toBe(false);
    expect(passkeyButtonWanted('allowlist', 'default', null)).toBe(false);
    expect(passkeyButtonWanted('allowlist', 'default', '1')).toBe(true);
  });

  it('passkeyUsableHere: no WebAuthn, an in-app browser, or a partner subdomain means no button', async () => {
    const { passkeyUsableHere } = await import('@/lib/passkey-support');
    const chrome = 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36';
    const instagram = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Instagram 300.0.0';
    const facebook = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 [FBAN/FBIOS;FBAV/440.0]';
    expect(passkeyUsableHere({ hasWebAuthn: true, userAgent: chrome, hostname: 'sourcelibrary.org' })).toBe(true);
    expect(passkeyUsableHere({ hasWebAuthn: false, userAgent: chrome, hostname: 'sourcelibrary.org' })).toBe(false);
    expect(passkeyUsableHere({ hasWebAuthn: true, userAgent: instagram, hostname: 'sourcelibrary.org' })).toBe(false);
    expect(passkeyUsableHere({ hasWebAuthn: true, userAgent: facebook, hostname: 'sourcelibrary.org' })).toBe(false);
    expect(passkeyUsableHere({ hasWebAuthn: true, userAgent: chrome, hostname: 'bph.sourcelibrary.org' })).toBe(false);
  });
});

describe('the relying party and the fresh-sign-in rule', () => {
  it('relyingPartyFor: sourcelibrary.org; our previews as their own host; localhost over http; nothing else', async () => {
    vi.doUnmock('@simplewebauthn/server');
    const { relyingPartyFor } = await import('@/lib/passkeys');
    expect(relyingPartyFor('https://sourcelibrary.org/api/x')).toEqual({ rpID: 'sourcelibrary.org', origin: 'https://sourcelibrary.org' });
    expect(relyingPartyFor('https://bph.sourcelibrary.org/api/x')).toBeNull();
    expect(relyingPartyFor('https://www.sourcelibrary.org/api/x')).toBeNull();
    expect(relyingPartyFor('http://sourcelibrary.org/api/x')).toBeNull();
    // The bare production alias and strangers' vercel.app hosts: refused.
    expect(relyingPartyFor('https://sourcelibrary-v2.vercel.app/api/x')).toBeNull();
    expect(relyingPartyFor('https://evil-app.vercel.app/api/x')).toBeNull();
    // Our own preview hosts: each its own RP.
    expect(relyingPartyFor('https://sourcelibrary-v2-git-preview-x-dereklomas-projects.vercel.app/api/x')).toEqual({
      rpID: 'sourcelibrary-v2-git-preview-x-dereklomas-projects.vercel.app',
      origin: 'https://sourcelibrary-v2-git-preview-x-dereklomas-projects.vercel.app',
    });
    expect(relyingPartyFor('http://localhost:3000/api/x')).toEqual({ rpID: 'localhost', origin: 'http://localhost:3000' });
    expect(relyingPartyFor('http://127.0.0.1:3000/api/x')).toBeNull();
  });

  it('isFreshSignIn: under ten minutes only; missing or future times are not fresh', async () => {
    vi.doUnmock('@simplewebauthn/server');
    const { isFreshSignIn, FRESH_SIGNIN_MS } = await import('@/lib/passkeys');
    const now = 1_800_000_000_000;
    expect(isFreshSignIn(now - 60_000, now)).toBe(true);
    expect(isFreshSignIn(now - FRESH_SIGNIN_MS - 1, now)).toBe(false);
    expect(isFreshSignIn(null, now)).toBe(false);
    expect(isFreshSignIn(undefined, now)).toBe(false);
    expect(isFreshSignIn(String(now), now)).toBe(false);
    expect(isFreshSignIn(now + 3600_000, now)).toBe(false);
  });

  it('redactId never prints a credential id in full', async () => {
    vi.doUnmock('@simplewebauthn/server');
    const { redactId } = await import('@/lib/passkeys');
    const id = 'AbCdEfGhIjKlMnOpQrStUvWxYz0123456789';
    expect(redactId(id)).not.toContain(id.slice(6));
    expect(redactId(id).startsWith('AbCdEf')).toBe(true);
  });
});
