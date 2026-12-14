import { NextRequest, NextResponse } from 'next/server';
import { auth } from '@/lib/auth';
import {
  READER_PASS_ASN_HEADER,
  READER_PASS_COOKIE,
  READER_PASS_MIN_READ_SECONDS,
  READER_PASS_RENEW_AFTER_SECONDS,
  READER_PASS_TTL_SECONDS,
  READER_START_COOKIE,
  makeReaderPass,
  passIdFor,
  readerNetwork,
  readerPassId,
  readerPassKey,
  readerStartKey,
  startTokenIssued,
  startTokenReady,
  verifyReaderPass,
} from '@/lib/reader-pass';

/**
 * POST /api/reader-pass: issues the reader pass (src/lib/reader-pass.ts, v3 #1935, #2020).
 *
 *   { step: "start" }  → { has: true } if the browser holds a pass for this network (renewed
 *                         when older than a week) or is signed in (issued now); otherwise
 *                         { has: false, wait } and the browser starts counting, or
 *                         { has: false, noStart: true } when the browser holds no usable start
 *                         token (in-app navigation, a changed network): nothing to count yet.
 *   { step: "claim" }  → { has: true } once the start token the Worker set on a book page
 *                         (cookie sl_reader_start) is two minutes old and from this network.
 *
 * Called by components/reader/ReaderPass.tsx on the main host's book pages.
 */
export async function POST(request: NextRequest) {
  const statedOrigin = request.headers.get('origin');
  if (statedOrigin && statedOrigin !== request.nextUrl.origin) {
    return NextResponse.json({ error: 'same-origin only' }, { status: 403 });
  }
  const key = readerPassKey();
  // The reader's network, set by the web-origin Worker on this path (overwriting any client
  // value). Without it a pass could not be bound to a network, so none is issued.
  const asn = readerNetwork(request.headers.get(READER_PASS_ASN_HEADER));
  if (!key || !asn) return reply({ enabled: false });

  const body = (await request.json().catch(() => null)) as { step?: string } | null;
  const now = Math.floor(Date.now() / 1000);
  const heldValue = request.cookies.get(READER_PASS_COOKIE)?.value;
  // A pass from another network does not count here, as in the Worker: the reader earns a new one.
  const held = verifyReaderPass(key, heldValue, now, asn);

  if (body?.step === 'start') {
    if (held !== null && now - held < READER_PASS_RENEW_AFTER_SECONDS) return reply({ has: true });
    // Renewal keeps the pass id, so the audit sees one reader, not a new pass every week.
    if (held !== null) return reply({ has: true, renewed: true }, makeReaderPass(key, now, asn, readerPassId(heldValue)!));
    const session = await auth().catch(() => null);
    if (session?.user) return reply({ has: true, signedIn: true }, makeReaderPass(key, now, asn));
    const start = request.cookies.get(READER_START_COOKIE)?.value;
    if (startTokenIssued(readerStartKey(key), start, now, asn) === null) {
      // Clear an unusable token so the Worker sets a fresh one on the next book page.
      return reply({ has: false, noStart: true }, null, 200, Boolean(start));
    }
    return reply({ has: false, wait: READER_PASS_MIN_READ_SECONDS });
  }

  if (body?.step === 'claim') {
    if (held !== null) return reply({ has: true });
    const startKey = readerStartKey(key);
    const start = request.cookies.get(READER_START_COOKIE)?.value;
    // A refused claim also clears the token, so the next book page starts a fresh clock.
    if (!start || !startTokenReady(startKey, start, now, asn)) return reply({ has: false }, null, 400, Boolean(start));
    return reply({ has: true, issued: true }, makeReaderPass(key, now, asn, passIdFor(startKey, start)), 200, true);
  }

  return reply({ error: 'step must be start or claim' }, null, 400);
}

function reply(json: object, pass: string | null = null, status = 200, spendStart = false) {
  const response = NextResponse.json(json, { status });
  response.headers.set('Cache-Control', 'private, no-store');
  const cookie = { path: '/', httpOnly: true, secure: true, sameSite: 'lax' as const };
  if (pass) response.cookies.set(READER_PASS_COOKIE, pass, { ...cookie, maxAge: READER_PASS_TTL_SECONDS });
  if (spendStart) response.cookies.set(READER_START_COOKIE, '', { ...cookie, maxAge: 0 });
  return response;
}
