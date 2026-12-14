/**
 * Can this browser, on this host, offer "Sign in with a passkey"? (#1763)
 *
 * No when: the browser has no WebAuthn (`window.PublicKeyCredential`); it is an
 * in-app browser (Instagram, Facebook, …), where passkeys mostly do not work
 * and a button that does nothing is worse than none; or the page is on a
 * partner subdomain (`*.sourcelibrary.org`), where passkeys are not offered in
 * this round. Pure and tiny: SignInForm and the /account page import it, and
 * everything else about passkeys loads only after it says yes.
 *
 * PRIOR ART: src/lib/in-app-browser.ts — reused for the in-app test; it does not
 *   know about WebAuthn or hosts.
 */
import { isInAppBrowser } from './in-app-browser';

/** Passkeys are offered on the main site only in this round, never on a partner subdomain. */
export function passkeyHostAllowed(hostname: string): boolean {
  return !hostname.toLowerCase().endsWith('.sourcelibrary.org');
}

export function passkeyUsableHere(env: { hasWebAuthn: boolean; userAgent: string; hostname: string }): boolean {
  if (!env.hasWebAuthn) return false;
  if (isInAppBrowser(env.userAgent)) return false;
  return passkeyHostAllowed(env.hostname);
}

/**
 * Should the sign-in form offer the passkey button? `mode` is what the page
 * read from PASSKEY_MODE (undefined when off); `passkeyParam` is the URL's
 * `?passkey=` value, which `allowlist` mode needs (the form cannot know the
 * address before sign-in; the server checks it on the verified account).
 * Only the ordinary form: never on the expired-link or interrupted variants.
 */
export function passkeyButtonWanted(mode: 'allowlist' | 'on' | undefined, variant: string, passkeyParam: string | null): boolean {
  if (!mode || variant !== 'default') return false;
  return mode === 'on' || passkeyParam === '1';
}

/** The same question, asked of the real window. Call only after mount. */
export function passkeyUsableInThisBrowser(): boolean {
  if (typeof window === 'undefined') return false;
  return passkeyUsableHere({
    hasWebAuthn: typeof window.PublicKeyCredential === 'function',
    userAgent: navigator.userAgent || '',
    hostname: window.location.hostname,
  });
}
