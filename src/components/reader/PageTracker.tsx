'use client';

import { useEffect } from 'react';
import { usePathname } from 'next/navigation';
import { viewportClass } from '@/lib/ua-summary';
import { rememberVisitCampaign } from '@/lib/email-utm';

export default function PageTracker() {
  const pathname = usePathname();

  useEffect(() => {
    // Don't track admin/internal pages
    if (pathname?.includes('/api/') || pathname?.includes('/admin/')) {
      return;
    }

    // Remember the letter's tag in memory, not in the browser's storage, so a later press of Donate can name it (#658).
    rememberVisitCampaign(window.location.search);

    const timer = setTimeout(() => {
      try {
        const blob = new Blob([JSON.stringify({
          event: 'pageview',
          properties: {
            path: pathname,
            referrer: document.referrer,
            userAgent: navigator.userAgent,
            // Campaign tags (utm_*) from newsletter links; /api/track keeps only those keys.
            ...(window.location.search.includes('utm_') ? { search: window.location.search } : {}),
            // The width class of the window (xs to xl), never the width itself (#850).
            vw: viewportClass(window.innerWidth) ?? undefined,
            // A browser driven by an automation tool says so. The route counts it as a bot (#850).
            ...(navigator.webdriver === true ? { wd: true } : {}),
          },
        })], { type: 'application/json' });
        navigator.sendBeacon('/api/track', blob);
      } catch {
        // Fire-and-forget — don't log tracking failures
      }
    }, 300);
    return () => clearTimeout(timer);
  }, [pathname]);

  return null;
}
