import { NextResponse, type NextRequest } from 'next/server';
import { getDb } from '@/lib/mongodb';
import { checkRateLimitShared, getClientIp } from '@/lib/rate-limit';
import { publicUrl } from '@/lib/public-origin';
import { CODE_STATUS_PER_NETWORK, fromOwnPage, hasLiveSigninCode, normalizeEmail, signinCodeMode } from '@/lib/signin-code';

export const dynamic = 'force-dynamic';

const noStore = { 'Cache-Control': 'private, no-store' };

/**
 * POST /api/auth/code/status { email } → { code: boolean } (#1757).
 *
 * The Check-your-email card asks this before it shows a code field, so the server
 * decides who gets one: false with the address off the allowlist, for an account
 * above reader (no row was made), and once the code is used, spent or expired.
 * 404 with SIGNIN_CODE_MODE off. Any failure answers false: the card then looks
 * as it did before codes existed.
 */
export async function POST(request: NextRequest) {
  if (signinCodeMode() === 'off') return new NextResponse('Not Found', { status: 404 });

  const origin = publicUrl('/', request).origin;
  if (!fromOwnPage(request, origin)) {
    return NextResponse.json({ error: 'forbidden' }, { status: 403, headers: noStore });
  }

  const body = (await request.json().catch(() => null)) as { email?: unknown } | null;
  const email = typeof body?.email === 'string' ? normalizeEmail(body.email) : '';
  if (!email || email.length > 320 || !email.includes('@')) {
    return NextResponse.json({ code: false }, { headers: noStore });
  }

  const limit = await checkRateLimitShared({ name: 'signin-code-status', limit: CODE_STATUS_PER_NETWORK, windowSeconds: 3600 }, getClientIp(request));
  if (!limit.allowed) return NextResponse.json({ code: false }, { status: 429, headers: noStore });

  try {
    const db = await getDb();
    return NextResponse.json({ code: await hasLiveSigninCode(db, email) }, { headers: noStore });
  } catch (e) {
    console.error('[signin-code] status failed:', e instanceof Error ? e.name : 'unknown');
    return NextResponse.json({ code: false }, { headers: noStore });
  }
}
