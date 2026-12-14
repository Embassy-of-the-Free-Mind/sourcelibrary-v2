/**
 * The `passkey` sign-in provider (#1763). Added to the Auth.js provider list in
 * src/lib/auth.ts ONLY when PASSKEY_MODE is not off.
 *
 * A Credentials provider whose authorize() accepts one thing: a single-use
 * ticket that POST /api/passkeys/authenticate/verify wrote a moment ago, after
 * it checked a passkey's signature. It does no WebAuthn itself. From there
 * Auth.js does what it does for every provider (@auth/core 0.41.3
 * lib/actions/callback, credentials branch): our callbacks.signIn (sign-up
 * guards, #1497), callbacks.jwt (roles), the session cookie, events.signIn
 * (users.lastLogin, and an auth_events row `kind: 'signin', provider:
 * 'passkey'`), and callbacks.redirect (the return address).
 *
 * Credentials never calls the adapter's createUser, so a passkey cannot make an
 * account: the ticket names an existing users row or nothing.
 *
 * src/lib/passkeys.ts (and with it @simplewebauthn/server) is imported only
 * inside authorize(), so with the flag off, and on every other provider's
 * sign-in, the WebAuthn library is never loaded.
 *
 * PRIOR ART: none for Credentials in this repo (git grep 'providers/credentials'
 *   found nothing); the provider list is in src/lib/auth.ts.
 */
import Credentials from 'next-auth/providers/credentials';
import clientPromise from './mongodb-client';
import { passkeyAllowedForEmail } from './passkey-flag';

export const PASSKEY_PROVIDER_ID = 'passkey';

function cookieFrom(request: Request, name: string): string | null {
  const header = request.headers.get('cookie') || '';
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) {
      try {
        return decodeURIComponent(part.slice(i + 1).trim());
      } catch {
        return null;
      }
    }
  }
  return null;
}

export function passkeyProvider() {
  return Credentials({
    id: PASSKEY_PROVIDER_ID,
    name: 'Passkey',
    credentials: { ticket: {} },
    async authorize(credentials, request) {
      try {
        const { CHALLENGE_COOKIE, redeemSignInTicket, relyingPartyFor } = await import('./passkeys');
        // publicUrl(), not request.url: see passkeyGate in passkey-route.ts (the app box's bind address, #1987).
        const { publicUrl } = await import('./public-origin');
        const rp = relyingPartyFor(publicUrl('/', request).href);
        if (!rp) return null;
        const db = (await clientPromise).db(process.env.MONGODB_DB || 'bookstore');
        const user = await redeemSignInTicket(db, credentials?.ticket, cookieFrom(request, CHALLENGE_COOKIE), rp.rpID, passkeyAllowedForEmail);
        if (!user) {
          console.warn('[passkeys] ticket refused');
          return null;
        }
        return { id: user.id, email: user.email, name: user.name, image: user.image };
      } catch (e) {
        console.error(`[passkeys] authorize failed: ${e instanceof Error ? e.name : 'error'}`);
        return null;
      }
    },
  });
}
