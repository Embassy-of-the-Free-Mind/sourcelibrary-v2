import { handlers, SESSION_COOKIE_SCOPE } from '@/lib/auth';
import { NextResponse, type NextRequest } from 'next/server';
import { checkRateLimitShared, getClientIp } from '@/lib/rate-limit';
import { verifyTurnstile, turnstileEnabled, TURNSTILE_FIELD } from '@/lib/turnstile';
import { isDisposableEmail } from '@/lib/disposable-email';
import { refusalBody } from '@/lib/signin-refusal';
import clientPromise from '@/lib/mongodb-client';
import { CALLBACK_URL_COOKIES, classifyOAuthCallback, returnAddressFromCookie } from '@/lib/auth-redirect';
import { publicUrl } from '@/lib/public-origin';
import { withAuthMarker } from '@/lib/auth-marker';

// An OAuth provider's callback (`/api/auth/callback/google`), not the emailed
// link's (`/callback/nodemailer`), whose query has no `iss` by design.
const OAUTH_CALLBACK_RE = /\/api\/auth\/callback\/(?!nodemailer$)[a-z0-9_-]+$/i;

// Auth.js handles every GET. One case is answered first (#1722): a provider
// reply that is an error with no code, which is what Google sends when the
// reader presses Cancel. The OAuth library rejects it for its missing `iss`
// before it reads `error`, so Auth.js called it a server fault and sent the
// reader to /auth/error?error=Configuration. They go back to the sign-in form
// instead, with the return address of the sign-in they started.
export async function GET(request: NextRequest) {
  if (OAUTH_CALLBACK_RE.test(request.nextUrl.pathname)) {
    const reply = classifyOAuthCallback(request.nextUrl.searchParams);
    if (reply.kind === 'provider_error') {
      console.warn(`[auth] provider error reply on ${request.nextUrl.pathname}: ${reply.error}`);
      const target = publicUrl('/auth/signin', request);
      target.searchParams.set('error', 'OAuthCallbackError');
      const started = CALLBACK_URL_COOKIES.map((name) => request.cookies.get(name)?.value).find(Boolean);
      const back = returnAddressFromCookie(started, target.origin);
      if (back !== target.origin) target.searchParams.set('callbackUrl', back);
      return NextResponse.redirect(target, 302);
    }
    if (reply.kind === 'missing_issuer') {
      // Auth.js will reject this one. The log keeps no query string, so say
      // which parameters did arrive (names only: `code` and `state` are secrets).
      console.warn(`[auth] callback without iss on ${request.nextUrl.pathname}; parameters: ${reply.names.join(',') || '(none)'}`);
    }
  }
  // The signed-out marker (#1802): a session answer, or a response that sets or
  // clears the session cookie, also says so in a cookie the page can read.
  return withAuthMarker(request, await handlers.GET(request), SESSION_COOKIE_SCOPE);
}

// Abuse guard for the magic-link send. POSTing to /signin/nodemailer makes us
// send (and pay Resend for) a verification email, so it's the cheap-to-abuse,
// real-cost endpoint in the auth flow. Two layers, both fail-open so a limiter
// or Cloudflare outage can never wall sign-in:
//   1. A SHARED per-IP rate limit (global across lambdas, unlike the in-memory
//      one) — caps email blasts even with Turnstile off.
//   2. Cloudflare Turnstile verification — only when keys are configured
//      (turnstileEnabled()); a complete no-op otherwise.
// Before both: a NEW account at a throwaway inbox is refused (disposable-email.ts).
// Every refusal carries a `url` with an error code, which is the only thing the
// form can read (src/lib/signin-refusal.ts).
// Returns true if the request may proceed to NextAuth, or a Response to short-
// circuit with.
async function guardMagicLink(request: NextRequest): Promise<true | Response> {
  const ip = getClientIp(request);
  const origin = request.nextUrl.origin;

  // Read the form off a clone so the original body stream stays intact for
  // NextAuth's own handler.
  let form: FormData | null = null;
  try {
    form = await request.clone().formData();
  } catch {
    form = null;
  }

  // Throwaway inboxes make accounts free, which defeats every per-account cap (#1470).
  // Checked before the rate limit is charged, so a refused address does not use
  // up the hour. An account that already exists at such an address keeps its
  // only way in (4 of 9,510 accounts on 2026-12-03); only NEW ones are refused.
  const email = form?.get('email');
  if (typeof email === 'string' && isDisposableEmail(email) && !(await accountExists(email))) {
    return NextResponse.json(
      refusalBody(origin, 'DisposableEmail', 'Please use a permanent email address, or sign in with Google.'),
      { status: 400 },
    );
  }

  const rl = await checkRateLimitShared({ name: 'magic-link', limit: 5, windowSeconds: 3600 }, ip);
  if (!rl.allowed) {
    return NextResponse.json(
      refusalBody(origin, 'RateLimited', 'Too many sign-in requests. Please try again later.'),
      { status: 429, headers: { 'Retry-After': String(rl.retryAfter) } },
    );
  }

  if (turnstileEnabled()) {
    const v = form?.get(TURNSTILE_FIELD);
    const token = typeof v === 'string' ? v : null;
    if (!(await verifyTurnstile(token, ip))) {
      return NextResponse.json(
        refusalBody(origin, 'VerificationFailed', 'Verification failed. Please try again.'),
        { status: 403 },
      );
    }
  }

  return true;
}

// Is there already an account for this address? Asked only for a throwaway-inbox
// address. On a database error it answers true: the guard lets the request
// through, as every layer here fails open.
async function accountExists(email: string): Promise<boolean> {
  try {
    const client = await clientPromise;
    const user = await client
      .db(process.env.MONGODB_DB || 'bookstore')
      .collection('users')
      .findOne({ email: email.trim().toLowerCase() }, { projection: { _id: 1 }, maxTimeMS: 3000 });
    return !!user;
  } catch {
    return true;
  }
}

// Wrap NextAuth's POST handler so signout also clears legacy host-only
// session cookies left behind by older deployments.
//
// Context: PR #1943 added `domain: .sourcelibrary.org` to the session cookie.
// Cookie name (`__Secure-authjs.session-token`) is unchanged, but the new
// Domain attribute makes the browser store it as a separate cookie from any
// host-only cookie of the same name. Users authenticated before #1943 ended
// up with TWO cookies: NextAuth's signOut() expires the domain-scoped one,
// the host-only one survives, and they appear perpetually signed in.
//
// On every /api/auth/signout response we append Set-Cookie headers that
// expire the host-only variants too. Safe to leave in indefinitely — it's
// a no-op for users who only have one cookie.
export async function POST(request: NextRequest) {
  // Guard the magic-link send before it reaches NextAuth (and before any email
  // is sent). Other auth POSTs (csrf, callbacks, Google, signout) pass through.
  if (request.nextUrl.pathname.endsWith('/signin/nodemailer')) {
    const guard = await guardMagicLink(request);
    if (guard !== true) return guard;
  }

  const response = await handlers.POST(request);

  if (request.nextUrl.pathname.endsWith('/signout')) {
    response.headers.append(
      'Set-Cookie',
      '__Secure-authjs.session-token=; Path=/; Max-Age=0; Secure; HttpOnly; SameSite=Lax',
    );
    response.headers.append(
      'Set-Cookie',
      '__Secure-authjs.callback-url=; Path=/; Max-Age=0; Secure; SameSite=Lax',
    );
    // Older NextAuth v4 cookie names, just in case.
    response.headers.append(
      'Set-Cookie',
      '__Secure-next-auth.session-token=; Path=/; Max-Age=0; Secure; HttpOnly; SameSite=Lax',
    );
    response.headers.append(
      'Set-Cookie',
      '__Secure-next-auth.callback-url=; Path=/; Max-Age=0; Secure; SameSite=Lax',
    );
  }

  return withAuthMarker(request, response, SESSION_COOKIE_SCOPE);
}
