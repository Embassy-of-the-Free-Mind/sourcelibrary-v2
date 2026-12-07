/**
 * How our own sign-in guards tell the sign-in form WHY they refused.
 *
 * next-auth's client `signIn(provider, { redirect: false })` reads the reason
 * from the response as `new URL(data.url).searchParams.get('error')`. A refusal
 * whose JSON body has no `url` makes that line throw, the form's catch runs,
 * and the reader sees the generic "could not send, try again" whatever the
 * reason was. That is how the 429 message written for the magic-link limit
 * never reached anyone (found on #1492, 2026-12-03). So every guard refusal
 * carries a `url` with an `error` code, and the form maps the code to a
 * sentence. The url is only parsed, never opened.
 *
 * PRIOR ART: none — searched src/ for "searchParams.get('error')" and
 * "X-Auth-Return-Redirect"; src/app/auth/error/page.tsx maps NextAuth's own
 * codes for the full-page case, not the in-form one.
 */

// The last two come from the signIn callback (src/lib/signup-guard.ts, #1470): at the
// link-send step its redirect to /auth/error?error=… arrives here as the result's error.
export const SIGNIN_REFUSALS = ['RateLimited', 'DisposableEmail', 'VerificationFailed', 'InboxAlreadyUsed', 'TooManyAccounts'] as const;
export type SignInRefusal = (typeof SIGNIN_REFUSALS)[number];

/** The JSON body of a guard refusal: a message for logs and curl, and the url the client reads the code from. */
export function refusalBody(origin: string, code: SignInRefusal, message: string): { error: string; url: string } {
  return { error: message, url: `${origin}/auth/signin?error=${code}` };
}

/** The code a `signIn(..., { redirect: false })` result carries, or null when it is not one of ours. */
export function refusalOf(result: { error?: string | null; status?: number } | null | undefined): SignInRefusal | null {
  const e = result?.error;
  if (e && (SIGNIN_REFUSALS as readonly string[]).includes(e)) return e as SignInRefusal;
  return null;
}
