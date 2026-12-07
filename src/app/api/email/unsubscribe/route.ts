import { NextRequest, NextResponse, after } from 'next/server';
import { getDb } from '@/lib/mongodb';
import { toUserId } from '@/lib/user-id';
import { buildEmailPrefsUpdate, setResendUnsubscribed, verifyUnsubscribeToken } from '@/lib/email-prefs';

// POST /api/email/unsubscribe?u=<userId>&t=<token>
//
// The unsubscribe link in mail we send one reader at a time (#77). No session:
// the reader is in their mail client, usually signed out. The token is the
// authorization, and all it can do is turn that one account's digest OFF.
//
// POST only. Mail scanners and link previewers issue GETs, and a GET that
// unsubscribed would opt people out without their knowing. The link in the
// email opens /email/unsubscribe, whose button posts here; mail clients that
// support one-click (RFC 8058, the List-Unsubscribe-Post header) post here
// directly. `u` and `t` are read from the query in both cases; a JSON body is
// accepted too.
export async function POST(request: NextRequest) {
  try {
    const url = new URL(request.url);
    let u = url.searchParams.get('u') || '';
    let t = url.searchParams.get('t') || '';
    if (!u || !t) {
      const body = await request.json().catch(() => null);
      if (body && typeof body.u === 'string') u = body.u;
      if (body && typeof body.t === 'string') t = body.t;
    }
    if (!verifyUnsubscribeToken(u, t)) {
      return NextResponse.json({ error: 'This unsubscribe link is not valid.' }, { status: 400 });
    }

    const update = buildEmailPrefsUpdate({ digest: false }, 'unsubscribe-link', new Date())!;
    const db = await getDb();
    const user = await db.collection('users').findOneAndUpdate(
      { _id: toUserId(u) as any },
      { $set: update },
      { projection: { email: 1 } },
    );
    // A valid token for an account that no longer exists: nothing to send to,
    // so the reader's wish is already met.
    const email = typeof user?.email === 'string' ? user.email.toLowerCase() : null;
    if (email) {
      after(async () => {
        const r = await setResendUnsubscribed(email, true);
        if (!r.ok) console.error('[unsubscribe] Resend push failed; the daily refresh will retry');
      });
    }
    return NextResponse.json({ digest: false });
  } catch (error) {
    console.error('[unsubscribe] error:', error);
    return NextResponse.json({ error: 'Something went wrong. Reply to the email and we will take you off the list.' }, { status: 500 });
  }
}
