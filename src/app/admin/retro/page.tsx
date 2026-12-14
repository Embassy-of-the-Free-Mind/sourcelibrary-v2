import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { getSession, isPlatformSuperadmin } from '@/lib/auth-helpers';
import { getRetro } from '@/lib/retro-report';

/**
 * /admin/retro: Derek's retrospective of recent work (src/lib/retro-report.ts).
 * Narrower than admin: superadmin only, because the page includes private, non-library work.
 * The stored page runs in a sandboxed iframe (scripts allowed, no same-origin), so its scripts
 * cannot read this site's cookies or storage.
 * force-dynamic: a failed read throws for this request only. Refused on partner hosts; noindex.
 */
export const metadata: Metadata = {
  title: 'Retrospective',
  robots: { index: false, follow: false, nocache: true, googleBot: { index: false, follow: false } },
};
export const dynamic = 'force-dynamic';
export const revalidate = 0;

export default async function RetroPage() {
  const session = await getSession();
  if (!session?.user) redirect('/auth/signin');
  if (!(await isPlatformSuperadmin(session.user.email))) redirect('/unauthorized');

  const retro = await getRetro('derek');
  if (!retro) {
    return (
      <main className="max-w-6xl mx-auto px-4 py-8">
        <h1 className="text-2xl font-semibold text-stone-900">Retrospective</h1>
        <p className="mt-2 text-sm text-stone-600">The report has not been pushed yet.</p>
      </main>
    );
  }
  return (
    <iframe
      title={retro.title}
      srcDoc={retro.html}
      sandbox="allow-scripts allow-popups"
      className="block w-full border-0"
      style={{ height: 'calc(100vh - 4rem)' }}
    />
  );
}
