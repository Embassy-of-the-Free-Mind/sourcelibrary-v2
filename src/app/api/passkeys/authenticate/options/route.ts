/**
 * POST /api/passkeys/authenticate/options — start a sign-in by passkey (#1763).
 * No account is named: discoverable credentials, so the reader types nothing
 * and the answer says nothing about which accounts exist. The limit is taken
 * before anything is written.
 */
import { NextResponse } from 'next/server';
import { getDb } from '@/lib/mongodb';
import { beginAuthentication } from '@/lib/passkeys';
import { passkeyGate, passkeyLimit, setChallengeCookie } from '@/lib/passkey-route';

export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  const rp = passkeyGate(request);
  if (rp instanceof Response) return rp;
  const limited = await passkeyLimit(request, 'signin-options', 30);
  if (limited) return limited;
  const { options, nonce } = await beginAuthentication(await getDb(), rp);
  const response = NextResponse.json({ options }, { headers: { 'Cache-Control': 'private, no-store' } });
  setChallengeCookie(response, nonce, rp);
  return response;
}
