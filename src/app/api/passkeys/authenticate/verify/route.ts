/**
 * POST /api/passkeys/authenticate/verify — check a passkey's answer (#1763).
 * Body: `{ response }` (AuthenticationResponseJSON).
 *
 * Success: `{ ticket }`, single-use, sixty seconds, good only from this
 * browser. The page hands it to Auth.js (`signIn('passkey', { ticket })`), whose
 * `passkey` provider spends it and makes the session exactly as for the other
 * providers.
 *
 * EVERY failure gets the same answer (status 400, the same sentence), so the
 * route does not say whether a credential exists. The reason is logged by name.
 */
import { NextResponse } from 'next/server';
import { getDb } from '@/lib/mongodb';
import { passkeyAllowedForEmail } from '@/lib/passkey-flag';
import { finishAuthentication, PASSKEY_SIGNIN_FAILED } from '@/lib/passkeys';
import { challengeNonce, passkeyGate, passkeyLimit } from '@/lib/passkey-route';

export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  const rp = passkeyGate(request);
  if (rp instanceof Response) return rp;
  const limited = await passkeyLimit(request, 'signin-verify', 20);
  if (limited) return limited;
  let body: { response?: unknown } = {};
  try {
    body = await request.json();
  } catch {
    body = {};
  }
  let result: Awaited<ReturnType<typeof finishAuthentication>>;
  try {
    result = await finishAuthentication(await getDb(), rp, challengeNonce(request), body.response, passkeyAllowedForEmail);
  } catch (e) {
    // A store error gets the same answer as a refusal: one sentence, never a 500 page.
    console.error(`[passkeys] sign-in verify failed: ${e instanceof Error ? e.name : 'error'}`);
    return NextResponse.json({ error: PASSKEY_SIGNIN_FAILED }, { status: 400 });
  }
  if (!result.ok) {
    console.warn(`[passkeys] sign-in refused: ${result.reason}${result.credential ? ` credential ${result.credential}` : ''}`);
    return NextResponse.json({ error: PASSKEY_SIGNIN_FAILED }, { status: 400 });
  }
  return NextResponse.json({ ticket: result.ticket }, { headers: { 'Cache-Control': 'private, no-store' } });
}
