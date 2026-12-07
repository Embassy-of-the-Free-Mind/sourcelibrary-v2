import { NextResponse, type NextRequest } from 'next/server';
import { getDb } from '@/lib/mongodb';
import { checkRateLimitShared, getClientIp } from '@/lib/rate-limit';
import { publicUrl } from '@/lib/public-origin';
import { recordAuthEvent } from '@/lib/auth-events';
import {
  addressKey,
  CODE_CHECKS_PER_ADDRESS,
  CODE_CHECKS_PER_NETWORK,
  checkSigninCode,
  fromOwnPage,
  isOwnCallbackUrl,
  normalizeCodeInput,
  normalizeEmail,
  signinCodeMode,
} from '@/lib/signin-code';

export const dynamic = 'force-dynamic';

// One answer for a wrong code, no code, an expired code and spent tries, so this
// route never says whether an address has a live code.
const FAILED = 'That code did not work. Check it, or ask for a new email.';
const LIMITED = 'Too many tries. Wait a little, or use the button in the email.';

const noStore = { 'Cache-Control': 'private, no-store' };

function failed(status = 400) {
  return NextResponse.json({ error: 'code_failed', message: FAILED }, { status, headers: noStore });
}

/**
 * POST /api/auth/code { email, code } → { url } (#1757).
 *
 * A right code answers with the Auth.js email callback URL that was made with the
 * same email; the page opens it and Auth.js signs the reader in, as for a pressed
 * button. 404 with SIGNIN_CODE_MODE off. Logs names and counts, never the code,
 * the token or the URL.
 */
export async function POST(request: NextRequest) {
  if (signinCodeMode() === 'off') return new NextResponse('Not Found', { status: 404 });

  const origin = publicUrl('/', request).origin;
  if (!fromOwnPage(request, origin)) {
    return NextResponse.json({ error: 'forbidden' }, { status: 403, headers: noStore });
  }

  const body = (await request.json().catch(() => null)) as { email?: unknown; code?: unknown } | null;
  const email = typeof body?.email === 'string' ? normalizeEmail(body.email) : '';
  if (!email || email.length > 320 || !email.includes('@')) return failed();

  const byNetwork = await checkRateLimitShared({ name: 'signin-code-ip', limit: CODE_CHECKS_PER_NETWORK, windowSeconds: 3600 }, getClientIp(request));
  const byAddress = byNetwork.allowed
    ? await checkRateLimitShared({ name: 'signin-code-address', limit: CODE_CHECKS_PER_ADDRESS, windowSeconds: 3600 }, addressKey(email))
    : byNetwork;
  if (!byNetwork.allowed || !byAddress.allowed) {
    const retryAfter = !byNetwork.allowed ? byNetwork.retryAfter : !byAddress.allowed ? byAddress.retryAfter : 3600;
    console.warn(`[signin-code] limited: ${!byNetwork.allowed ? 'network' : 'address'}`);
    return NextResponse.json(
      { error: 'rate_limited', message: LIMITED },
      { status: 429, headers: { ...noStore, 'Retry-After': String(retryAfter) } },
    );
  }

  const code = normalizeCodeInput(body?.code);
  if (!code) return failed();

  try {
    const db = await getDb();
    const result = await checkSigninCode(db, email, code);
    if (!result.ok) {
      console.info('[signin-code] code_fail');
      return failed();
    }
    if (!isOwnCallbackUrl(result.callbackUrl, origin)) {
      // Our own row held a URL off our hosts: refuse rather than send a reader there.
      console.error('[signin-code] stored callback is not on our host; refused');
      return failed();
    }
    await recordAuthEvent(db, { kind: 'code_ok', provider: 'nodemailer', email, headers: request.headers });
    console.info('[signin-code] code_ok');
    return NextResponse.json({ url: result.callbackUrl }, { headers: noStore });
  } catch (e) {
    console.error('[signin-code] check failed:', e instanceof Error ? e.name : 'unknown');
    return NextResponse.json(
      { error: 'error', message: 'Something went wrong. Try again, or use the button in the email.' },
      { status: 500, headers: noStore },
    );
  }
}
