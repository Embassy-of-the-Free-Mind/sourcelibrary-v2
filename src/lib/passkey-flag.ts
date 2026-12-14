/**
 * The passkey flag (#1763). The ONLY module that reads PASSKEY_MODE and
 * PASSKEY_ALLOWLIST; everything else asks it.
 *
 *   PASSKEY_MODE = off | allowlist | on. Unset, or any other value, is `off`.
 *   PASSKEY_ALLOWLIST = comma-separated addresses, compared lower-cased.
 *
 * Off means: no passkey route answers (404), no button on the sign-in form, no
 * section on /account, no `passkey` provider in the Auth.js config, no passkey
 * code loaded in the browser, no row written. Same three-state shape as
 * SIGNIN_CODE_MODE (#1757), so the two read alike.
 *
 * Read at call time, never cached at module load, so tests can flip it. On
 * Vercel a changed env var still needs a redeploy (the provider list in
 * src/lib/auth.ts is built when that module loads).
 *
 * Dependency-free on purpose: the sign-in and account pages import it.
 *
 * PRIOR ART: src/lib/signin-code.ts signinCodeMode() (#1766) — the same flag
 *   shape for the 6-digit code; a different flag, so not shared.
 */

export type PasskeyMode = 'off' | 'allowlist' | 'on';

export function passkeyMode(): PasskeyMode {
  const v = (process.env.PASSKEY_MODE || '').trim().toLowerCase();
  return v === 'on' || v === 'allowlist' ? v : 'off';
}

export function passkeysEnabled(): boolean {
  return passkeyMode() !== 'off';
}

function allowlist(): Set<string> {
  return new Set(
    (process.env.PASSKEY_ALLOWLIST || '')
      .split(',')
      .map((e) => e.trim().toLowerCase())
      .filter(Boolean),
  );
}

/** May this account add or use a passkey under the current flag? */
export function passkeyAllowedForEmail(email: string | null | undefined): boolean {
  const mode = passkeyMode();
  if (mode === 'on') return true;
  if (mode === 'allowlist') return !!email && allowlist().has(email.trim().toLowerCase());
  return false;
}

/**
 * What the sign-in form is told. Undefined when off, so the prop is not even
 * serialized into the page. In `allowlist` mode the form cannot know the address
 * before sign-in: it shows the button only when the URL carries `?passkey=1`,
 * and the server refuses any verified account not on the list.
 */
export function passkeySignInProp(): 'allowlist' | 'on' | undefined {
  const mode = passkeyMode();
  return mode === 'off' ? undefined : mode;
}
