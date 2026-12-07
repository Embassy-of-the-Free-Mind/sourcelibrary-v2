// PRIOR ART: src/lib/page-report.ts — the reader's "report a problem with this page" row,
// a structured `page_report` object beside the message; it describes a page of a book and
// has no place for "I could not sign in". src/lib/feedback-alert.ts already tells kinds
// apart by message prefix ("Translation requested for ..."), which is the shape used here.
//
// A reader's report that sign-in did not work (v3 #1722). The prefix is the whole contract:
// the form (src/components/auth/SignInProblemReport.tsx) writes it and the alert
// (src/lib/feedback-alert.ts) reads it, so both import it from this file. Kept free of
// server imports because the form is a client component.

const SIGNIN_PROBLEM_PREFIX = 'Sign-in problem (';

/**
 * The feedback message for one report. `context` is where the reader was stuck: an Auth.js
 * error code (`Configuration`, `Verification`, ...), `link-not-arrived`, or `signin-page`.
 * It is cut to plain characters because /auth/error takes it from the URL, and coerced to a
 * string because a repeated `?error=` arrives there as an array.
 */
export function signInProblemMessage(context: unknown, details: string): string {
  const where = String(context ?? '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 40) || 'unknown';
  return `${SIGNIN_PROBLEM_PREFIX}${where}): ${details.trim() || 'no details left'}`;
}

export function isSignInProblem(message: string): boolean {
  return message.startsWith(SIGNIN_PROBLEM_PREFIX);
}
