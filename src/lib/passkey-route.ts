/**
 * What every /api/passkeys/* route does first (#1763): the flag, the host, the
 * per-network limit, the challenge cookie, and the signed-in account.
 *
 * Flag off, or a host that is not the main site: 404, before any lookup, so
 * with the flag off no passkey route answers at all.
 *
 * PRIOR ART: src/lib/auth-helpers.ts withAuth — wraps a handler with a role
 *   check from auth(); these routes also need the time of the sign-in (the
 *   fresh-sign-in rule), which only the JWT holds, and a 404 (not 401) when the
 *   flag is off. src/lib/rate-limit.ts is reused for the limits.
 */
import { NextResponse } from 'next/server';
import { getToken } from 'next-auth/jwt';
import { passkeysEnabled } from './passkey-flag';
import { CHALLENGE_COOKIE, CHALLENGE_TTL_MS, relyingPartyFor, type RelyingParty } from './passkeys';
import { publicUrl } from './public-origin';
import { checkRateLimitShared, getClientIp } from './rate-limit';

export function notFound(): Response {
  return NextResponse.json({ error: 'Not found' }, { status: 404 });
}

/**
 * The relying party for this request, or a 404 to return. The host comes from publicUrl(), not request.url: under a
 * plain `next start` (the app box, #1987) request.url carries the bind address (https://localhost:3301), so every
 * passkey route answered 404 there. On Vercel SL_PUBLIC_ORIGIN is unset and publicUrl() is request.url exactly.
 */
export function passkeyGate(request: Request): RelyingParty | Response {
  if (!passkeysEnabled()) return notFound();
  const rp = relyingPartyFor(publicUrl('/', request).href);
  return rp ?? notFound();
}

/**
 * Per-network hourly limit, shared across instances, taken before any lookup.
 * Returns a 429 to send, or null to go on.
 */
export async function passkeyLimit(request: Request, name: string, limit: number): Promise<Response | null> {
  const rl = await checkRateLimitShared({ name: `passkey-${name}`, limit, windowSeconds: 3600 }, getClientIp(request));
  if (rl.allowed) return null;
  return NextResponse.json({ error: 'Too many tries. Wait a little, or sign in with email or Google.' }, { status: 429, headers: { 'Retry-After': String(rl.retryAfter) } });
}

function cookieValue(request: Request, name: string): string | null {
  const header = request.headers.get('cookie') || '';
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    if (part.slice(0, i).trim() === name) {
      try {
        return decodeURIComponent(part.slice(i + 1).trim());
      } catch {
        return null;
      }
    }
  }
  return null;
}

export function challengeNonce(request: Request): string | null {
  return cookieValue(request, CHALLENGE_COOKIE);
}

/**
 * Bind a challenge to this browser: httpOnly, host-only, SameSite=Strict,
 * five minutes. Path `/api` so the Auth.js callback (/api/auth/callback/passkey)
 * receives it too: the sign-in ticket must come back from the same browser.
 */
export function setChallengeCookie(response: NextResponse, nonce: string, rp: RelyingParty): void {
  response.cookies.set(CHALLENGE_COOKIE, nonce, {
    httpOnly: true,
    sameSite: 'strict',
    secure: rp.origin.startsWith('https:'),
    path: '/api',
    maxAge: Math.floor(CHALLENGE_TTL_MS / 1000),
  });
}

export interface PasskeySession {
  userId: string;
  email: string;
  /** ms since epoch of the sign-in that made this session, when known. */
  authTime: number | null;
}

/**
 * The signed-in account, read from the session cookie only (an Authorization
 * header is not accepted here). Null when signed out.
 */
export async function passkeySession(request: Request): Promise<PasskeySession | null> {
  const cookie = request.headers.get('cookie');
  if (!cookie || !process.env.AUTH_SECRET) return null;
  const token = await getToken({
    req: { headers: new Headers({ cookie }) },
    secret: process.env.AUTH_SECRET,
    secureCookie: process.env.NODE_ENV === 'production',
  });
  if (!token || typeof token.id !== 'string' || typeof token.email !== 'string') return null;
  const authTime = (token as { authTime?: unknown }).authTime;
  return { userId: token.id, email: token.email, authTime: typeof authTime === 'number' ? authTime : null };
}
