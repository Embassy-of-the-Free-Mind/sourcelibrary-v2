// passkeyGate picks the relying party from the public origin, not the bind address (#1987): under a plain
// `next start` behind Caddy, request.url is https://localhost:3301/..., and every passkey route answered 404.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { passkeyGate } from '../../src/lib/passkey-route';

const req = (host: string) =>
  new Request('https://localhost:3301/api/passkeys/authenticate/options', { method: 'POST', headers: { host } });

describe('passkeyGate behind next start', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('answers for sourcelibrary.org when SL_PUBLIC_ORIGIN names it', () => {
    vi.stubEnv('PASSKEY_MODE', 'allowlist');
    vi.stubEnv('SL_PUBLIC_ORIGIN', 'https://sourcelibrary.org');
    expect(passkeyGate(req('sourcelibrary.org'))).toEqual({ rpID: 'sourcelibrary.org', origin: 'https://sourcelibrary.org' });
  });

  it('still 404s a partner subdomain, and the bind address when SL_PUBLIC_ORIGIN is unset (Vercel: request.url is public)', () => {
    vi.stubEnv('PASSKEY_MODE', 'allowlist');
    vi.stubEnv('SL_PUBLIC_ORIGIN', 'https://sourcelibrary.org');
    expect((passkeyGate(req('bph.sourcelibrary.org')) as Response).status).toBe(404);
    vi.stubEnv('SL_PUBLIC_ORIGIN', '');
    expect((passkeyGate(req('sourcelibrary.org')) as Response).status).toBe(404);
  });

  it('a forged Host gets the configured origin, never itself', () => {
    vi.stubEnv('PASSKEY_MODE', 'on');
    vi.stubEnv('SL_PUBLIC_ORIGIN', 'https://sourcelibrary.org');
    expect(passkeyGate(req('evil.example'))).toEqual({ rpID: 'sourcelibrary.org', origin: 'https://sourcelibrary.org' });
  });
});
