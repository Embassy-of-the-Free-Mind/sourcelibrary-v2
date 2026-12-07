import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';
import {
  markerSaysSignedOut,
  sessionCookieChange,
  sessionBodyState,
  markerSetCookie,
} from '@/lib/auth-marker';

// #1802: the page skips /api/auth/session only when the server has said "signed out"
// (`sl_auth=0`). The invariant under test: nothing here can make a signed-in reader
// look signed out. Every doubtful case must answer "ask".

describe('markerSaysSignedOut', () => {
  it('is true only for a 0 marker', () => {
    expect(markerSaysSignedOut('sl_auth=0')).toBe(true);
    expect(markerSaysSignedOut('a=1; sl_auth=0; b=2')).toBe(true);
  });

  it('asks when there is no marker, a 1, or anything else', () => {
    expect(markerSaysSignedOut('')).toBe(false);
    expect(markerSaysSignedOut(null)).toBe(false);
    expect(markerSaysSignedOut('a=1')).toBe(false);
    expect(markerSaysSignedOut('sl_auth=1')).toBe(false);
    expect(markerSaysSignedOut('sl_auth=')).toBe(false);
    expect(markerSaysSignedOut('sl_auth=00')).toBe(false);
    expect(markerSaysSignedOut('xsl_auth=0')).toBe(false);
  });

  it('asks when a host-only and a domain marker disagree', () => {
    expect(markerSaysSignedOut('sl_auth=0; sl_auth=1')).toBe(false);
    expect(markerSaysSignedOut('sl_auth=1; sl_auth=0')).toBe(false);
    expect(markerSaysSignedOut('sl_auth=0; sl_auth=0')).toBe(true);
  });
});

describe('sessionCookieChange', () => {
  it('sees a session cookie being set, under every NextAuth name', () => {
    expect(sessionCookieChange(['__Secure-authjs.session-token=eyJ; Path=/; HttpOnly; Secure; Domain=.sourcelibrary.org'])).toBe('in');
    expect(sessionCookieChange(['authjs.session-token=eyJ; Path=/; HttpOnly'])).toBe('in');
    expect(sessionCookieChange(['__Secure-authjs.session-token.0=eyJ; Path=/', '__Secure-authjs.session-token.1=abc; Path=/'])).toBe('in');
    expect(sessionCookieChange(['__Secure-next-auth.session-token=eyJ; Path=/'])).toBe('in');
  });

  it('sees a session cookie being cleared', () => {
    expect(sessionCookieChange(['__Secure-authjs.session-token=; Path=/; Max-Age=0; Secure; HttpOnly'])).toBe('out');
    expect(sessionCookieChange(['authjs.session-token=x; Path=/; Expires=Thu, 01 Jan 1970 00:00:00 GMT'])).toBe('out');
  });

  it('a set wins over a clear in the same response', () => {
    expect(sessionCookieChange([
      '__Secure-authjs.session-token=; Path=/; Max-Age=0',
      '__Secure-authjs.session-token=eyJ; Path=/; Domain=.sourcelibrary.org',
    ])).toBe('in');
  });

  it('says nothing about other cookies', () => {
    expect(sessionCookieChange([])).toBe(null);
    expect(sessionCookieChange(['__Host-authjs.csrf-token=abc; Path=/', '__Secure-authjs.callback-url=x; Path=/'])).toBe(null);
  });
});

describe('sessionBodyState', () => {
  it('reads NextAuth answers', () => {
    expect(sessionBodyState('null')).toBe('out');
    expect(sessionBodyState('{}')).toBe('out');
    expect(sessionBodyState('{"user":{"id":"u1"},"expires":"2027-01-01"}')).toBe('in');
  });

  it('says nothing about an answer it does not know', () => {
    expect(sessionBodyState('')).toBe(null);
    expect(sessionBodyState('{"message":"error"}')).toBe(null);
    expect(sessionBodyState('<html>')).toBe(null);
  });
});

describe('markerSetCookie', () => {
  it('is scoped like the session cookie on production, readable by the page', () => {
    const line = markerSetCookie('out', { shared: true, secure: true });
    expect(line).toMatch(/^sl_auth=0; /);
    expect(line).toContain('Domain=.sourcelibrary.org');
    expect(line).toContain('Secure');
    expect(line).not.toMatch(/HttpOnly/i);
    expect(markerSetCookie('in', { shared: false, secure: false })).toBe('sl_auth=1; Path=/; Max-Age=2592000; SameSite=Lax');
  });
});

// The route: every /api/auth/* answer that says, with certainty, whether the
// browser is signed in carries the marker; nothing else does.
const authGet = vi.fn<(req: NextRequest) => Promise<Response>>();
const authPost = vi.fn<(req: NextRequest) => Promise<Response>>();
vi.mock('@/lib/auth', () => ({ SESSION_COOKIE_SCOPE: { shared: false, secure: false }, handlers: { GET: (r: NextRequest) => authGet(r), POST: (r: NextRequest) => authPost(r) } }));
vi.mock('@/lib/mongodb-client', () => ({ default: Promise.resolve({}) }));
vi.mock('@/lib/rate-limit', () => ({ checkRateLimitShared: vi.fn(), getClientIp: vi.fn() }));
vi.mock('@/lib/turnstile', () => ({ verifyTurnstile: vi.fn(), turnstileEnabled: () => false, TURNSTILE_FIELD: 'cf-turnstile-response' }));

async function route() {
  return import('@/app/api/auth/[...nextauth]/route');
}
const req = (path: string, method = 'GET') => new NextRequest(`https://sourcelibrary.org${path}`, { method });
const markers = (res: Response) => res.headers.getSetCookie().filter((l) => l.startsWith('sl_auth='));

describe('auth route writes the marker', () => {
  beforeEach(() => {
    authGet.mockReset();
    authPost.mockReset();
  });

  it('a signed-out session answer sets 0', async () => {
    authGet.mockResolvedValue(new Response('null', { headers: { 'content-type': 'application/json' } }));
    const res = await (await route()).GET(req('/api/auth/session'));
    expect(markers(res)).toHaveLength(1);
    expect(markers(res)[0]).toMatch(/^sl_auth=0;/);
    expect(await res.text()).toBe('null');
  });

  it('a signed-in session answer sets 1', async () => {
    authGet.mockResolvedValue(new Response('{"user":{"id":"u1"}}'));
    const res = await (await route()).GET(req('/api/auth/session'));
    expect(markers(res)[0]).toMatch(/^sl_auth=1;/);
  });

  it('a failed session answer leaves the marker alone', async () => {
    authGet.mockResolvedValue(new Response('{"message":"There was a problem"}', { status: 500 }));
    const res = await (await route()).GET(req('/api/auth/session'));
    expect(markers(res)).toHaveLength(0);
  });

  it('a sign-in callback that sets the session cookie sets 1, even on a redirect', async () => {
    const redirect = new Response(null, {
      status: 302,
      headers: { location: 'https://sourcelibrary.org/', 'set-cookie': '__Secure-authjs.session-token=eyJ; Path=/; HttpOnly; Secure' },
    });
    authGet.mockResolvedValue(redirect);
    const res = await (await route()).GET(req('/api/auth/callback/nodemailer?token=t&email=e'));
    expect(res.status).toBe(302);
    expect(markers(res)[0]).toMatch(/^sl_auth=1;/);
  });

  it('a sign-in on an immutable redirect still sets 1', async () => {
    const redirect = Response.redirect('https://sourcelibrary.org/', 302);
    // Response.redirect has immutable headers; give it a session cookie the only way possible.
    const withCookie = new Proxy(redirect, {
      get(target, prop) {
        if (prop === 'headers') {
          const h = new Headers(target.headers);
          h.append('set-cookie', '__Secure-authjs.session-token=eyJ; Path=/');
          return new Proxy(h, { get(t, p) { if (p === 'append') return () => { throw new TypeError('immutable'); }; const v = Reflect.get(t, p); return typeof v === 'function' ? v.bind(t) : v; } });
        }
        const v = Reflect.get(target, prop);
        return typeof v === 'function' ? v.bind(target) : v;
      },
    });
    authGet.mockResolvedValue(withCookie as Response);
    const res = await (await route()).GET(req('/api/auth/callback/google?code=c&state=s&iss=https%3A%2F%2Faccounts.google.com'));
    expect(markers(res)[0]).toMatch(/^sl_auth=1;/);
  });

  it('a credentials sign-in (POST) that sets the session cookie sets 1', async () => {
    authPost.mockResolvedValue(new Response('{}', { headers: { 'set-cookie': '__Secure-authjs.session-token=eyJ; Path=/' } }));
    const res = await (await route()).POST(req('/api/auth/callback/code', 'POST'));
    expect(markers(res)[0]).toMatch(/^sl_auth=1;/);
  });

  it('sign-out sets 0', async () => {
    authPost.mockResolvedValue(new Response('{}', { headers: { 'set-cookie': '__Secure-authjs.session-token=; Path=/; Max-Age=0' } }));
    const res = await (await route()).POST(req('/api/auth/signout', 'POST'));
    expect(markers(res)).toHaveLength(1);
    expect(markers(res)[0]).toMatch(/^sl_auth=0;/);
  });

  it('other auth answers carry no marker', async () => {
    authGet.mockResolvedValue(new Response('{"csrfToken":"x"}', { headers: { 'set-cookie': '__Host-authjs.csrf-token=x; Path=/' } }));
    const res = await (await route()).GET(req('/api/auth/csrf'));
    expect(markers(res)).toHaveLength(0);
  });
});
