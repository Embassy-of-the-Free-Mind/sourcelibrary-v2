/**
 * Throwaway-inbox domains refused at the magic-link sign-in (#1470).
 *
 * Why: per-account caps (20 downloads a day, reader and image budgets) only
 * fence bulk if accounts cost something. A magic link to a throwaway inbox
 * makes an account free, so one person can hold hundreds. This list covers the
 * big public throwaway services; it is not meant to be complete. Forwarding
 * services that give a person a permanent alias (addy.io / anonaddy,
 * spamgourmet, SimpleLogin, Firefox Relay, iCloud Hide My Email) are NOT
 * throwaway inboxes and stay off it. Google
 * sign-ins are not checked here (a Google account carries its own cost).
 *
 * PRIOR ART: none — searched src/ and scripts/ for "disposable" and "throwaway";
 * only unrelated 3-D scene code matched. A maintained npm list was considered
 * and left out: a new dependency needs provenance review, and a short list
 * catches the services a scripted sign-up actually uses.
 */

export const DISPOSABLE_EMAIL_DOMAINS: ReadonlySet<string> = new Set([
  '10minutemail.com', '10minutemail.net', '20minutemail.com',
  'burnermail.io', 'byom.de', 'discard.email', 'dispostable.com', 'dropmail.me',
  'emailondeck.com', 'fakeinbox.com', 'getairmail.com', 'getnada.com',
  'guerrillamail.biz', 'guerrillamail.com', 'guerrillamail.de', 'guerrillamail.info',
  'guerrillamail.net', 'guerrillamail.org', 'guerrillamailblock.com', 'grr.la',
  'harakirimail.com', 'inboxkitten.com', 'mail.tm', 'mailcatch.com', 'maildrop.cc',
  'mailinator.com', 'mailinator.net', 'mailnesia.com', 'mailpoof.com', 'mintemail.com',
  'mohmal.com', 'moakt.com', 'mytemp.email', 'nada.email', 'pokemail.net',
  'sharklasers.com', 'spam4.me', 'temp-mail.io', 'temp-mail.org',
  'tempail.com', 'tempmail.com', 'tempmail.dev', 'tempmail.net', 'tempmailo.com',
  'tempr.email', 'throwawaymail.com', 'tmail.ws', 'tmpmail.net', 'tmpmail.org',
  'trashmail.com', 'trashmail.de', 'trashmail.net', 'wegwerfmail.de', 'yopmail.com',
  'yopmail.fr', 'yopmail.net',
]);

/** True when the address's domain, or a parent of it, is a known throwaway service. */
export function isDisposableEmail(email: string | null | undefined): boolean {
  if (!email) return false;
  const at = email.lastIndexOf('@');
  if (at < 0) return false;
  const labels = email.slice(at + 1).trim().toLowerCase().replace(/\.$/, '').split('.');
  for (let i = 0; i < labels.length - 1; i++) {
    if (DISPOSABLE_EMAIL_DOMAINS.has(labels.slice(i).join('.'))) return true;
  }
  return false;
}
