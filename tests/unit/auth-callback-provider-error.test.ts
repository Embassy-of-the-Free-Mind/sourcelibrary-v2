import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

// #1722: a reader who pressed Cancel at Google was sent to
// /auth/error?error=Configuration, because Google's error reply has no `iss`
// and the OAuth library rejects a missing `iss` before it reads `error`. The
// route answers that one reply itself and hands every other GET to Auth.js.

const authGet = vi.fn(async () => new Response('authjs'));
vi.mock('@/lib/auth', () => ({ SESSION_COOKIE_SCOPE: { shared: false, secure: false }, handlers: { GET: authGet, POST: vi.fn() } }));
// The route's POST guard reads the users collection; no GET here touches it.
vi.mock('@/lib/mongodb-client', () => ({ default: Promise.resolve({}) }));
vi.mock('@/lib/rate-limit', () => ({ checkRateLimitShared: vi.fn(), getClientIp: vi.fn() }));
vi.mock('@/lib/turnstile', () => ({ verifyTurnstile: vi.fn(), turnstileEnabled: () => false, TURNSTILE_FIELD: 'cf-turnstile-response' }));

async function get(pathAndQuery: string, cookie?: string) {
  const { GET } = await import('@/app/api/auth/[...nextauth]/route');
  return GET(new NextRequest(`https://sourcelibrary.org${pathAndQuery}`, cookie ? { headers: { cookie } } : undefined));
}

describe('auth route: provider error replies', () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  beforeEach(() => {
    authGet.mockClear();
    warn.mockClear();
  });

  it('sends a cancelled Google sign-in back to the sign-in form, not to the error page', async () => {
    const res = await get('/api/auth/callback/google?error=access_denied&state=abc');
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe('https://sourcelibrary.org/auth/signin?error=OAuthCallbackError');
    expect(authGet).not.toHaveBeenCalled();
  });

  it('keeps the return address of the sign-in the reader started', async () => {
    const res = await get(
      '/api/auth/callback/google?error=access_denied',
      `__Secure-authjs.callback-url=${encodeURIComponent('https://sourcelibrary.org/book/abc?page=4')}`,
    );
    const location = new URL(res.headers.get('location')!);
    expect(location.pathname).toBe('/auth/signin');
    expect(location.searchParams.get('callbackUrl')).toBe('https://sourcelibrary.org/book/abc?page=4');
  });

  it('drops a return address that is not ours', async () => {
    const res = await get(
      '/api/auth/callback/google?error=access_denied',
      `__Secure-authjs.callback-url=${encodeURIComponent('https://evil.com/phish')}`,
    );
    expect(res.headers.get('location')).toBe('https://sourcelibrary.org/auth/signin?error=OAuthCallbackError');
  });

  it('hands an ordinary Google reply to Auth.js', async () => {
    const res = await get('/api/auth/callback/google?code=abc&state=xyz&iss=https%3A%2F%2Faccounts.google.com');
    expect(await res.text()).toBe('authjs');
    expect(authGet).toHaveBeenCalledTimes(1);
    expect(warn).not.toHaveBeenCalled();
  });

  it('hands a reply with no iss to Auth.js, and logs the parameter names without their values', async () => {
    await get('/api/auth/callback/google?code=SECRET-CODE&state=SECRET-STATE');
    expect(authGet).toHaveBeenCalledTimes(1);
    const logged = warn.mock.calls.flat().join(' ');
    expect(logged).toContain('parameters: code,state');
    expect(logged).not.toContain('SECRET');
  });

  it('leaves the emailed link and every other auth GET alone', async () => {
    await get('/api/auth/callback/nodemailer?token=abc&email=reader%40example.com');
    await get('/api/auth/session');
    await get('/api/auth/error?error=access_denied');
    expect(authGet).toHaveBeenCalledTimes(3);
    expect(warn).not.toHaveBeenCalled();
  });
});
