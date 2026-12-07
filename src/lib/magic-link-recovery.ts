/**
 * Small pure helpers for getting a reader through an emailed sign-in link that
 * did not work: the "Check your email" card (resend, Google shortcut) and the
 * expired-link pages (/auth/error?error=Verification, /auth/confirm failure).
 * #77 item 3: 183 addresses a month ask for a link and never click it, about
 * two in three of them gmail.com.
 *
 * PRIOR ART: src/lib/email-typo.ts — domain-typo hints before sending; it has no
 *   notion of a provider or of a spent link, so it does not fit. src/app/auth/confirm/page.tsx
 *   isSafeNext() validates the callback for forwarding; this only reads the
 *   address out of it for a prefill and never forwards anything.
 */

/** Seconds the "Send the link again" button stays disabled after each send. */
export const RESEND_COOLDOWN_SECONDS = 60;

/** sessionStorage key: the address and return path of the last link opened in this tab. */
export const LAST_LINK_STORAGE_KEY = 'sl_last_signin_link';

const GOOGLE_MAIL_DOMAINS = new Set(['gmail.com', 'googlemail.com']);

/** True when the address is a Google-hosted consumer mailbox, so "Continue with Google" works for it. */
export function isGoogleMailAddress(email: string | null | undefined): boolean {
  if (!email) return false;
  const at = email.trim().lastIndexOf('@');
  if (at < 1) return false;
  return GOOGLE_MAIL_DOMAINS.has(email.trim().slice(at + 1).toLowerCase());
}

// Deliberately loose: this only decides whether to PREFILL an input the reader
// can see and edit, never whether to send anything.
const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * Read the address and return path out of an Auth.js email callback URL
 * (`/api/auth/callback/nodemailer?callbackUrl=…&token=…&email=…`). Returns
 * nulls for anything that does not parse. The token is never returned.
 */
export function readMagicLinkCallback(next: string | null | undefined): {
  email: string | null;
  callbackUrl: string | null;
} {
  if (!next) return { email: null, callbackUrl: null };
  let u: URL;
  try {
    u = new URL(next);
  } catch {
    return { email: null, callbackUrl: null };
  }
  const email = u.searchParams.get('email')?.trim() || null;
  const callbackUrl = u.searchParams.get('callbackUrl') || null;
  return {
    email: email && EMAIL_SHAPE.test(email) ? email : null,
    callbackUrl,
  };
}
