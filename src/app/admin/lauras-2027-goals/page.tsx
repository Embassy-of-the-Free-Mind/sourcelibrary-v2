import type { Metadata } from 'next';
import { getGoalsDoc } from '@/lib/goals-doc';
import { GoalsView } from './GoalsView';

/**
 * /admin/lauras-2027-goals: Laura's proposal for Source Library in 2027. Renderer only: the
 * proposal is an ops_reports document (src/lib/goals-doc.ts).
 * Gate: the admin layout's requireAdmin(); refused on partner hosts (tenant-global-paths); noindex.
 */
export const metadata: Metadata = {
  title: 'Source Library in 2027',
  robots: { index: false, follow: false, nocache: true, googleBot: { index: false, follow: false } },
};
export const dynamic = 'force-dynamic';
export const revalidate = 0;

export default async function LauraGoalsPage() {
  const doc = await getGoalsDoc('laura-2027');
  if (!doc) {
    return (
      <main className="max-w-6xl mx-auto px-4 py-8">
        <h1 className="text-2xl font-semibold text-stone-900">Source Library in 2027</h1>
        <p className="mt-2 text-sm text-stone-600">The proposal has not been pushed yet.</p>
      </main>
    );
  }
  return <GoalsView doc={doc} />;
}
