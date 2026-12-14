/**
 * POST /api/passkeys/register/verify — finish adding a passkey (#1763).
 * Body: `{ response }` (the browser's RegistrationResponseJSON). The device
 * label is made here from the User-Agent ("Chrome on Android"), never sent in
 * full. On success the account's address gets a short notice.
 */
import { NextResponse } from 'next/server';
import { getDb } from '@/lib/mongodb';
import { passkeyAllowedForEmail } from '@/lib/passkey-flag';
import { deviceLabelFromUserAgent, finishRegistration, isFreshSignIn, loadUser } from '@/lib/passkeys';
import { sendPasskeyNotice } from '@/lib/passkey-email';
import { challengeNonce, notFound, passkeyGate, passkeyLimit, passkeySession } from '@/lib/passkey-route';

export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  const rp = passkeyGate(request);
  if (rp instanceof Response) return rp;
  const limited = await passkeyLimit(request, 'register-verify', 20);
  if (limited) return limited;
  const session = await passkeySession(request);
  if (!session) return NextResponse.json({ error: 'Sign in first' }, { status: 401 });
  if (!passkeyAllowedForEmail(session.email)) return notFound();
  if (!isFreshSignIn(session.authTime)) return NextResponse.json({ error: 'reauth' }, { status: 403 });
  let body: { response?: unknown } = {};
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'failed' }, { status: 400 });
  }
  const db = await getDb();
  const user = await loadUser(db, session.userId);
  if (!user) return NextResponse.json({ error: 'Sign in first' }, { status: 401 });
  const label = deviceLabelFromUserAgent(request.headers.get('user-agent'));
  const result = await finishRegistration(db, user, rp, challengeNonce(request), body.response, label);
  if (!result.ok) {
    console.warn(`[passkeys] register refused: ${result.reason}`);
    const status = result.reason === 'limit' ? 409 : 400;
    return NextResponse.json({ error: result.reason === 'limit' ? 'limit' : 'failed' }, { status });
  }
  console.log('[passkeys] added one');
  await sendPasskeyNotice(user.email, 'added', result.passkey.label);
  return NextResponse.json({ passkey: result.passkey });
}
