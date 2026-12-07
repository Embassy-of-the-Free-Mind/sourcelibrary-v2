import { NextRequest, NextResponse, after } from 'next/server';
import { auth } from '@/lib/auth';
import { getDb } from '@/lib/mongodb';
import { toUserId } from '@/lib/user-id';
import { buildEmailPrefsUpdate, setResendUnsubscribed, wantsDigest } from '@/lib/email-prefs';

// The signed-in reader's own mail preference (users.email_prefs, #77 item 4).
// Session only, own document only: the id comes from the session, never the body.

// GET /api/me/email-prefs → { digest: boolean }
export async function GET() {
  try {
    const session = await auth();
    if (!session?.user?.id) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    const db = await getDb();
    const user = await db.collection('users').findOne(
      { _id: toUserId(session.user.id) as any },
      { projection: { email_prefs: 1 } },
    );
    return NextResponse.json({ digest: wantsDigest(user) });
  } catch (error) {
    console.error('[email-prefs] read error:', error);
    return NextResponse.json({ error: 'Failed to load' }, { status: 500 });
  }
}

// POST /api/me/email-prefs  { digest: boolean }
//
// Turning it OFF is saved first and pushed to Resend afterwards: the saved
// value is what the reminder job reads, and the daily audience refresh pushes
// it again if this push fails.
//
// Turning it ON clears the Resend flag BEFORE saving, and fails if Resend does
// not confirm. The daily job reads any contact still flagged unsubscribed as a
// reader who unsubscribed from a letter, and would turn the preference back
// off; so "on" is only true once Resend agrees.
export async function POST(request: NextRequest) {
  try {
    const session = await auth();
    if (!session?.user?.id || !session.user.email) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    const body = await request.json().catch(() => null);
    const update = buildEmailPrefsUpdate(body, 'account', new Date());
    if (!update) {
      return NextResponse.json({ error: 'digest must be true or false' }, { status: 400 });
    }
    const email = session.user.email.toLowerCase();
    const digest = update.email_prefs.digest;

    if (digest && process.env.RESEND_API_KEY) {
      const r = await setResendUnsubscribed(email, false);
      if (!r.ok) {
        return NextResponse.json({ error: 'Could not update the mailing list. Try again in a minute.' }, { status: 502 });
      }
    }

    const db = await getDb();
    await db.collection('users').updateOne(
      { _id: toUserId(session.user.id) as any },
      { $set: update },
    );

    if (!digest) {
      after(async () => {
        const r = await setResendUnsubscribed(email, true);
        if (!r.ok) console.error('[email-prefs] Resend opt-out push failed; the daily refresh will retry');
      });
    }

    return NextResponse.json({ digest });
  } catch (error) {
    console.error('[email-prefs] write error:', error);
    return NextResponse.json({ error: 'Failed to save' }, { status: 500 });
  }
}
