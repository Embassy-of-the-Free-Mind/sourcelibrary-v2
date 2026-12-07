import Link from 'next/link';
import UnsubscribeClient from './UnsubscribeClient';

export const metadata = {
  title: 'Email preferences | Source Library',
  robots: { index: false, follow: false },
};

// Where the unsubscribe link in a reminder email lands (#77). Shows one button
// instead of acting on load: mail scanners open links, and a page that
// unsubscribed on GET would opt readers out behind their backs.
export default async function UnsubscribePage({
  searchParams,
}: {
  searchParams: Promise<{ u?: string; t?: string }>;
}) {
  const { u, t } = await searchParams;
  const valid = typeof u === 'string' && typeof t === 'string' && /^[0-9a-f]{32}$/.test(t);

  return (
    <div className="min-h-screen flex items-center justify-center px-6" style={{ background: 'var(--bg-cream)' }}>
      <div className="max-w-md w-full p-8" style={{ background: 'white', border: '1px solid var(--border-light)' }}>
        <h1 className="font-serif text-2xl mb-3" style={{ color: 'var(--text-primary)' }}>
          Email from Source Library
        </h1>
        {valid ? (
          <UnsubscribeClient u={u!} t={t!} />
        ) : (
          <p className="text-sm" style={{ color: 'var(--text-secondary)' }}>
            This link is incomplete. You can turn emails off on your{' '}
            <Link href="/account#email" className="underline underline-offset-4">account page</Link>.
          </p>
        )}
      </div>
    </div>
  );
}
