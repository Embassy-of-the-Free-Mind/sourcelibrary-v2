/**
 * Post-sign-in redirect resolution for NextAuth.
 *
 * Sign-in lives only on the apex (`sourcelibrary.org/auth/signin`). Partner
 * reading rooms — bph.sourcelibrary.org and the tenants that follow — have no
 * sign-in page of their own, so a cataloguer signing in from a tenant
 * subdomain has to be sent back across an origin boundary afterwards.
 *
 * NextAuth's default `redirect` callback allows only relative URLs and URLs
 * whose origin equals `baseUrl`; anything else silently falls back to
 * `baseUrl`. That drops BPH editors on the main site after sign-in with no
 * explanation, which is indistinguishable from "signing in didn't work"
 * (#3468 — it cost a BPH librarian an hour before she wrote in).
 *
 * The session cookie is already shared across `.sourcelibrary.org` (see the
 * cookies block in `auth.ts`), so the session genuinely does carry to the
 * subdomain. Only the redirect was blocking the return trip.
 *
 * This module is deliberately dependency-free so it can be unit-tested
 * without pulling in the Mongo adapter that `auth.ts` imports.
 */

const APEX = 'sourcelibrary.org';

/**
 * Is this a Source Library host we're willing to hand a session back to?
 *
 * Exact-match the apex, or require a literal `.` before it, so lookalikes
 * fail closed:
 *   - `evilsourcelibrary.org`      → false (no dot separator)
 *   - `sourcelibrary.org.evil.com` → false (doesn't end with the apex)
 *   - `https://sourcelibrary.org@evil.com` → false (URL parses host as evil.com)
 *
 * HTTPS only: an http:// target would strip the `__Secure-` cookie's
 * protection and is never a real destination in production.
 */
export function isSourceLibraryHost(url: URL): boolean {
  if (url.protocol !== 'https:') return false;
  return url.hostname === APEX || url.hostname.endsWith(`.${APEX}`);
}

/**
 * Resolve where to send someone after they sign in.
 *
 * Order matters: relative paths resolve against `baseUrl` (NextAuth's own
 * behaviour), then same-origin absolutes pass through, then — the part we
 * add — any other `*.sourcelibrary.org` host. Everything else, including
 * anything unparseable, falls back to `baseUrl` rather than throwing, so a
 * malformed callbackUrl degrades to "you land on the homepage signed in"
 * instead of a 500 on the auth callback.
 */
export function resolvePostSignInRedirect(url: string, baseUrl: string): string {
  if (url.startsWith('/')) return `${baseUrl}${url}`;

  try {
    const target = new URL(url);
    if (target.origin === baseUrl) return url;
    if (isSourceLibraryHost(target)) return target.toString();
  } catch {
    // Not a URL at all — fall through.
  }

  return baseUrl;
}

/**
 * The return address of the sign-in this browser last started, or `baseUrl`
 * when there is none worth returning to (#1722).
 *
 * Two callers. `/auth/error` uses it for a reader who arrives signed in: about
 * half of all error-page visits are readers whose sign-in had just worked (the
 * one-time callback URL was requested a second time: Back from `/welcome`, a
 * restored tab, a second click on the emailed link), and they are sent on to
 * where they were going instead of being shown an error. The auth route uses it
 * to keep the return address when it sends a reader back to the sign-in form.
 *
 * `callbackCookie` is the value of Auth.js's callback-url cookie. It goes
 * through the same allowlist as a real sign-in. An address back into the
 * sign-in pages or the auth API would loop, so those fall back to `baseUrl`.
 */
export function returnAddressFromCookie(callbackCookie: string | null | undefined, baseUrl: string): string {
  if (!callbackCookie) return baseUrl;
  const resolved = resolvePostSignInRedirect(callbackCookie, baseUrl);
  try {
    // Compared decoded and lower-cased: `/%61uth/error` routes to the same page.
    const path = decodeURIComponent(new URL(resolved).pathname).toLowerCase();
    if (path === '/auth' || path.startsWith('/auth/') || path.startsWith('/api/auth/')) return baseUrl;
  } catch {
    return baseUrl;
  }
  return resolved;
}

export type OAuthCallbackReply =
  /** The provider answered with an error and no code: the reader cancelled, or the provider refused. */
  | { kind: 'provider_error'; error: string }
  /** A reply with no `iss`. Auth.js will reject it; `names` (never values) says what did arrive. */
  | { kind: 'missing_issuer'; names: string[] }
  | { kind: 'ok' };

/**
 * Classify the query string of an OAuth callback before Auth.js sees it (#1722).
 *
 * Google's discovery document says it sends `iss` on every reply, so the OAuth
 * library checks `iss` BEFORE it checks `error`. Google's error replies (a
 * cancelled consent screen: `error=access_denied`) carry no `iss`, so the
 * library throws on the missing issuer, Auth.js reports a server fault, and the
 * reader lands on `/auth/error?error=Configuration` for having pressed Cancel.
 * The route handler uses this to send that reader back to the sign-in form.
 *
 * Only names and the provider's error code are returned. `code` and `state`
 * values are one-time secrets and never leave this function.
 */
export function classifyOAuthCallback(params: URLSearchParams): OAuthCallbackReply {
  const error = params.get('error');
  if (error && !params.get('code')) {
    return { kind: 'provider_error', error: error.replace(/[^a-z0-9_.-]/gi, '').slice(0, 40) };
  }
  if (!params.get('iss')) {
    return { kind: 'missing_issuer', names: [...new Set(params.keys())].map((k) => k.replace(/[^a-z0-9_.-]/gi, '').slice(0, 30)).sort() };
  }
  return { kind: 'ok' };
}

/** Auth.js's callback-url cookie: `__Secure-` prefixed over https, bare in local dev. */
export const CALLBACK_URL_COOKIES = ['__Secure-authjs.callback-url', 'authjs.callback-url'] as const;
