/**
 * GET /api/passkeys — the signed-in reader's own passkeys (label, added, last
 * used). Never another account's: the query is keyed by the session's user id.
 * 404 with PASSKEY_MODE off or on a host other than the main site (#1763).
 */
import { NextResponse } from 'next/server';
import { getDb } from '@/lib/mongodb';
import { passkeyAllowedForEmail } from '@/lib/passkey-flag';
import { listPasskeys } from '@/lib/passkeys';
import { notFound, passkeyGate, passkeyLimit, passkeySession } from '@/lib/passkey-route';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const rp = passkeyGate(request);
  if (rp instanceof Response) return rp;
  const limited = await passkeyLimit(request, 'list', 120);
  if (limited) return limited;
  const session = await passkeySession(request);
  if (!session) return NextResponse.json({ error: 'Sign in first' }, { status: 401 });
  if (!passkeyAllowedForEmail(session.email)) return notFound();
  const passkeys = await listPasskeys(await getDb(), session.userId);
  return NextResponse.json({ passkeys }, { headers: { 'Cache-Control': 'private, no-store' } });
}
