import Link from 'next/link';
import { cookies, headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { auth } from '@/lib/auth';
import { CALLBACK_URL_COOKIES, returnAddressFromCookie } from '@/lib/auth-redirect';
import { isInAppBrowser as detectInApp, preferredBrowser } from '@/lib/in-app-browser';
import AuthErrorCapture from './AuthErrorCapture';
import SignInForm from '@/components/auth/SignInForm';
import SignInProblemReport from '@/components/auth/SignInProblemReport';

// NextAuth (Auth.js v5) redirects here with ?error=<code>. The codes we
// actually see in production: `Verification` (single-use magic-link token
// already spent or expired) and `Configuration` (the Google round-trip failed
// on the way back).
//
// Measured over 14 days to 2026-12-03 (#1722): 51 of 96 visits here were
// readers who had ALREADY signed in from the same browser. Their one-time
// callback URL was requested a second time (Back from /welcome, a restored tab,
// a second click on the emailed link), Auth.js rejected the replay, and a
// signed-in reader was shown an error. So a visitor with a live session is sent
// on to where they were going, and sees no error.
//
// Everyone else gets the sign-in form itself under one sentence, so the next
// try is one step away instead of a page that links to a page: `Verification`
// under the 24-hour single-use rule (#77; the address is prefilled from what
// /auth/confirm stored for this tab), the handshake codes and a missing code
// under "Sign-in did not finish" (#1722). Codes that are a decision and not a
// failed attempt (`AccessDenied`, the account-creation limits, and any code
// this page does not know) keep their own card, with the reader's report link
// under it. The form carries its own report link and in-app-browser warning.

/** A sign-in that failed on the way back from the provider, or carried no code at all. */
const INTERRUPTED_CODES = new Set(['Configuration', 'OAuthCallback', 'Callback', 'OAuthCallbackError']);

function describe(error: string | undefined, isInAppBrowser: boolean, browserName: 'Safari' | 'Chrome') {
  const openHint = `You appear to be in an in-app browser. Tap the ⋯ menu and choose “Open in ${browserName}”, then sign in there.`;

  switch (error) {
    // Account-creation limits (src/lib/signup-guard.ts, #1470).
    case 'InboxAlreadyUsed':
      return {
        title: 'You already have an account',
        body: 'An account already exists for this inbox under another spelling of the address (for example without the “+” part, or without dots in a Gmail address). Please sign in with that address.',
        cta: 'Sign in',
      };
    case 'TooManyAccounts':
      return {
        title: 'Too many new accounts from this network',
        body: 'Too many accounts were created from your network today. If you already have an account, sign in with it; otherwise try again tomorrow, or contact us.',
        cta: 'Sign in',
      };
    case 'AccessDenied':
      return {
        title: 'Access denied',
        body: 'You don’t currently have access with that account. If you think this is a mistake, try a different account or contact us.',
        cta: 'Try a different account',
      };
    default:
      return {
        title: 'Sign-in failed',
        body: isInAppBrowser
          ? `Something went wrong during sign-in. ${openHint}`
          : 'Something went wrong during sign-in. The link may have expired or already been used.',
        cta: 'Try again',
      };
  }
}

export default async function AuthErrorPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string | string[] }>;
}) {
  // Next.js 16: searchParams arrives as a Promise and must be awaited. A
  // repeated `?error=` arrives as an array; the first one is the code.
  const { error: rawError } = await searchParams;
  const error = Array.isArray(rawError) ? rawError[0] : rawError;
  const failedAttempt = !error || error === 'Verification' || INTERRUPTED_CODES.has(error);

  const requestHeaders = await headers();
  const host = (requestHeaders.get('x-forwarded-host') || requestHeaders.get('host') || 'sourcelibrary.org').split(',')[0].trim();
  const proto = (requestHeaders.get('x-forwarded-proto') || 'https').split(',')[0].trim();
  const origin = `${proto}://${host}`;
  const jar = await cookies();
  const started = CALLBACK_URL_COOKIES.map((name) => jar.get(name)?.value).find(Boolean);
  const back = returnAddressFromCookie(started, origin);

  if (failedAttempt) {
    // A session check that itself fails must not hide the page: show the form.
    let signedIn = false;
    try {
      signedIn = !!(await auth())?.user;
    } catch (err) {
      console.error('[auth] session check on /auth/error failed:', err);
    }
    if (signedIn) {
      // Kept in the function log: these visits no longer write an error row.
      console.info(`[auth] /auth/error (${error || 'no code'}) reached with a live session; sent on`);
      redirect(back);
    }
  }

  if (error === 'Verification') {
    return (
      <>
        <AuthErrorCapture code={error} />
        <SignInForm locale="en" variant="expiredLink" />
      </>
    );
  }

  if (failedAttempt) {
    return (
      <>
        <AuthErrorCapture code={error} />
        <SignInForm locale="en" variant="interrupted" defaultCallbackUrl={back === origin ? null : back} />
      </>
    );
  }

  const ua = requestHeaders.get('user-agent') || '';
  const isInAppBrowser = detectInApp(ua);

  const { title, body, cta } = describe(error, isInAppBrowser, preferredBrowser(ua));

  return (
    <div className="min-h-screen relative flex items-center justify-center">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src="/auth-bg.jpg"
        alt=""
        className="absolute inset-0 w-full h-full object-cover"
      />
      <div className="absolute inset-0 bg-black/50" />

      <AuthErrorCapture code={error} />
      <div className="relative z-10 w-full max-w-md p-8 rounded-2xl text-center bg-white/95 backdrop-blur-sm border border-white/20 mx-4">
        <svg className="w-12 h-12 mx-auto mb-4" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
          <circle cx="12" cy="12" r="10" stroke="var(--text-primary)" strokeWidth="1" />
          <circle cx="12" cy="12" r="7" stroke="var(--text-primary)" strokeWidth="1" />
          <circle cx="12" cy="12" r="4" stroke="var(--text-primary)" strokeWidth="1" />
        </svg>
        <h1 className="text-2xl font-medium mb-2" style={{ color: 'var(--text-primary)' }}>
          {title}
        </h1>
        <p className="text-base mb-6" style={{ color: 'var(--text-muted)' }}>
          {body}
        </p>
        <div className="space-y-3">
          <Link
            href="/auth/signin"
            className="inline-block w-full px-4 py-3 rounded-lg font-medium transition-all hover:opacity-90"
            style={{ background: 'var(--accent-rust)', color: '#ffffff' }}
          >
            {cta}
          </Link>
          <Link
            href="/"
            className="block text-sm underline"
            style={{ color: 'var(--text-muted)' }}
          >
            Return to library
          </Link>
        </div>
        {/* The reader's own report that sign-in failed; pages us at once (#1722). */}
        <SignInProblemReport context={error || 'unknown'} />
      </div>
    </div>
  );
}
