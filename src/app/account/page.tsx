import { redirect } from 'next/navigation';
import { auth } from '@/lib/auth';
import AccountClient from './AccountClient';
import { getDb } from '@/lib/mongodb';
import { toUserId } from '@/lib/user-id';
import { wantsDigest } from '@/lib/email-prefs';
import { passkeyAllowedForEmail } from '@/lib/passkey-flag';

export const metadata = {
  title: 'Account | Source Library',
};

export default async function AccountPage() {
  const session = await auth();
  if (!session?.user) {
    redirect('/auth/signin?callbackUrl=/account');
  }

  // Read the mail preference on the server so the checkbox never mounts in a
  // state the reader did not choose (session-flags-and-forms.md). If the read
  // fails the control is not shown at all: a guess here could be saved.
  let emailDigest: boolean | null = null;
  if (session.user.id) {
    try {
      const db = await getDb();
      const doc = await db.collection('users').findOne(
        { _id: toUserId(session.user.id) as any },
        { projection: { email_prefs: 1 } },
      );
      if (doc) emailDigest = wantsDigest(doc);
    } catch {
      emailDigest = null;
    }
  }

  // Passkeys (#1763): the prop is left out entirely with PASSKEY_MODE off.
  const passkeyProps = passkeyAllowedForEmail(session.user.email) ? { passkeys: true } : {};

  return (
    <AccountClient
      {...passkeyProps}
      emailDigest={emailDigest}
      user={{
        name: session.user.name || null,
        email: session.user.email || null,
        image: session.user.image || null,
      }}
    />
  );
}
