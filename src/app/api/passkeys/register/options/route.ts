/**
 * POST /api/passkeys/register/options — start adding a passkey to the
 * signed-in account (#1763).
 *
 * Needs a session whose sign-in is under ten minutes old: a stolen day-old
 * session cookie must not be able to plant a passkey quietly. An older session
 * gets 403 `{ error: 'reauth' }` and /account asks the reader to sign in again.
 * The challenge is bound to this browser by an httpOnly cookie.
 */
import { NextResponse } from 'next/server';
import { getDb } from '@/lib/mongodb';
import { passkeyAllowedForEmail } from '@/lib/passkey-flag';
import { beginRegistration, isFreshSignIn, loadUser } from '@/lib/passkeys';
import { notFound, passkeyGate, passkeyLimit, passkeySession, setChallengeCookie } from '@/lib/passkey-route';

export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  const rp = passkeyGate(request);
  if (rp instanceof Response) return rp;
  const limited = await passkeyLimit(request, 'register-options', 20);
  if (limited) return limited;
  const session = await passkeySession(request);
  if (!session) return NextResponse.json({ error: 'Sign in first' }, { status: 401 });
  if (!passkeyAllowedForEmail(session.email)) return notFound();
  if (!isFreshSignIn(session.authTime)) return NextResponse.json({ error: 'reauth' }, { status: 403 });
  const db = await getDb();
  const user = await loadUser(db, session.userId);
  if (!user) return NextResponse.json({ error: 'Sign in first' }, { status: 401 });
  const begun = await beginRegistration(db, user, rp);
  if (!begun.ok) return NextResponse.json({ error: 'limit' }, { status: 409 });
  const response = NextResponse.json({ options: begun.options }, { headers: { 'Cache-Control': 'private, no-store' } });
  setChallengeCookie(response, begun.nonce, rp);
  return response;
}
