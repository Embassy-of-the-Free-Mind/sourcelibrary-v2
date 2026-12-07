/**
 * The signed-out marker (#1802): a readable cookie that lets a page skip asking
 * `/api/auth/session` when the server has already said this browser is signed out.
 *
 * PRIOR ART: src/app/api/auth/[...nextauth]/route.ts (appends Set-Cookie on sign-out
 * for legacy cookies — the place this hooks into, not a marker); src/lib/preview-credential.ts
 * and src/lib/reader-activity.ts (read the httpOnly session cookie server-side, which a page
 * cannot do). None — searched src/lib and src/components for a client-readable sign-in flag.
 *
 * Why it points this way round. Only `sl_auth=0` skips the call; no marker, or any other
 * value, asks as before. A marker that meant "signed in" when present would show every
 * reader signed in before it shipped as signed out: Cloudflare serves cached HTML to a
 * request that carries the session cookie (`cf-cache-status: HIT` on /collections and
 * /gallery, 2026-12-03), so nothing of ours runs before that reader's first page renders.
 *
 * Who writes it. Only the server, and only from a real answer, in the auth route:
 *   - `GET /api/auth/session` answering `null` → 0; answering a user → 1.
 *   - any `/api/auth/*` response that sets a session-token cookie → 1, that clears one → 0.
 * So a `0` can only follow an answer that said "signed out", and every sign-in path
 * (they all end in an `/api/auth/*` response that sets the session cookie) overwrites it.
 *
 * The invariant: a signed-in reader is never shown as signed out. Anything this module
 * cannot read with certainty answers "ask".
 */

export const AUTH_MARKER_COOKIE = 'sl_auth';

/** 30 days, the session's own lifetime. An expired marker only means one more ask. */
export const AUTH_MARKER_MAX_AGE_S = 30 * 24 * 60 * 60;

/** NextAuth session-token cookie names, plain and prefixed, whole or chunked (`.0`, `.1`…). */
const SESSION_COOKIE_RE = /^(?:__Secure-|__Host-)?(?:authjs|next-auth)\.session-token(?:\.\d+)?$/;

/**
 * True only when the cookie string holds at least one `sl_auth` and every one of them
 * is exactly `0`. A host-only and a domain cookie of the same name can both be present;
 * if either says anything but `0`, the page asks.
 */
export function markerSaysSignedOut(cookieHeader: string | null | undefined): boolean {
  if (!cookieHeader) return false;
  let seen = 0;
  for (const part of cookieHeader.split(';')) {
    const eq = part.indexOf('=');
    if (eq < 0) continue;
    if (part.slice(0, eq).trim() !== AUTH_MARKER_COOKIE) continue;
    seen += 1;
    if (part.slice(eq + 1).trim() !== '0') return false;
  }
  return seen > 0;
}

/**
 * What a response's Set-Cookie lines do to the session: `'in'` when one sets a
 * session-token cookie with a value, `'out'` when they only clear it, `null` when
 * they do not touch it.
 */
export function sessionCookieChange(setCookies: readonly string[]): 'in' | 'out' | null {
  let cleared = false;
  for (const line of setCookies) {
    const first = line.split(';')[0];
    const eq = first.indexOf('=');
    if (eq < 0) continue;
    if (!SESSION_COOKIE_RE.test(first.slice(0, eq).trim())) continue;
    const value = first.slice(eq + 1).trim();
    const attrs = line.toLowerCase();
    const expired = /;\s*max-age=\s*(?:0|-\d+)\s*(?:;|$)/.test(attrs)
      || /;\s*expires=thu, 01 jan 1970/.test(attrs);
    if (value && !expired) return 'in';
    cleared = true;
  }
  return cleared ? 'out' : null;
}

/**
 * What a `GET /api/auth/session` body says: `'in'` for a session with a user, `'out'`
 * for `null` or `{}` (NextAuth's two signed-out answers), `null` for anything else.
 */
export function sessionBodyState(body: string): 'in' | 'out' | null {
  const text = body.trim();
  if (text === 'null' || text === '{}') return 'out';
  try {
    const parsed = JSON.parse(text) as { user?: unknown } | null;
    if (parsed && typeof parsed === 'object' && parsed.user) return 'in';
  } catch {
    // not JSON: say nothing
  }
  return null;
}

/**
 * The Set-Cookie line for the marker. Scoped like the session cookie (src/lib/auth.ts):
 * `.sourcelibrary.org` on production, so the apex and the tenant subdomains share it;
 * host-only on previews and localhost.
 */
export function markerSetCookie(state: 'in' | 'out', env: CookieScope): string {
  const parts = [
    `${AUTH_MARKER_COOKIE}=${state === 'in' ? '1' : '0'}`,
    'Path=/',
    `Max-Age=${AUTH_MARKER_MAX_AGE_S}`,
    'SameSite=Lax',
  ];
  if (env.secure) parts.push('Secure');
  if (env.shared) parts.push('Domain=.sourcelibrary.org');
  return parts.join('; ');
}

/** How the session cookie is scoped: `SESSION_COOKIE_SCOPE` in src/lib/auth.ts. */
export interface CookieScope { shared: boolean; secure: boolean }

/** Read the Set-Cookie lines of a Response, whatever the runtime offers. */
function setCookieLines(headers: Headers): string[] {
  const h = headers as Headers & { getSetCookie?: () => string[] };
  if (typeof h.getSetCookie === 'function') return h.getSetCookie();
  const joined = headers.get('set-cookie');
  return joined ? [joined] : [];
}

/**
 * Append the marker to an `/api/auth/*` response when the response says, with certainty,
 * whether this browser is signed in. Never throws: on any doubt the response is returned
 * untouched and the page keeps asking.
 */
export async function withAuthMarker(
  request: { method: string; nextUrl: { pathname: string } },
  response: Response,
  scope: CookieScope,
): Promise<Response> {
  try {
    let state = sessionCookieChange(setCookieLines(response.headers));
    const isSessionGet = request.method === 'GET' && request.nextUrl.pathname.endsWith('/api/auth/session');
    if (isSessionGet && response.status === 200) {
      const fromBody = sessionBodyState(await response.clone().text());
      // The body is the answer the page acts on, so it wins over a cookie line.
      if (fromBody) state = fromBody;
    }
    if (!state) return response;
    const line = markerSetCookie(state, scope);
    try {
      response.headers.append('Set-Cookie', line);
      return response;
    } catch {
      // Immutable headers (a Response.redirect). A sign-in must still overwrite a
      // stale `0`, so copy the response rather than drop the marker.
      const copy = new Response(response.body, {
        status: response.status,
        statusText: response.statusText,
        headers: new Headers(response.headers),
      });
      copy.headers.append('Set-Cookie', line);
      return copy;
    }
  } catch {
    return response;
  }
}
