import type { Metadata } from 'next';
import { getSocialDeskReport, type SocialDeskReport } from '@/lib/social-desk';
import { getLibraryStats } from '@/lib/library-stats';
import SocialDeskView from './SocialDeskView';

/**
 * /analytics/social: the social desk (#1225). Monday morning, on a phone, in two minutes:
 * what social sent us last week, whether anything unusual happened that someone should go
 * and answer, and which numbers a caption may quote.
 *
 * Renderer only: every traffic figure comes from ops_reports/social-desk, written by
 * scripts/analytics/social-desk.ts (src/lib/social-desk.ts), never aggregated per request
 * (request-path-queries.md). The quotable numbers are read live through getLibraryStats(),
 * the function the public pages use. Gated by the /analytics layout (requireInnerCircle:
 * admins and global inner-circle members).
 */
export const metadata: Metadata = {
  title: 'Social desk',
  robots: { index: false, follow: false, nocache: true, googleBot: { index: false, follow: false } },
};
export const dynamic = 'force-dynamic';
export const revalidate = 0;

const muted = { color: 'var(--text-muted)' } as const;
const primary = { color: 'var(--text-primary)' } as const;
const accent = { color: 'var(--accent-rust)' } as const;

export default async function SocialDeskPage() {
  let report: SocialDeskReport | null = null;
  let error: string | null = null;
  try {
    report = await getSocialDeskReport();
  } catch (e) {
    error = e instanceof Error ? e.message : String(e);
  }
  const lib = await getLibraryStats();

  return (
    <main className="max-w-2xl mx-auto px-4 py-6">
      <h1 className="text-xl font-medium" style={primary}>Social desk</h1>
      <p className="text-sm mb-4" style={muted}>
        What social media sent the site, from our own records.
        {report && <> Updated {new Date(report.generated_at).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'UTC' })} UTC.</>}
      </p>
      {error && <p className="text-sm mb-4" style={accent}>Could not read the snapshot: {error}</p>}
      {!report && !error && (
        <p className="text-sm mb-4" style={muted}>Not counted yet. The snapshot is written by <code>scripts/analytics/social-desk.ts --apply</code>.</p>
      )}
      {report && <SocialDeskView r={report} lib={lib} />}
    </main>
  );
}
