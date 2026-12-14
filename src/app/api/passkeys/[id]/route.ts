/**
 * DELETE /api/passkeys/<id> — remove one of the signed-in reader's OWN
 * passkeys. Another account's id matches nothing and answers 404, the same as
 * an id that does not exist. Removing the last one is allowed: the email link
 * and Google still sign the reader in (#1763). The account's address is told.
 */
import { NextResponse } from 'next/server';
import { getDb } from '@/lib/mongodb';
import { passkeyAllowedForEmail } from '@/lib/passkey-flag';
import { removePasskey } from '@/lib/passkeys';
import { sendPasskeyNotice } from '@/lib/passkey-email';
import { notFound, passkeyGate, passkeyLimit, passkeySession } from '@/lib/passkey-route';

export const dynamic = 'force-dynamic';

export async function DELETE(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const rp = passkeyGate(request);
  if (rp instanceof Response) return rp;
  const limited = await passkeyLimit(request, 'remove', 30);
  if (limited) return limited;
  const session = await passkeySession(request);
  if (!session) return NextResponse.json({ error: 'Sign in first' }, { status: 401 });
  if (!passkeyAllowedForEmail(session.email)) return notFound();
  const { id } = await params;
  const result = await removePasskey(await getDb(), session.userId, id);
  if (!result.removed) return notFound();
  console.log('[passkeys] removed one');
  await sendPasskeyNotice(session.email, 'removed', result.label);
  return NextResponse.json({ ok: true });
}
