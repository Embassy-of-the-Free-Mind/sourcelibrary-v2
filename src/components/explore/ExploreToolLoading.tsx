import SiteHeader from '@/components/layout/SiteHeader';
import ExploreTabBar from '@/components/explore/ExploreTabBar';

/**
 * Route-level loading state for the heavy /explore tools (Map and the People
 * timeline). Their server payload is 0.8-1.8 MB of HTML, so on a phone the
 * reader would otherwise sit on the hub's skeleton (inherited from
 * src/app/explore/loading.tsx) and then see the page jump. This shows the real
 * header, the real tab bar, and a canvas-sized block that matches the height
 * the tool's own loader reserves, so nothing moves when the tool arrives.
 */
export default function ExploreToolLoading({ label }: { label: string }) {
  return (
    <>
      <SiteHeader variant="light" />
      <div className="max-w-7xl mx-auto px-4 pt-4">
        <ExploreTabBar />
      </div>
      <div
        role="status"
        aria-live="polite"
        className="h-[calc(100vh-64px)] flex items-center justify-center animate-pulse"
        style={{ background: 'var(--bg-cream)' }}
      >
        <p className="text-sm" style={{ color: 'var(--text-muted)' }}>
          {label}
        </p>
      </div>
    </>
  );
}
